import { describe, expect, it } from 'vitest';
import {
  discProfile,
  discProfileAlpha,
  FRONT_SPOT_PX,
  GREY_CIRCLE_GROW,
  GREY_CIRCLE_PAD_PX,
  greyCircle,
  greyMatrix,
  groupMeta,
  legBlend,
  unitFrameMeta,
  type UnitFigureMeta,
} from './troopGrey';

// A single spearman facing E, as the sandbox pack measured it.
const ONE_SPEARMAN: UnitFigureMeta = { feet: [103.5, 181], box: [95, 152, 112, 190] };

describe('unitFrameMeta', () => {
  it("stands a frame's figures on the anchor, in the atlas's box", () => {
    expect(unitFrameMeta([95, 158, 105, 190])).toEqual({ feet: [100, 186], box: [95, 158, 105, 190] });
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

describe('greyCircle', () => {
  it('sits on the middle column, 70 % of the way from the top to the feet, sized from the taller half-extent of a lone figure', () => {
    // 17 px wide, 29 px from the top to the feet: the height wins.
    expect(greyCircle(ONE_SPEARMAN)).toEqual({ cx: 103.5, cy: 152 + 29 * 0.7, r: 14.5 * GREY_CIRCLE_GROW + GREY_CIRCLE_PAD_PX });
  });

  it('is sized from the half-width of a wide squad', () => {
    expect(greyCircle({ feet: [100, 186], box: [40, 150, 160, 190] }).r).toBe(60 * GREY_CIRCLE_GROW + GREY_CIRCLE_PAD_PX);
  });
});

describe('discProfile', () => {
  it('keeps the inner 65 % at full strength and fades the rest out with a smoothstep', () => {
    expect([0, 0.65, 1, 1.5].map((d) => discProfile(d))).toEqual([1, 1, 0, 0]);
    expect(discProfile(0.825)).toBeCloseTo(0.5);
  });

  it('is drawn into a square texture that is full in the middle and empty in the corners', () => {
    const a = discProfileAlpha(64);
    expect(a[32 * 64 + 32]).toBe(255);
    expect(a[0]).toBe(0);
  });
});

describe('greyMatrix', () => {
  const apply = (m: number[], [r, g, b]: number[]) => [0, 1, 2].map((row) => m[row * 5]! * r! + m[row * 5 + 1]! * g! + m[row * 5 + 2]! * b!);

  it('turns a colour into its luminance grey at the given brightness and keeps alpha', () => {
    const [r, g, b] = apply(greyMatrix(0.7), [1, 0.5, 0]);
    expect(r).toBeCloseTo((0.299 + 0.587 * 0.5) * 0.7);
    expect(g).toBeCloseTo(r!);
    expect(b).toBeCloseTo(r!);
    expect(greyMatrix(0.7).slice(15)).toEqual([0, 0, 0, 1, 0]);
  });

  it('keeps white white at full brightness', () => {
    apply(greyMatrix(1), [1, 1, 1]).forEach((c) => expect(c).toBeCloseTo(1));
  });
});

describe('legBlend', () => {
  const grass = { greyed: false, frontSpot: false };
  const forest = { greyed: true, frontSpot: false };
  const barracks = { greyed: true, frontSpot: true };

  it('gives a squad standing on a building hex its full grey spot and the front spot', () => {
    expect(legBlend(barracks, barracks, 0)).toEqual({ grey: 1, frontPx: FRONT_SPOT_PX });
  });

  it('greys a forest hex but keeps the squad on its centre', () => {
    expect(legBlend(forest, forest, 0)).toEqual({ grey: 1, frontPx: 0 });
  });

  it('blends both along a leg, so nothing pops at the hex edge', () => {
    expect(legBlend(grass, barracks, 0.5)).toEqual({ grey: 0.5, frontPx: FRONT_SPOT_PX / 2 });
    expect(legBlend(barracks, grass, 1)).toEqual({ grey: 0, frontPx: 0 });
  });
});
