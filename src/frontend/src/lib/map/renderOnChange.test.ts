import { Container, Graphics, Sprite, Texture, TextureSource, UniformGroup } from 'pixi.js';
import type { RenderGroup } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { CLIP_MOTION_STEP_MS, CLIP_STEP_NOMINAL_MS, MOTION_STEP_MS, MotionClock, SLOW_MOTION_STEP_MS, ShaderStateWatch, ShapeGraphics, clearIfDrawn, sceneHasPendingChanges, shownOnStage, wholeSteps } from './renderOnChange';
import { advanceClipFrame } from './clipPlayback';

/**
 * Clears the bookkeeping the way Pixi's RenderGroupSystem does at the end of a render (updateRenderGroupTransforms, the renderable
 * update and the structure rebuild), without a renderer: every container's change flags and every group's pending lists.
 */
function settle(root: Container): void {
  const clearContainer = (container: Container) => {
    container.didChange = false;
    (container as unknown as { _updateFlags: number })._updateFlags = 0;
    (container as Sprite).didViewUpdate = false;
    container.children.forEach(clearContainer);
  };
  const clearGroup = (group: RenderGroup) => {
    for (const depth in group.childrenToUpdate) group.childrenToUpdate[depth].index = 0;
    group.childrenRenderablesToUpdate.index = 0;
    group.structureDidChange = false;
    group.renderGroupChildren.forEach(clearGroup);
  };
  clearContainer(root);
  clearGroup(root.renderGroup!);
}

function settledScene() {
  const root = new Container({ isRenderGroup: true });
  const layer = new Container();
  const sprite = new Sprite(Texture.EMPTY);
  const graphics = new Graphics().rect(0, 0, 4, 4).fill(0xffffff);
  layer.addChild(sprite, graphics);
  root.addChild(layer);
  settle(root);
  return { root, layer, sprite, graphics };
}

describe('sceneHasPendingChanges', () => {
  it('reports a root that never rendered', () => {
    expect(sceneHasPendingChanges(new Container())).toBe(true);
  });

  it('reports nothing for a settled scene', () => {
    const { root } = settledScene();
    expect(sceneHasPendingChanges(root)).toBe(false);
  });

  const cases: Array<[string, (s: ReturnType<typeof settledScene>) => void]> = [
    ['a moved child', (s) => { s.sprite.x += 3; }],
    ['a changed alpha', (s) => { s.layer.alpha = 0.5; }],
    ['a toggled visible', (s) => { s.sprite.visible = false; }],
    ['an added child', (s) => { s.layer.addChild(new Container()); }],
    ['a removed child', (s) => { s.layer.removeChild(s.sprite); }],
    ['a redrawn Graphics', (s) => { s.graphics.clear().rect(0, 0, 8, 8).fill(0xff0000); }],
    ['a swapped Sprite texture', (s) => { s.sprite.texture = new Texture({ source: new TextureSource({ width: 2, height: 2 }) }); }],
  ];
  it.each(cases)('reports %s and is quiet again once settled', (_name, change) => {
    const scene = settledScene();
    change(scene);
    expect(sceneHasPendingChanges(scene.root)).toBe(true);
    settle(scene.root);
    expect(sceneHasPendingChanges(scene.root)).toBe(false);
  });

  it('looks into nested render groups', () => {
    const root = new Container({ isRenderGroup: true });
    const nested = new Container({ isRenderGroup: true });
    const child = new Container();
    nested.addChild(child);
    root.addChild(nested);
    settle(root);
    expect(sceneHasPendingChanges(root)).toBe(false);
    child.x = 5;
    expect(sceneHasPendingChanges(root)).toBe(true);
  });
});

