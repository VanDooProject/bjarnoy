// @vitest-environment jsdom
// Pixi's GlProgram probes a throwaway canvas for the max fragment precision
// as it compiles, so constructing a real FogField needs a DOM.
import { describe, expect, it, vi } from 'vitest';
import { BufferImageSource, Texture, type Renderer, type UniformGroup } from 'pixi.js';
import { FogField, nearestArmyVisionSources } from './FogField';
import { MAX_ARMY_VISION_SOURCES } from './fogShader';
import { FOG_FIELD_DRIFT_INTERVAL_MS } from './fogFieldPlan';

function fogUniformsOf(field: FogField): UniformGroup {
  return (field as unknown as { uniforms: UniformGroup }).uniforms;
}

describe('FogField army vision sources', () => {
  // Regression: the uniform was declared without `size`, which Pixi defaults
  // to 1. A size-1 vec2 syncs via gl.uniform2f(v[0], v[1]), so only the first
  // point reached the GPU and every other slot of the shader's
  // `uArmyVisionSources[MAX_ARMY_VISION_SOURCES]` stayed at its (0, 0)
  // default. One army in transit hid the bug; a second one had the shader
  // read slot 1 as world origin and punch a reveal disc into the fog there,
  // far from any army.
  it('declares as many array slots as the shader reads', () => {
    const layer = new FogField();

    expect(fogUniformsOf(layer).uniformStructures.uArmyVisionSources.size).toBe(MAX_ARMY_VISION_SOURCES);
  });

  it('uploads every source, not just the first', () => {
    const layer = new FogField();

    layer.setArmyVisionSources(
      [
        { x: 11, y: 22, radiusHexes: 6 },
        { x: 33, y: 44, radiusHexes: 1 },
      ],
      { x: 3, y: 4 },
    );

    const uniforms = fogUniformsOf(layer).uniforms;
    expect(Array.from(uniforms.uArmyVisionSources as Float32Array).slice(0, 4)).toEqual([11, 22, 33, 44]);
    expect(uniforms.uArmyVisionCount).toBe(2);
    expect(Array.from(uniforms.uArmyHexSize as Float32Array)).toEqual([3, 4]);
  });

  it('uploads one radius per source, in the same slot order', () => {
    const layer = new FogField();

    layer.setArmyVisionSources(
      [
        { x: 0, y: 0, radiusHexes: 6 },
        { x: 1, y: 1, radiusHexes: 1 },
        { x: 2, y: 2, radiusHexes: 3 },
      ],
      { x: 1, y: 1 },
    );

    const radii = fogUniformsOf(layer).uniforms.uArmyVisionRadii as Float32Array;
    expect(Array.from(radii).slice(0, 3)).toEqual([6, 1, 3]);
  });

  it('declares one radius slot per source slot', () => {
    const layer = new FogField();

    expect(fogUniformsOf(layer).uniformStructures.uArmyVisionRadii.size).toBe(MAX_ARMY_VISION_SOURCES);
  });

  // The ramps are per source now: the uniform only carries the offsets and margins relative to a source's own radius, so
  // it no longer moves with any one army's vision.
  it('keeps the ramp offsets and margins relative to each source radius', () => {
    const layer = new FogField();
    const ramp = () => Array.from(fogUniformsOf(layer).uniforms.uArmyRamp as Float32Array);
    const before = ramp();

    layer.setArmyVisionSources([{ x: 0, y: 0, radiusHexes: 3 }], { x: 1, y: 1 });

    expect(before).toEqual([-0.25, 4, 0.75, 6]);
    expect(ramp()).toEqual(before);
  });

  // The shader loops to uArmyVisionCount, so a count past the array length
  // would read slots that were never written — the same (0, 0) disc again.
  it('clamps the count to the array length', () => {
    const layer = new FogField();
    const points = Array.from({ length: MAX_ARMY_VISION_SOURCES + 3 }, (_, i) => ({ x: i, y: i, radiusHexes: 2 }));

    layer.setArmyVisionSources(points, { x: 1, y: 1 });

    expect(fogUniformsOf(layer).uniforms.uArmyVisionCount).toBe(MAX_ARMY_VISION_SOURCES);
  });

  // Guild shared vision (§1a) can put more armies on the march than the shader holds: the ones near the camera must keep their reveal,
  // whatever their place in the list (own armies come first, guildmates' after them).
  it('keeps the sources nearest the focus when there are more than the shader holds', () => {
    const layer = new FogField();
    const far = Array.from({ length: MAX_ARMY_VISION_SOURCES }, (_, i) => ({ x: 1000 + i, y: 1000, radiusHexes: 2 }));
    const near = { x: 1, y: 1, radiusHexes: 5 };

    layer.setArmyVisionSources([...far, near], { x: 1, y: 1 }, { x: 0, y: 0 });

    const radii = fogUniformsOf(layer).uniforms.uArmyVisionRadii as Float32Array;
    expect(Array.from(radii.slice(0, MAX_ARMY_VISION_SOURCES))).toContain(5);
    expect(fogUniformsOf(layer).uniforms.uArmyVisionCount).toBe(MAX_ARMY_VISION_SOURCES);
  });
});

