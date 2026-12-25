// Draw the map only when something visible changed, and step its motion at a capped rate. HexMapRenderer's ticker keeps running every
// vsync (frame observers, HTML overlays and the frame counters depend on that); this module decides whether a tick also needs a GPU render.
import type { Container, Graphics, RenderGroup, TextureSource } from 'pixi.js';

/**
 * Whether Pixi has changes the next `render()` would draw: a root that never rendered, or any render group (the root's or a nested
 * one) with a structure change, a renderable whose view changed (a Graphics redraw, a texture swap, a geometry update) or a
 * container whose transform / alpha / visibility changed.
 *
 * This reads Pixi v8's own bookkeeping (`RenderGroup.structureDidChange`, `childrenRenderablesToUpdate`, `childrenToUpdate`).
 * `Container` and `ViewContainer.onViewUpdate` fill it as soon as a property is set; Pixi's render empties it
 * (`RenderGroupSystem`: `updateRenderGroupTransforms` resets `childrenToUpdate`, `validateRenderables` resets
 * `structureDidChange`, and the render resets `childrenRenderablesToUpdate`). These are internals: the unit tests pin them, so a Pixi
 * upgrade that renames or moves them fails the tests instead of silently freezing the map.
 */
export function sceneHasPendingChanges(root: Container): boolean {
  const group = root.renderGroup as RenderGroup | null;
  // Never rendered: nothing on screen yet.
  if (!group) return true;
  return groupHasPendingChanges(group);
}

function groupHasPendingChanges(group: RenderGroup): boolean {
  if (group.structureDidChange || group.childrenRenderablesToUpdate.index > 0) return true;
  const byDepth = group.childrenToUpdate;
  for (const depth in byDepth) {
    if (byDepth[depth].index > 0) return true;
  }
  const children = group.renderGroupChildren;
  for (let i = 0; i < children.length; i++) {
    if (groupHasPendingChanges(children[i])) return true;
  }
  return false;
}

/** Whether `node` and every ancestor are visible: Pixi draws nothing of a container under a hidden one. */
export function shownOnStage(node: Container): boolean {
  for (let n: Container | null = node; n; n = n.parent) if (!n.visible) return false;
  return true;
}

/**
 * Clears `g` unless it already holds nothing. Pixi's `clear()` marks the Graphics changed even when it was empty, so a Graphics that is
 * cleared and redrawn every tick (and is mostly empty) would otherwise keep `sceneHasPendingChanges` true on an idle map.
 */
export function clearIfDrawn(g: Graphics): void {
  if (g.context.instructions.length > 0) g.clear();
}

/**
 * A Graphics that is described anew every tick as a list of shapes (flat records) and only cleared and redrawn when the list differs
 * from the one it shows. Redrawing the same picture would mark the Graphics changed and so cost a render of the whole map.
 */
export class ShapeGraphics<T extends object> {
  private shown: readonly T[] = [];
  private readonly g: Graphics;
  private readonly draw: (g: Graphics, shape: T) => void;

  constructor(g: Graphics, draw: (g: Graphics, shape: T) => void) {
    this.g = g;
    this.draw = draw;
  }

  /** Makes the Graphics show `shapes`, in their order. The list is kept: hand over a new one every time. */
  show(shapes: readonly T[]): void {
    const same = shapes.length === this.shown.length && shapes.every((shape, i) => sameShape(shape, this.shown[i]!));
    this.shown = shapes;
    if (same) return;
    clearIfDrawn(this.g);
    for (const shape of shapes) this.draw(this.g, shape);
  }
}

/** Whether two shapes of one list position have the same values. Shapes with different fields always differ in `kind`. */
function sameShape<T extends object>(a: T, b: T): boolean {
  for (const key in a) if (a[key] !== b[key]) return false;
  return true;
}

/** A uniform's last seen value: a copy for arrays, the value itself otherwise. */
type Snapshot = unknown;

interface WatchedResource {
  key: string;
  /** The last seen identity (a source, a uniform group, or any other value). */
  value: unknown;
  /** Per uniform name, the last seen value (numbers as they are, arrays as a copy). */
  uniforms: Map<string, Snapshot> | null;
}

interface WatchedShader {
  resources: Record<string, unknown>;
  /** Whether the shader draws at all right now; a hidden one's uniforms can tick on without anything on screen changing. */
  isShown: () => boolean;
  /** Resource names, taken once: Pixi fixes a shader's resource names when it is built. */
  keys: string[];
  entries: Map<string, WatchedResource>;
}

/**
 * Notices changes Pixi's scene graph does not track: uniform values written straight into a `UniformGroup`, a shader resource
 * swapped for another one, and a texture source updated in place (`source.update()`). Register each shader or filter that is on the
 * stage once; `changed()` is then called every tick, whether or not a render follows, so its snapshot stays current.
 */
export class ShaderStateWatch {
  private readonly shaders: WatchedShader[] = [];
  private readonly listened = new Set<TextureSource>();
  private sourceUpdated = true;
  private first = true;

  private readonly markSourceUpdated = () => {
    this.sourceUpdated = true;
  };

  /**
   * `resources` is a `Shader.resources` (or `Filter.resources`) object. Pixi defines its properties as non-enumerable accessors, so
   * the names are read with `getOwnPropertyNames`, not `for...in`.
   */
  watch(resources: Record<string, unknown>, isShown: () => boolean): void {
    this.shaders.push({ resources, isShown, keys: Object.getOwnPropertyNames(resources), entries: new Map() });
    this.first = true;
  }