describe('ShapeGraphics', () => {
  type Dot = { x: number; r: number };
  const setup = () => {
    const graphics = new Graphics();
    const drawn: Dot[] = [];
    const shown = new ShapeGraphics<Dot>(graphics, (g, dot) => {
      drawn.push(dot);
      g.circle(dot.x, 0, dot.r).fill(0xffffff);
    });
    return { graphics, drawn, shown };
  };

  it('leaves the Graphics alone while the shapes stay equal', () => {
    const { graphics, drawn, shown } = setup();
    shown.show([{ x: 1, r: 2 }]);
    const clear = vi.spyOn(graphics, 'clear');
    shown.show([{ x: 1, r: 2 }]);
    expect(drawn).toHaveLength(1);
    expect(clear).not.toHaveBeenCalled();
  });

  it('redraws all shapes when one changed, came or went, and empties for none', () => {
    const { graphics, drawn, shown } = setup();
    shown.show([{ x: 1, r: 2 }]);
    shown.show([{ x: 1, r: 2 }, { x: 5, r: 2 }]);
    shown.show([{ x: 1, r: 2 }, { x: 6, r: 2 }]);
    expect(drawn.map((d) => d.x)).toEqual([1, 1, 5, 1, 6]);
    shown.show([]);
    expect(graphics.context.instructions).toHaveLength(0);
  });
});

describe('clearIfDrawn', () => {
  it('leaves an empty Graphics unchanged, so an idle per-tick redraw costs no render', () => {
    const { root, layer } = settledScene();
    const empty = new Graphics();
    layer.addChild(empty);
    settle(root);
    clearIfDrawn(empty);
    expect(sceneHasPendingChanges(root)).toBe(false);
  });

  it('clears a Graphics that holds a drawing', () => {
    const { root, graphics } = settledScene();
    clearIfDrawn(graphics);
    expect(graphics.context.instructions).toHaveLength(0);
    expect(sceneHasPendingChanges(root)).toBe(true);
  });
});

describe('shownOnStage', () => {
  it('is false under a hidden ancestor', () => {
    const { layer, sprite } = settledScene();
    expect(shownOnStage(sprite)).toBe(true);
    layer.visible = false;
    expect(shownOnStage(sprite)).toBe(false);
  });
});

function makeGroup(initial: Record<string, number | Float32Array>) {
  const spec: Record<string, { value: number | Float32Array; type: string }> = {};
  for (const [name, value] of Object.entries(initial)) spec[name] = { value, type: typeof value === 'number' ? 'f32' : 'vec3<f32>' };
  return new UniformGroup(spec as never) as UniformGroup & { uniforms: Record<string, number | Float32Array> };
}

