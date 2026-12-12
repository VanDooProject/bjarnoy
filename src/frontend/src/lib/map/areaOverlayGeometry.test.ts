import { describe, expect, it } from 'vitest';
import { hexUnionOutline } from '../hex/geometry';
import { borderFractionNear, borderLoopFrom, dashPolyline, halfPolyline, labelPlacement, polylineUpTo } from './areaOverlayGeometry';

const W = 168;
const H = 78;
const ring1 = [
  { q: 0, r: 0 },
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];
const loop = () => borderLoopFrom(hexUnionOutline(ring1, W, H));
const len = (poly: { x: number; y: number }[]) => poly.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - poly[i]!.x, p.y - poly[i]!.y), 0);

describe('border loop', () => {
  it('starts at the bottom-most vertex and its two halves each cover half the perimeter', () => {
    const l = loop();
    expect(l.points.every((p) => p.y <= l.points[0]!.y + 1e-6)).toBe(true);
    const a = halfPolyline(l, 1);
    const b = halfPolyline(l, -1);
    expect(len(a)).toBeCloseTo(l.total / 2, 4);
    expect(len(b)).toBeCloseTo(l.total / 2, 4);
    expect(a.at(-1)!.x).toBeCloseTo(b.at(-1)!.x, 4);
    expect(a.at(-1)!.y).toBeCloseTo(b.at(-1)!.y, 4);
  });

  it('measures the fraction along the half: bottom early, top late', () => {
    const l = loop();
    const bottom = borderFractionNear(l, { x: l.points[0]!.x, y: l.points[0]!.y - 1 });
    const topMost = l.points.reduce((t, p) => (p.y < t.y ? p : t));
    const top = borderFractionNear(l, { x: topMost.x, y: topMost.y + 1 });
    expect(bottom).toBeLessThan(0.1);
    expect(top).toBeGreaterThan(0.8);
  });
});

describe('dashes', () => {
  it('cuts 10 on / 7 off along a polyline', () => {
    const dashes = dashPolyline([{ x: 0, y: 0 }, { x: 34, y: 0 }], 10, 7);
    expect(dashes).toHaveLength(2);
    expect(dashes[0]).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(dashes[1]![0]!.x).toBeCloseTo(17, 6);
    expect(dashes[1]!.at(-1)!.x).toBeCloseTo(27, 6);
  });

  it('keeps a dash bending round a corner as one dash', () => {
    const dashes = dashPolyline([{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 20 }], 10, 7);
    expect(dashes[0]).toHaveLength(3);
  });

  it('polylineUpTo draws a partial length', () => {
    expect(len(polylineUpTo([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 0.75))).toBeCloseTo(15, 6);
  });
});

describe('label placement', () => {
  it('lies on the top-right flat edge, upright-rotated, outside the reach', () => {
    const l = loop();
    const placed = labelPlacement(l, 20)!;
    expect(Math.abs(placed.rotation)).toBeLessThanOrEqual(Math.PI / 2);
    expect(Math.abs(placed.rotation)).toBeLessThanOrEqual((35 * Math.PI) / 180);
    const cx = l.points.reduce((s, p) => s + p.x, 0) / l.points.length;
    const cy = l.points.reduce((s, p) => s + p.y, 0) / l.points.length;
    expect(placed.x).toBeGreaterThan(cx);
    expect(placed.y).toBeLessThan(cy);
  });
});