describe('nearestArmyVisionSources', () => {
  it('returns every source, in order, when they fit', () => {
    const sources = [{ x: 5, y: 0, radiusHexes: 1 }, { x: 1, y: 0, radiusHexes: 2 }];
    expect(nearestArmyVisionSources(sources, { x: 0, y: 0 }, 2)).toEqual(sources);
  });

  it('drops the farthest past the limit and keeps the rest in their order', () => {
    const a = { x: 9, y: 0, radiusHexes: 1 };
    const b = { x: 1, y: 0, radiusHexes: 2 };
    const c = { x: 2, y: 0, radiusHexes: 3 };
    expect(nearestArmyVisionSources([a, b, c], { x: 0, y: 0 }, 2)).toEqual([b, c]);
  });
});

describe('FogField overview and window texels', () => {
  const PLACEMENT = { scale: [0.5, 0.25] as [number, number], offset: [0.1, 0.2] as [number, number], texels: [32, 48] as [number, number] };
  const texture = () =>
    new Texture({ source: new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 255]), width: 1, height: 1 }) });

  it('has no overview until one is set', () => {
    expect(fogUniformsOf(new FogField()).uniforms.uHasOverview).toBe(0);
  });

  it('setOverviewTexture enables the overview and uploads its placement', () => {
    const layer = new FogField();
    const overview = texture();

    layer.setOverviewTexture(overview, PLACEMENT);

    const uniforms = fogUniformsOf(layer).uniforms;
    expect(uniforms.uHasOverview).toBe(1);
    expect(Array.from(uniforms.uWorldToOverviewScale as Float32Array)).toEqual([0.5, 0.25]);
    expect(Array.from(uniforms.uWorldToOverviewOffset as Float32Array)).toEqual([0.10000000149011612, 0.20000000298023224]);
    // The window's own placement is untouched.
    expect(Array.from(uniforms.uWorldToMaskScale as Float32Array)).toEqual([0, 0]);
  });

  it('setPlacement uploads the window texel size, and setMaskTexture keeps the previous one for the cross-fade', () => {
    const layer = new FogField();
    layer.setMaskTexture(texture(), PLACEMENT);
    const uniforms = fogUniformsOf(layer).uniforms;
    expect(Array.from(uniforms.uMaskTexels as Float32Array)).toEqual([32, 48]);
    expect(Array.from(uniforms.uMaskTexelsPrev as Float32Array)).toEqual([0, 0]);

    layer.setMaskTexture(texture(), { ...PLACEMENT, texels: [64, 64] });

    expect(Array.from(uniforms.uMaskTexels as Float32Array)).toEqual([64, 64]);
    expect(Array.from(uniforms.uMaskTexelsPrev as Float32Array)).toEqual([32, 48]);
  });
});