  /** True when anything differs from the snapshot of the previous call (always on the first call); takes a new snapshot. */
  changed(): boolean {
    let changed = this.first || this.sourceUpdated;
    this.first = false;
    this.sourceUpdated = false;
    for (let s = 0; s < this.shaders.length; s++) {
      const shader = this.shaders[s];
      // Skipped while hidden, so its snapshot goes stale and the first call after it shows again reports the change.
      if (!shader.isShown()) continue;
      for (let k = 0; k < shader.keys.length; k++) {
        const key = shader.keys[k];
        if (this.compareResource(shader, key, shader.resources[key])) changed = true;
      }
    }
    return changed;
  }

  private compareResource(shader: WatchedShader, key: string, current: unknown): boolean {
    let entry = shader.entries.get(key);
    if (!entry) {
      entry = { key, value: undefined, uniforms: null };
      shader.entries.set(key, entry);
    }
    const source = textureSourceOf(current);
    if (source) {
      this.listen(source);
      const differs = entry.value !== source;
      entry.value = source;
      entry.uniforms = null;
      return differs;
    }
    const uniforms = uniformsOf(current);
    if (uniforms) {
      let differs = entry.value !== current;
      entry.value = current;
      if (!entry.uniforms) {
        entry.uniforms = new Map();
        differs = true;
      }
      for (const name in uniforms) {
        if (compareUniform(entry.uniforms, name, uniforms[name])) differs = true;
      }
      return differs;
    }
    const differs = entry.value !== current;
    entry.value = current;
    entry.uniforms = null;
    return differs;
  }

  private listen(source: TextureSource): void {
    if (this.listened.has(source)) return;
    this.listened.add(source);
    source.on('update', this.markSourceUpdated);
    source.on('resize', this.markSourceUpdated);
  }

  destroy(): void {
    for (const source of this.listened) {
      source.off('update', this.markSourceUpdated);
      source.off('resize', this.markSourceUpdated);
    }
    this.listened.clear();
    this.shaders.length = 0;
  }
}

function textureSourceOf(value: unknown): TextureSource | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { source?: unknown; _resourceType?: string };
  // A Texture wraps its source; a TextureSource carries `_resourceType === 'textureSource'`.
  if (v._resourceType === 'textureSource') return value as TextureSource;
  if (v.source && typeof v.source === 'object') return textureSourceOf(v.source);
  return null;
}

function uniformsOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { _resourceType?: string; uniforms?: Record<string, unknown> };
  return v._resourceType === 'uniformGroup' && v.uniforms ? v.uniforms : null;
}

/** Compares one uniform against its snapshot and stores the current value (arrays are mutated in place, so the snapshot copies). */
function compareUniform(snapshot: Map<string, Snapshot>, name: string, value: unknown): boolean {
  const previous = snapshot.get(name);
  if (ArrayBuffer.isView(value) || Array.isArray(value)) {
    const current = value as unknown as ArrayLike<number>;
    if (!Array.isArray(previous) || previous.length !== current.length) {
      snapshot.set(name, Array.prototype.slice.call(current));
      return true;
    }
    let differs = false;
    for (let i = 0; i < current.length; i++) {
      if (previous[i] !== current[i]) {
        previous[i] = current[i];
        differs = true;
      }
    }
    return differs;
  }
  snapshot.set(name, value);
  return previous !== value;
}

/**
 * The shortest time between two motion steps, in ms: 30 fps minus a tolerance. The tolerance lets a 60 Hz display step on every
 * second vsync despite frame jitter instead of slipping to every third; a 120 or 144 Hz display steps every 4th or 5th.
 */
export const MOTION_STEP_MS = 1000 / 30 - 3;

/**
 * The shortest time between two steps of the map's shared motion (building clips, sea, river, world-map wave squiggles, lake gusts,
 * fog drift) while building clips play: 12 fps, same tolerance. One step for all of it, so every redraw carries all of it; 12 is a
 * multiple of the clips' common 6, 4 and 12 fps.
 */
export const CLIP_MOTION_STEP_MS = 1000 / 12 - 3;

/** The nominal length of one step while clips play (12 fps, without the tolerance): what one step advances the clips by. */
export const CLIP_STEP_NOMINAL_MS = 1000 / 12;

/**
 * `deltaMs` rounded to whole nominal steps (at least one). Fed to the clips instead of the measured time, so a 6 fps clip changes frame
 * on exactly every second step: with the measured time (83 ms one step, 100 ms the next when a vsync slips), a clip whose frame boundary
 * sits close to a step's end flips after one step now and then, and after three the next time.
 */
export function wholeSteps(deltaMs: number, stepMs: number = CLIP_STEP_NOMINAL_MS): number {
  return Math.max(1, Math.round(deltaMs / stepMs)) * stepMs;
}

/** The same step while no building clip plays (animations off, the world map, no animated building in view): 10 fps. */
export const SLOW_MOTION_STEP_MS = 1000 / 10 - 3;

/** Accumulates the ticker's delta and says on which ticks a kind of map motion (the slow motion; building clips) takes a step. */
export class MotionClock {
  private accumulatedMs = 0;
  private started = false;

  private stepMs: number;

  constructor(stepMs: number = MOTION_STEP_MS) {
    this.stepMs = stepMs;
  }

  /** Changes the step length from the next tick on; the time already accumulated counts towards the new step. */
  setStepMs(stepMs: number) {
    this.stepMs = stepMs;
  }

  /** The ms since the previous step when this tick is a step (the very first tick is one), else null. */
  step(deltaMs: number): number | null {
    this.accumulatedMs += deltaMs;
    if (this.started && this.accumulatedMs < this.stepMs) return null;
    this.started = true;
    const elapsed = this.accumulatedMs;
    this.accumulatedMs = 0;
    return elapsed;
  }
}
