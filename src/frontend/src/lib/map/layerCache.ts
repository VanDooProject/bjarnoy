// Cached static layers — docs/tech/performance.md "Cached layers".
//
// The settlement view is fill-bound: Pixi draws the whole stage on every frame that something changed (a pan, a hover change, a fog drift
// step), and most of what it draws did not change. A `LayerCache` shades a group of nodes (the water meshes, the ground art, the buildings)
// into one RenderTexture that covers the viewport plus a margin, and every other frame just draws that texture as one sprite in the
// group's layer slot. The nodes are shaded again only when their output can have changed (see `LayerCache.update`).
import { Container, RenderTexture, Sprite, type Mesh, type MeshGeometry, type Renderer, type Shader } from 'pixi.js';
import { ShaderStateWatch, sceneHasPendingChanges, shownOnStage } from './renderOnChange';

/** The margin around the viewport that the texture also covers, as a share of the viewport's longer side. */
export const LAYER_CACHE_MARGIN_SHARE = 0.1;
/** While the zoom keeps changing, the texture is re-shaded at most this often (ms); it is shaded once more when the zoom settles. */
export const LAYER_CACHE_ZOOM_RESHADE_MS = 100;
/** With the camera still, a `directWhenSingleUse` cache switches after this many pictures in a row that were drawn only once (or, back, more often). */
export const LAYER_CACHE_SINGLE_USE_CHANGES = 3;

export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The camera transform of the world container: a screen point is `world * scale + (x, y)`. */
export interface WorldTransform {
  x: number;
  y: number;
  scale: number;
}

/** The margin on each side, in CSS px. */
export function cacheMargin(viewportWidth: number, viewportHeight: number): number {
  return Math.round(LAYER_CACHE_MARGIN_SHARE * Math.max(viewportWidth, viewportHeight));
}

/** The texture's size in CSS px (the viewport plus the margin on each side). */
export function cacheTextureSize(viewportWidth: number, viewportHeight: number): { width: number; height: number } {
  const margin = cacheMargin(viewportWidth, viewportHeight);
  return { width: viewportWidth + 2 * margin, height: viewportHeight + 2 * margin };
}

/** The world rect that a screen rect (CSS px, top-left origin) shows under `t`. */
export function screenRectToWorld(t: WorldTransform, x0: number, y0: number, x1: number, y1: number): WorldRect {
  return { minX: (x0 - t.x) / t.scale, minY: (y0 - t.y) / t.scale, maxX: (x1 - t.x) / t.scale, maxY: (y1 - t.y) / t.scale };
}

/** The world rect the viewport shows under `t`. */
export function viewportWorldRect(t: WorldTransform, viewportWidth: number, viewportHeight: number): WorldRect {
  return screenRectToWorld(t, 0, 0, viewportWidth, viewportHeight);
}

/** The world rect the texture covers when it is shaded under `t`: the viewport plus the margin on each side. */
export function coveredWorldRect(t: WorldTransform, viewportWidth: number, viewportHeight: number): WorldRect {
  const margin = cacheMargin(viewportWidth, viewportHeight);
  return screenRectToWorld(t, -margin, -margin, viewportWidth + margin, viewportHeight + margin);
}

/** Whether `inner` lies inside `outer` (with a tolerance for float noise, in world units). */
export function rectInside(inner: WorldRect, outer: WorldRect, eps = 1e-6): boolean {
  return inner.minX >= outer.minX - eps && inner.minY >= outer.minY - eps && inner.maxX <= outer.maxX + eps && inner.maxY <= outer.maxY + eps;
}

/**
 * Where the sprite sits in world space after a shade under `t`: its top-left is the world point of the texture's top-left, and its scale
 * undoes the camera scale, so that its texture pixels land exactly on the device pixels they were shaded for. The sprite lives under the
 * camera-transformed world container, so between shades it just moves and scales with it.
 */
export function spritePlacement(t: WorldTransform, viewportWidth: number, viewportHeight: number): { x: number; y: number; scale: number } {
  const margin = cacheMargin(viewportWidth, viewportHeight);
  return { x: (-margin - t.x) / t.scale, y: (-margin - t.y) / t.scale, scale: 1 / t.scale };
}

/**
 * The texture pixel (device pixels, origin at the texture's top-left) that a world point is shaded into, for a texture shaded under `t`.
 * The sprite shows it at the screen position `world * currentScale + currentPosition`; at shade time that is the same device pixel.
 */
export function worldToTexturePixel(t: WorldTransform, viewportWidth: number, viewportHeight: number, resolution: number, worldX: number, worldY: number): { x: number; y: number } {
  const margin = cacheMargin(viewportWidth, viewportHeight);
  return { x: (worldX * t.scale + t.x + margin) * resolution, y: (worldY * t.scale + t.y + margin) * resolution };
}

/**
 * Whether a zoom change calls for a new shade. While the zoom is moving (it changed this tick) the stretched texture stays on screen and
 * is re-shaded at most every `LAYER_CACHE_ZOOM_RESHADE_MS`; on the first tick it stands still it is shaded once more.
 */