describe('ShaderStateWatch', () => {
  it('is changed on the first call, then quiet while nothing differs', () => {
    const group = makeGroup({ uTime: 0, uColor: new Float32Array([1, 2, 3]) });
    const source = new TextureSource({ width: 2, height: 2 });
    const watch = new ShaderStateWatch();
    watch.watch({ group, uMask: source }, () => true);
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('sees a uniform number change once', () => {
    const group = makeGroup({ uTime: 0 });
    const watch = new ShaderStateWatch();
    watch.watch({ group }, () => true);
    watch.changed();
    group.uniforms.uTime = 5;
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('sees an element of a typed-array uniform change when it is mutated in place', () => {
    const group = makeGroup({ uColor: new Float32Array([1, 2, 3]) });
    const watch = new ShaderStateWatch();
    watch.watch({ group }, () => true);
    watch.changed();
    (group.uniforms.uColor as Float32Array)[1] = 9;
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('sees a swapped resource', () => {
    const a = new TextureSource({ width: 2, height: 2 });
    const b = new TextureSource({ width: 2, height: 2 });
    const resources: Record<string, unknown> = { uMask: a };
    const watch = new ShaderStateWatch();
    watch.watch(resources, () => true);
    watch.changed();
    resources.uMask = b;
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('treats a Texture like its source', () => {
    const texture = new Texture({ source: new TextureSource({ width: 2, height: 2 }) });
    const watch = new ShaderStateWatch();
    watch.watch({ uMask: texture }, () => true);
    watch.changed();
    expect(watch.changed()).toBe(false);
    texture.source.update();
    expect(watch.changed()).toBe(true);
    watch.destroy();
  });

  it('sees a source updated in place once, and a resize', () => {
    const source = new TextureSource({ width: 2, height: 2 });
    const watch = new ShaderStateWatch();
    watch.watch({ uMask: source }, () => true);
    watch.changed();
    source.update();
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    source.resize(4, 4);
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('ignores a hidden shader and reports what changed meanwhile once it shows again', () => {
    const group = makeGroup({ uTime: 0 });
    let shown = true;
    const watch = new ShaderStateWatch();
    watch.watch({ group }, () => shown);
    watch.changed();
    shown = false;
    group.uniforms.uTime = 1;
    expect(watch.changed()).toBe(false);
    group.uniforms.uTime = 2;
    expect(watch.changed()).toBe(false);
    shown = true;
    expect(watch.changed()).toBe(true);
    expect(watch.changed()).toBe(false);
    watch.destroy();
  });

  it('stops listening to sources after destroy', () => {
    const source = new TextureSource({ width: 2, height: 2 });
    const watch = new ShaderStateWatch();
    watch.watch({ uMask: source }, () => true);
    watch.changed();
    watch.destroy();
    expect(source.listenerCount('update')).toBe(0);
  });
});

describe('MotionClock', () => {
  const stepsOver = (deltaMs: number, ticks: number, stepMs = MOTION_STEP_MS) => {
    const clock = new MotionClock(stepMs);
    const stepped: number[] = [];
    for (let i = 0; i < ticks; i++) if (clock.step(deltaMs) !== null) stepped.push(i);
    return stepped;
  };

  it('starts at once and returns the first delta', () => {
    expect(new MotionClock().step(16.7)).toBe(16.7);
  });

  it('steps every second tick at 60 Hz', () => {
    expect(stepsOver(1000 / 60, 7)).toEqual([0, 2, 4, 6]);
  });

  it('steps every fifth tick at 144 Hz', () => {
    expect(stepsOver(1000 / 144, 11)).toEqual([0, 5, 10]);
  });

  it('steps the shared motion every fifth tick at 60 Hz and every twelfth at 144 Hz while clips play (12 fps)', () => {
    expect(stepsOver(1000 / 60, 11, CLIP_MOTION_STEP_MS)).toEqual([0, 5, 10]);
    expect(stepsOver(1000 / 144, 25, CLIP_MOTION_STEP_MS)).toEqual([0, 12, 24]);
  });

  it('steps the shared motion every sixth tick at 60 Hz and every fourteenth at 144 Hz without clips (10 fps)', () => {
    expect(stepsOver(1000 / 60, 13, SLOW_MOTION_STEP_MS)).toEqual([0, 6, 12]);
    expect(stepsOver(1000 / 144, 29, SLOW_MOTION_STEP_MS)).toEqual([0, 14, 28]);
  });

  it('switches its step length from the next tick on', () => {
    const clock = new MotionClock(SLOW_MOTION_STEP_MS);
    const steps: number[] = [];
    for (let tick = 0; tick < 12; tick++) {
      if (tick === 1) clock.setStepMs(CLIP_MOTION_STEP_MS);
      if (clock.step(1000 / 60) !== null) steps.push(tick);
    }
    expect(steps).toEqual([0, 5, 10]);
  });

  it('returns the accumulated delta', () => {
    const clock = new MotionClock();
    clock.step(16);
    expect(clock.step(16)).toBeNull();
    expect(clock.step(17)).toBe(33);
    expect(MOTION_STEP_MS).toBeLessThan(1000 / 30);
  });
});

describe('wholeSteps', () => {
  it('rounds a measured step to whole 12 fps steps, at least one', () => {
    expect(wholeSteps(83.4)).toBe(CLIP_STEP_NOMINAL_MS);
    expect(wholeSteps(100)).toBe(CLIP_STEP_NOMINAL_MS);
    expect(wholeSteps(170)).toBe(2 * CLIP_STEP_NOMINAL_MS);
    expect(wholeSteps(10)).toBe(CLIP_STEP_NOMINAL_MS);
  });

  it('makes a 6 fps clip change frame on every second step however the measured steps jitter', () => {
    const clip = { frameCount: 16, fps: 6, playback: 'loop' as const, pause: 0 };
    // Start right on a frame boundary, the worst case for float error.
    const state = { playedMs: 5 * (1000 / 6), frame: 5 };
    const measured = [83.3, 100, 83.3, 83.4, 100, 83.2, 83.3, 100, 100, 83.3, 83.3, 83.3];
    const changedAt: number[] = [];
    measured.forEach((ms, step) => {
      if (advanceClipFrame(clip, state, wholeSteps(ms)) !== undefined) changedAt.push(step);
    });
    expect(changedAt).toEqual([1, 3, 5, 7, 9, 11]);
  });
});
