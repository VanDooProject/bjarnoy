// @vitest-environment jsdom
import { Container, type Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { DRIFT_HEIGHT_FRAGMENT, DRIFT_SPAN_TILES, WindDrifts } from './windDrifts';

const viewOf = (drifts: WindDrifts) => (drifts.filter.resources as { windDriftUniforms: { uniforms: Record<string, Float32Array> } }).windDriftUniforms.uniforms;

describe('WindDrifts', () => {
  it('works the field out once, whatever the number of shades', () => {
    const render = vi.fn();
    const drifts = new WindDrifts(168, 0.46);
    drifts.bake({ render } as unknown as Renderer);
    // The heights, then their shade.
    expect(render).toHaveBeenCalledTimes(2);
    drifts.bake({ render } as unknown as Renderer);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('repeats without a seam: every noise has a whole number of cells in the texture', () => {
    const scales = [...DRIFT_HEIGHT_FRAGMENT.matchAll(/(?:rough|tiled|ridge)\(p[^;]*?vec2\(([\d.]+)(?:, ([\d.]+))?\), \d/g)].flatMap((m) => [m[1], m[2]].filter(Boolean));
    scales.push(...[...DRIFT_HEIGHT_FRAGMENT.matchAll(/rough\(p, ([\d.]+),/g)].map((m) => m[1]));
    expect(scales.length).toBeGreaterThan(6);
    for (const scale of scales) expect((Number(scale) * DRIFT_SPAN_TILES) % 1).toBeCloseTo(0, 6);
  });

  it('follows the camera the ground is shaded with, and pins the area so that Pixi measures no sprite', () => {
    const drifts = new WindDrifts(168, 0.46);
    const ground = new Container();
    drifts.setView(ground, { x: 40, y: -25, scale: 1.5 }, { minX: -100, minY: -50, maxX: 500, maxY: 350 });
    expect([...viewOf(drifts).uView]).toEqual([40, -25, 1.5]);
    expect(ground.filterArea).toMatchObject({ x: -100, y: -50, width: 600, height: 400 });
  });

  it('keeps the hexes with something on them, one texel each, and says when they changed', () => {
    const drifts = new WindDrifts(168, 0.46);
    const { open } = drifts as unknown as { open: { resource: Uint8Array } };
    const sheltered = () => [...open.resource].flatMap((v, i) => (v === 0 ? [i] : []));
    expect(drifts.setSheltered([])).toBe(false);
    // Row by r, column by q, wrapped: a hex left of or above the origin has its place too.
    expect(drifts.setSheltered([{ q: 3, r: 2 }, { q: -1, r: 0 }])).toBe(true);
    expect(sheltered()).toEqual([255, 2 * 256 + 3]);
    expect(drifts.setSheltered([{ q: 3, r: 2 }, { q: -1, r: 0 }])).toBe(false);
    expect(drifts.setSheltered([{ q: 3, r: 2 }])).toBe(true);
    expect(sheltered()).toEqual([2 * 256 + 3]);
  });
});