describe('FogField update rules', () => {
  const CAMERA = { x: 100, y: 50, zoom: 1 };
  const VIEWPORT = { width: 800, height: 600 };
  const SOURCES = () => [{ x: 5, y: 6, radiusHexes: 3 }];
  const HEX = { x: 2, y: 3 };

  function setup() {
    const render = vi.fn();
    const renderer = { render } as unknown as Renderer;
    const field = new FogField();
    field.setCamera(CAMERA, VIEWPORT);
    field.setArmyVisionSources(SOURCES(), HEX);
    field.setDebug({ warpEnabled: true, showRawMask: false, showEffectiveMask: false });
    return { field, render, renderer };
  }

  it('does not render again while idle, however often unchanged values are pushed in', () => {
    const { field, render, renderer } = setup();
    field.tick(0, false);
    expect(field.update(renderer)).toBe(true);

    for (let i = 1; i <= 5; i++) {
      field.setArmyVisionSources(SOURCES(), HEX);
      field.setDebug({ warpEnabled: true, showRawMask: false, showEffectiveMask: false });
      field.setCamera({ ...CAMERA }, { ...VIEWPORT });
      field.tick(i * 1000, false);
      expect(field.update(renderer)).toBe(false);
    }

    expect(render).toHaveBeenCalledTimes(1);
  });

  it('renders once per drift interval while drifting', () => {
    const { field, render, renderer } = setup();
    field.tick(0, true);
    field.update(renderer);

    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS - 1, true);
    field.update(renderer);
    expect(render).toHaveBeenCalledTimes(1);

    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS, true);
    field.update(renderer);
    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS + 50, true);
    field.update(renderer);
    expect(render).toHaveBeenCalledTimes(2);

    field.tick(2 * FOG_FIELD_DRIFT_INTERVAL_MS, true);
    field.update(renderer);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it('cross-fades from the previous drift snapshot to the newest over one interval, and shows other renders alone', () => {
    const { field, renderer } = setup();
    const blendB = () => field.compositeUniforms.uniforms.uFieldBlendB as number;
    field.tick(0, true);
    field.update(renderer); // first render: slot B (newest starts at A), shown alone
    expect(blendB()).toBe(1);

    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS, true);
    field.update(renderer); // drift render into slot A; B is the previous snapshot
    expect(blendB()).toBe(1);
    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS + FOG_FIELD_DRIFT_INTERVAL_MS / 2, true);
    field.update(renderer);
    expect(blendB()).toBeCloseTo(0.5);
    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS * 2 - 1, true);
    field.update(renderer);
    expect(blendB()).toBeLessThan(0.01);

    field.setArmyVisionSources([{ x: 9, y: 9, radiusHexes: 3 }], HEX); // a non-drift trigger: only the new render shows
    field.tick(FOG_FIELD_DRIFT_INTERVAL_MS * 2, true);
    field.update(renderer);
    expect(blendB()).toBe(1);
  });

  // update() is not called while the fog quads are hidden, so a fade that ends in that time must still be rendered later.
  it('re-renders after a reveal fade that finished while the field was not being updated', () => {
    const { field, render, renderer } = setup();
    field.tick(0, false);
    field.update(renderer);
    const placeholder = new Texture({ source: new BufferImageSource({ resource: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 }) });
    field.setMaskTexture(placeholder);
    field.tick(performance.now(), false);
    field.update(renderer);
    const rendered = render.mock.calls.length;

    field.tick(performance.now() + 5000, false); // the fade completes here, with no update() call
    field.tick(performance.now() + 6000, false);

    expect(field.update(renderer)).toBe(true);
    expect(render.mock.calls.length).toBe(rendered + 1);
    field.tick(performance.now() + 7000, false);
    expect(field.update(renderer)).toBe(false);
  });

  it('reports a reveal cross-fade as running until it has finished', () => {
    const { field } = setup();
    expect(field.revealing).toBe(false);
    const placeholder = new Texture({ source: new BufferImageSource({ resource: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 }) });
    field.setMaskTexture(placeholder);
    field.tick(performance.now(), false);
    expect(field.revealing).toBe(true);
    field.tick(performance.now() + 5000, false);
    expect(field.revealing).toBe(false);
  });

  it('covers all ground until the first mask has faded in, and not again for a later mask', () => {
    const { field } = setup();
    const mask = () => new Texture({ source: new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 255]), width: 1, height: 1 }) });
    expect(field.coversAllGround).toBe(true);
    field.setMaskTexture(mask());
    field.tick(performance.now(), false);
    expect(field.coversAllGround).toBe(true);
    field.tick(performance.now() + 5000, false);
    expect(field.coversAllGround).toBe(false);

    field.setMaskTexture(mask());
    expect(field.revealing).toBe(true);
    expect(field.coversAllGround).toBe(false);
  });

  it('does not cover all ground while an overview is set: the shader draws it until the first mask is there', () => {
    const { field } = setup();
    const overview = new Texture({ source: new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 }) });
    field.setOverviewTexture(overview, { scale: [1, 1], offset: [0, 0], texels: [1, 1] });
    expect(field.coversAllGround).toBe(false);
    field.clearOverviewTexture();
    expect(field.coversAllGround).toBe(true);
  });

  it('stops covering all ground when a second mask replaces the first one mid-fade', () => {
    const { field } = setup();
    const mask = () => new Texture({ source: new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 255]), width: 1, height: 1 }) });
    field.setMaskTexture(mask());
    field.setMaskTexture(mask());
    expect(field.coversAllGround).toBe(false);
  });
});