export function zoomNeedsShade(shadedScale: number, scale: number, zoomChangedThisTick: boolean, msSinceShade: number): boolean {
  if (scale === shadedScale) return false;
  return !zoomChangedThisTick || msSinceShade >= LAYER_CACHE_ZOOM_RESHADE_MS;
}

export interface LayerCacheFrame {
  renderer: Renderer;
  /** The camera-transformed container the slot sits in. */
  world: Container;
  /** CSS px. */
  viewport: { width: number; height: number };
  /** A clock in ms (for the zoom re-shade rate); only differences matter. */
  nowMs: number;
  /** How many frames the renderer has drawn so far; only differences matter. */
  draws: number;
}

/**
 * Tells whether a cached texture is worth having: it is while the camera moves or the same picture is drawn more than once. A texture
 * that is shaded for every draw costs the shade, which also covers the margin, plus the copy, where drawing the nodes costs one pass.
 * With the camera still the answer changes only after `LAYER_CACHE_SINGLE_USE_CHANGES` pictures in a row speak against it: taking the
 * cache back shades and draws the map once, so a single draw in between (a hover) must not do it.
 */
export class ReuseWatch {
  private worthIt = true;
  /** How many pictures in a row spoke against `worthIt`. */
  private against = 0;
  private drawsAtChange = 0;
  private x = 0;
  private y = 0;
  private scale = 0;

  /** Once a tick, before its draw. `changed`: whether the nodes look different from the last tick. */
  reused(t: WorldTransform, changed: boolean, draws: number): boolean {
    const moved = t.x !== this.x || t.y !== this.y || t.scale !== this.scale;
    this.x = t.x;
    this.y = t.y;
    this.scale = t.scale;
    // How often the picture up to now was drawn.
    const uses = draws - this.drawsAtChange;
    if (changed) this.drawsAtChange = draws;
    if (moved) this.settle(true);
    else if (changed) {
      if (uses > 1 === this.worthIt) this.against = 0;
      else if (++this.against >= LAYER_CACHE_SINGLE_USE_CHANGES) this.settle(!this.worthIt);
    } else if (!this.worthIt && uses > LAYER_CACHE_SINGLE_USE_CHANGES) this.settle(true); // nodes that stopped changing
    return this.worthIt;
  }

  private settle(worthIt: boolean): void {
    this.worthIt = worthIt;
    this.against = 0;
  }
}

/**
 * Shades `nodes` into a cached texture and shows it in `slot`, the group's place in the world container. While `isCacheOn()` is false, or a
 * `directWhenSingleUse` cache would be shaded for every draw, the slot holds the nodes themselves instead, as before the cache existed. The nodes keep their own transforms; the cache moves them into a
 * detached root that carries the camera.
 */
export class LayerCache {
  /** The layer's slot in the world container: the sprite, or (cache off) the nodes themselves. */
  readonly slot = new Container();
  /** Number of shades so far (read by tests and perf checks). */
  shadeCount = 0;

  private readonly root = new Container();
  private readonly sprite = new Sprite();
  private readonly watch = new ShaderStateWatch();
  private readonly reuse: ReuseWatch | null;
  private texture: RenderTexture | null = null;
  private textureWidth = 0;
  private textureHeight = 0;
  private textureResolution = 0;
  private cacheOn = true;
  private invalidated = true;
  private wasVisible = false;
  private shaded = false;
  private shadedScale = 0;
  private covered: WorldRect | null = null;
  private lastSeenScale = 0;
  private lastShadeMs = 0;
  private shadedPlacement = { x: 0, y: 0, scale: 1 };

  private readonly nodes: readonly Container[];
  private readonly isCacheOn: () => boolean;
  private readonly scaleMode: 'nearest' | 'linear';
  private readonly antialias: () => boolean;

  /**
   * `nodes`: what the cache owns, bottom to top. `shaderMeshes`: the nodes' custom shaders (the cache re-shades when their uniforms or
   * textures change); may be empty. `isCacheOn`: read every update. `scaleMode`: how the texture is sampled while it is stretched during a zoom. `antialias`: whether the texture is multisampled, read when it is created (vector strokes in the nodes need what the canvas has; sprites and shaders don't). `directWhenSingleUse`: draw the nodes directly while every texture would be drawn only once (`ReuseWatch`); only for nodes whose looks change through their shaders alone.
   */
  constructor(nodes: readonly Container[], shaderMeshes: readonly Mesh<MeshGeometry, Shader>[], isCacheOn: () => boolean, scaleMode: 'nearest' | 'linear', antialias: () => boolean = () => false, directWhenSingleUse = false) {
    this.nodes = nodes;
    this.antialias = antialias;
    this.reuse = directWhenSingleUse ? new ReuseWatch() : null;
    this.isCacheOn = isCacheOn;
    this.scaleMode = scaleMode;
    this.sprite.eventMode = 'none';
    this.sprite.visible = false;
    this.slot.eventMode = 'none';
    this.cacheOn = isCacheOn();
    this.placeNodes();
    for (const mesh of shaderMeshes) this.watch.watch(mesh.shader!.resources, () => shownOnStage(mesh));
  }

