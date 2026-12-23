// @vitest-environment jsdom
import { Container, type Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { DRIFT_BAKE_FRAGMENT, DRIFT_SPAN_TILES, SnowDrifts } from './snowDrifts';

const viewOf = (drifts: SnowDrifts) => (drifts.filter.resources as { snowDriftUniforms: { uniforms: Record<string, Float32Array> } }).snowDriftUniforms.uniforms;

describe('SnowDrifts', () => {
  it('works the field out once, whatever the number of shades', () => {
    const render = vi.fn();
    const drifts = new SnowDrifts(168, 0.46);
    drifts.bake({ render } as unknown as Renderer);
    drifts.bake({ render } as unknown as Renderer);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('repeats without a seam: every noise has a whole number of cells in the texture', () => {
    const scales = [...DRIFT_BAKE_FRAGMENT.matchAll(/(?:rough|tiled|ridge)\(p[^;]*?vec2\(([\d.]+)(?:, ([\d.]+))?\), \d/g)].flatMap((m) => [m[1], m[2]].filter(Boolean));
    scales.push(...[...DRIFT_BAKE_FRAGMENT.matchAll(/rough\(p, ([\d.]+),/g)].map((m) => m[1]));
    expect(scales.length).toBeGreaterThan(6);
    for (const scale of scales) expect((Number(scale) * DRIFT_SPAN_TILES) % 1).toBeCloseTo(0, 6);
  });

  it('follows the camera the ground is shaded with, and pins the area so that Pixi measures no sprite', () => {
    const drifts = new SnowDrifts(168, 0.46);
    const ground = new Container();
    drifts.setView(ground, { x: 40, y: -25, scale: 1.5 }, { minX: -100, minY: -50, maxX: 500, maxY: 350 });
    expect([...viewOf(drifts).uView]).toEqual([40, -25, 1.5]);
    expect(ground.filterArea).toMatchObject({ x: -100, y: -50, width: 600, height: 400 });
  });
});
