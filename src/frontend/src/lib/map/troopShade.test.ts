import { describe, expect, it } from 'vitest';
import {
  backdropEllipse,
  backdropKeep,
  backdropKeepAlpha,
  ellipseProfile,
  ellipseProfileAlpha,
  FRONT_SPOT_PX,
  groupMeta,
  legBlend,
  poolEllipse,
  type UnitFigureMeta,
} from './troopShade';

// A single spearman facing E, as the sandbox pack measured it: a narrow figure whose pool is held at its 60 px minimum.
const ONE_SPEARMAN: UnitFigureMeta = { feet: [103.5, 181], box: [95, 152, 112, 190] };

describe('poolEllipse', () => {
  it('centres the pool on the feet and squashes it like the top face (92 / 200)', () => {
    expect(poolEllipse(ONE_SPEARMAN)).toEqual({ cx: 103.5, cy: 181, rx: 60, ry: 27.6 });
  });

  it('grows with the squad: 2.7 x (half-width + 5), between 60 and 100 px', () => {
    expect(poolEllipse({ feet: [100, 186], box: [70, 150, 130, 190] }).rx).toBeCloseTo(94.5);
    expect(poolEllipse({ feet: [100, 186], box: [20, 150, 180, 190] }).rx).toBe(100);
  });
});

describe('backdropEllipse', () => {
  it('reaches from the feet to the top of the box, 1.5 x its half-width and 1.3 x its half-height plus 8 px', () => {
    const e = backdropEllipse(ONE_SPEARMAN);
    expect(e.cx).toBe(103.5);
    expect(e.cy).toBeCloseTo(152 + 29 * 0.55);
    expect(e.rx).toBeCloseTo(8.5 * 1.5 + 8);
    expect(e.ry).toBeCloseTo(14.5 * 1.3 + 8);
  });
});

describe('groupMeta', () => {
  it('is the frame itself for one unmoved part', () => {
    expect(groupMeta([{ meta: ONE_SPEARMAN, dx: 0, dy: 0 }])).toEqual({ feet: [103.5, 181], box: [95, 152, 112, 190] });
  });

  it('boxes every moved part together, the feet line averaged by width', () => {
    const wide: UnitFigureMeta = { feet: [100, 180], box: [70, 160, 130, 185] };
    expect(groupMeta([{ meta: wide, dx: 0, dy: -20 }, { meta: ONE_SPEARMAN, dx: -40, dy: 10 }])).toEqual({
      feet: [(55 + 130) / 2, ((180 - 20) * 60 + (181 + 10) * 17) / 77],
      box: [55, 140, 130, 200],
    });
  });
});

describe('ellipseProfile', () => {
  it('keeps the inner half at full strength and fades the outer half out with a smoothstep', () => {
    expect([0, 0.5, 0.75, 1, 1.5].map((d) => ellipseProfile(d))).toEqual([1, 1, 0.5, 0, 0]);
  });

  it('is drawn into a square texture that is full in the middle and empty in the corners', () => {
    const a = ellipseProfileAlpha(64);
    expect(a[32 * 64 + 32]).toBe(255);
    expect(a[0]).toBe(0);
  });
});

describe('backdropKeep', () => {
  it('keeps the whole backdrop over the building above the top face', () => {
    expect(backdropKeep(100, 100)).toBe(1);
  });

  it('fades it out towards the hex outline: none at the outline, half 18 px inside it, all of it in the middle', () => {
    expect(backdropKeep(100, 141)).toBe(0);
    expect(backdropKeep(100, 158)).toBeCloseTo(0.5);
    expect(backdropKeep(100, 186)).toBe(1);
  });

  it('is drawn into a 200 x 300 mask texture', () => {
    const a = backdropKeepAlpha();
    expect(a).toHaveLength(200 * 300);
    expect(a[100 * 200 + 100]).toBe(255);
    expect(a[141 * 200 + 100]).toBe(0);
  });
});

describe('legBlend', () => {
  const grass = { shaded: false, frontSpot: false };
  const forest = { shaded: true, frontSpot: false };
  const barracks = { shaded: true, frontSpot: true };

  it('gives a squad standing on a building hex its full shade and the front spot', () => {
    expect(legBlend(barracks, barracks, 0)).toEqual({ shade: 1, frontPx: FRONT_SPOT_PX });
  });

  it('shades a forest hex but keeps the squad on its centre', () => {
    expect(legBlend(forest, forest, 0)).toEqual({ shade: 1, frontPx: 0 });
  });

  it('blends both along a leg, so nothing pops at the hex edge', () => {
    expect(legBlend(grass, barracks, 0.5)).toEqual({ shade: 0.5, frontPx: FRONT_SPOT_PX / 2 });
    expect(legBlend(barracks, grass, 1)).toEqual({ shade: 0, frontPx: 0 });
  });
});