  /** Something the nodes read changed without Pixi or the shader watch seeing it (a mask texture redrawn in place, a resize, a mode switch). */
  invalidate(): void {
    this.invalidated = true;
  }

  /**
   * Once a tick, after the layer's own tick. Re-shades the texture when its output can have changed and moves the sprite with the
   * camera. Returns whether the renderer has to draw this tick because of the layer (a new shade, a path switch, or, with the cache off,
   * a changed shader).
   */
  update(frame: LayerCacheFrame): boolean {
    const shaderChanged = this.watch.changed();
    const { world, viewport } = frame;
    const t: WorldTransform = { x: world.position.x, y: world.position.y, scale: world.scale.x };
    const reused = this.reuse?.reused(t, shaderChanged, frame.draws) ?? true;
    const wantCache = this.isCacheOn() && reused;
    if (wantCache !== this.cacheOn) {
      this.setPath(wantCache);
      this.invalidated = true;
      // Switching the cache off leaves the nodes in the slot, ready to draw. Switching it on shades below, in this same tick,
      // so the frame that follows never shows an empty slot.
      if (!wantCache) return true;
    }
    if (!this.cacheOn) return shaderChanged;

    const zoomChanged = t.scale !== this.lastSeenScale;
    this.lastSeenScale = t.scale;

    const visible = this.nodes.some((node) => node.visible);
    if (!visible) {
      this.sprite.visible = false;
      this.wasVisible = false;
      return false;
    }

    const resolution = frame.renderer.resolution;
    const size = cacheTextureSize(viewport.width, viewport.height);
    const resized = !this.texture || size.width !== this.textureWidth || size.height !== this.textureHeight || resolution !== this.textureResolution;
    const view = viewportWorldRect(t, viewport.width, viewport.height);
    const needsShade =
      !this.shaded ||
      !this.wasVisible ||
      this.invalidated ||
      resized ||
      shaderChanged ||
      sceneHasPendingChanges(this.root) ||
      !this.covered ||
      !rectInside(view, this.covered) ||
      zoomNeedsShade(this.shadedScale, t.scale, zoomChanged, frame.nowMs - this.lastShadeMs);
    this.wasVisible = true;
    if (!needsShade) {
      this.placeSprite();
      return false;
    }
    this.shade(frame, t, size, resolution);
    return true;
  }

  private shade(frame: LayerCacheFrame, t: WorldTransform, size: { width: number; height: number }, resolution: number): void {
    const { renderer, viewport } = frame;
    if (!this.texture) {
      this.texture = RenderTexture.create({ width: size.width, height: size.height, resolution, antialias: this.antialias(), scaleMode: this.scaleMode });
      this.sprite.texture = this.texture;
    } else if (size.width !== this.textureWidth || size.height !== this.textureHeight || resolution !== this.textureResolution) {
      this.texture.resize(size.width, size.height, resolution);
    }
    this.textureWidth = size.width;
    this.textureHeight = size.height;
    this.textureResolution = resolution;
    const margin = cacheMargin(viewport.width, viewport.height);
    this.root.scale.set(t.scale);
    this.root.position.set(t.x + margin, t.y + margin);
    renderer.render({ container: this.root, target: this.texture, clear: true, clearColor: [0, 0, 0, 0] });
    this.shadeCount++;
    this.shaded = true;
    this.invalidated = false;
    this.shadedScale = t.scale;
    this.lastShadeMs = frame.nowMs;
    this.covered = coveredWorldRect(t, viewport.width, viewport.height);
    const p = spritePlacement(t, viewport.width, viewport.height);
    this.shadedPlacement = p;
    this.placeSprite();
  }

  /** The sprite's place is fixed in world space between shades; `world` moves it. */
  private placeSprite(): void {
    const p = this.shadedPlacement;
    this.sprite.position.set(p.x, p.y);
    this.sprite.scale.set(p.scale);
    this.sprite.visible = true;
  }

  /** Switches between the sprite (cache on) and the nodes directly in the slot (cache off). */
  private setPath(cacheOn: boolean): void {
    this.cacheOn = cacheOn;
    this.wasVisible = false;
    this.placeNodes();
  }

  private placeNodes(): void {
    if (this.cacheOn) {
      this.root.addChild(...this.nodes);
      this.slot.addChild(this.sprite);
    } else {
      this.slot.addChild(...this.nodes);
      this.sprite.removeFromParent();
    }
  }

  /** Frees the texture and the sprite; the nodes belong to their own layers, which destroy them. */
  destroy(): void {
    this.watch.destroy();
    this.sprite.destroy();
    this.texture?.destroy(true);
    this.texture = null;
    this.root.removeChildren();
    this.slot.removeChildren();
  }
}
