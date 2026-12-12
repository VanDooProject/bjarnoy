import { describe, expect, it } from 'vitest';
import { IN_TOTAL_MS, OUT_TOTAL_MS, REDUCED_FADE_MS, areaOverlayFrame } from './areaOverlayMotion';

const items = [{ at: 0.1 }, { at: 0.9 }];

describe('areaOverlayFrame IN', () => {
  it('starts empty and ends fully drawn', () => {
    const start = areaOverlayFrame(0, 'in', items);
    expect(start.border).toBe(0);
    expect(start.tintAlpha).toBe(0);
    expect(start.arrows.every((a) => a.alpha === 0 && a.scale === 0)).toBe(true);
    expect(start.label.scale).toBe(0);
    expect(areaOverlayFrame(IN_TOTAL_MS, 'in', items).border).toBe(1);
    const end = areaOverlayFrame(IN_TOTAL_MS + 200, 'in', items);
    expect(end.border).toBe(1);
    expect(end.tintAlpha).toBe(1);
    expect(end.outlineAlpha).toBe(1);
    expect(end.arrows).toEqual([{ alpha: 1, scale: 1 }, { alpha: 1, scale: 1 }]);
    expect(end.label).toEqual({ alpha: 1, scale: 1 });
    expect(end.done).toBe(true);
    expect(start.done).toBe(false);
  });

  it('draws the border monotonically', () => {
    let last = -1;
    for (let t = 0; t <= 700; t += 20) {
      const b = areaOverlayFrame(t, 'in', items).border;
      expect(b).toBeGreaterThanOrEqual(last);
      last = b;
    }
  });

  it('pops an arrow near the bottom of the border before one near the top, the label last', () => {
    // at 300 ms the line has passed the early arrow only
    const mid = areaOverlayFrame(300, 'in', items);
    expect(mid.arrows[0]!.scale).toBeGreaterThan(0);
    expect(mid.arrows[1]!.scale).toBe(0);
    expect(mid.label.scale).toBe(0);
    // by 620 ms both arrows are out but the label is not
    const late = areaOverlayFrame(620, 'in', items);
    expect(late.arrows[1]!.scale).toBeGreaterThan(0);
    expect(late.label.scale).toBe(0);
    expect(areaOverlayFrame(650, 'in', items).label.scale).toBeGreaterThan(0);
  });

  it('overshoots to 1.3 then settles through 0.92 to 1', () => {
    const early = [{ at: 0 }];
    expect(areaOverlayFrame(72, 'in', early).arrows[0]!.scale).toBeCloseTo(1.3, 1);
    expect(areaOverlayFrame(144, 'in', early).arrows[0]!.scale).toBeCloseTo(0.92, 1);
    expect(areaOverlayFrame(204, 'in', early).arrows[0]!.scale).toBeCloseTo(1, 1);
  });

  it('fades the tint in over 240 ms and the outline over 120-360 ms', () => {
    expect(areaOverlayFrame(120, 'in', items).tintAlpha).toBeCloseTo(0.5, 5);
    expect(areaOverlayFrame(120, 'in', items).outlineAlpha).toBe(0);
    expect(areaOverlayFrame(240, 'in', items).tintAlpha).toBe(1);
    expect(areaOverlayFrame(240, 'in', items).outlineAlpha).toBeCloseTo(0.5, 5);
  });
});

describe('areaOverlayFrame OUT', () => {
  it('pulls back, pops away and clears at the end', () => {
    const start = areaOverlayFrame(0, 'out', items);
    expect(start.border).toBe(1);
    expect(start.tintAlpha).toBe(1);
    expect(start.arrows[0]).toEqual({ alpha: 1, scale: 1 });
    expect(start.done).toBe(false);
    const popped = areaOverlayFrame(140, 'out', items);
    expect(popped.arrows[0]!.scale).toBeCloseTo(0, 5);
    expect(popped.arrows[0]!.alpha).toBeCloseTo(0, 5);
    const end = areaOverlayFrame(OUT_TOTAL_MS, 'out', items);
    expect(end.border).toBe(0);
    expect(end.tintAlpha).toBe(0);
    expect(end.outlineAlpha).toBe(0);
    expect(end.done).toBe(true);
  });
});

describe('areaOverlayFrame reduced motion', () => {
  it('only fades: border full, scales 1', () => {
    const half = areaOverlayFrame(REDUCED_FADE_MS / 2, 'in', items, true);
    expect(half.border).toBe(1);
    expect(half.tintAlpha).toBeCloseTo(0.5, 5);
    expect(half.arrows.every((a) => a.scale === 1 && Math.abs(a.alpha - 0.5) < 1e-9)).toBe(true);
    expect(half.label.scale).toBe(1);
    expect(areaOverlayFrame(REDUCED_FADE_MS, 'in', items, true).done).toBe(true);
    const out = areaOverlayFrame(REDUCED_FADE_MS, 'out', items, true);
    expect(out.tintAlpha).toBe(0);
    expect(out.border).toBe(1);
    expect(out.done).toBe(true);
  });
});
