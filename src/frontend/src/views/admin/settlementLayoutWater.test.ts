import { describe, expect, it } from 'vitest';
import { isoGridPosition, isoTopPoints, type Point } from '../../lib/hex/geometry';
import { neighbors } from '../../lib/hex/coords';
import { TILE_ORIENTATIONS } from '../../lib/map/types';
import {
  edgeMidpoint,
  edgeOf,
  hasShore,
  riverPath,
  riverStrokeWidth,
  shoreWedgePoints,
} from './settlementLayoutWater';

const W = 64;
const H = 40;

function area(points: Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

describe('settlementLayoutWater', () => {
  it.each(TILE_ORIENTATIONS.map((d, i) => [d, i] as const))(
    'the %s edge midpoint is halfway to the neighbour in that direction',
    (direction, index) => {
      const origin = { q: 3, r: -2 };
      const neighbour = neighbors(origin)[index]!;
      const a = isoGridPosition(origin, W, H);
      const b = isoGridPosition(neighbour, W, H);

      const mid = edgeMidpoint(direction, W, H);
      expect(a.x + mid.x).toBeCloseTo((a.x + b.x) / 2 + W / 2, 6);
      expect(a.y + mid.y).toBeCloseTo((a.y + b.y) / 2 + H / 2, 6);
    },
  );

  it('an edge runs between two adjacent hexagon corners', () => {
    const [p, q] = edgeOf('E', W, H);
    const corners = isoTopPoints(W, H);
    expect(corners).toContainEqual(p);
    expect(corners).toContainEqual(q);
  });

  it('a half shore is the centre plus four corners and covers half the hex', () => {
    const wedge = shoreWedgePoints(['E', 'NE', 'NW'], W, H);
    expect(wedge).toHaveLength(5);
    expect(area(wedge)).toBeCloseTo(area(isoTopPoints(W, H)) / 2, 6);
  });

  it('wedge size follows the number of water edges, wrapping around the polygon start', () => {
    const hex = area(isoTopPoints(W, H));
    expect(area(shoreWedgePoints(['E'], W, H))).toBeCloseTo(hex / 6, 6);
    expect(area(shoreWedgePoints(['SE', 'E'], W, H))).toBeCloseTo(hex / 3, 6);
    // NW, W and SW are edges 3, 0 and 5: a run across the polygon's index 5 -> 0 seam.
    expect(shoreWedgePoints(['NW', 'W', 'SW'], W, H)).toHaveLength(5);
    expect(area(shoreWedgePoints(['SE', 'E', 'NE'], W, H))).toBeCloseTo(hex / 2, 6);
  });

  it('the wedge of one edge touches exactly that neighbour border', () => {
    const [a, b] = edgeOf('E', W, H);
    const wedge = shoreWedgePoints(['E'], W, H);
    expect(wedge).toHaveLength(3);
    expect(wedge[1]).toEqual(a);
    expect(wedge[2]).toEqual(b);
  });

  it('draws one segment per inflow plus the outflow, all meeting at the centre', () => {
    const d = riverPath(['W', 'NW'], 'E', W, H);
    expect(d.match(/M/g)).toHaveLength(3);
    expect(d).toContain(`L ${(W / 2).toFixed(2)} ${(H / 2).toFixed(2)}`);
    expect(riverPath([], 'E', W, H).match(/M/g)).toHaveLength(1);
    expect(riverPath(['W'], null, W, H).match(/M/g)).toHaveLength(1);
  });

  it('draws rivers thicker than streams', () => {
    expect(riverStrokeWidth('river', W)).toBeGreaterThan(riverStrokeWidth('widen', W));
    expect(riverStrokeWidth('widen', W)).toBeGreaterThan(riverStrokeWidth('stream', W));
  });

  it('only inlet, shore, half and mouth bog kinds have a lake shore', () => {
    expect(['inlet', 'shore', 'half', 'mouth'].every(hasShore)).toBe(true);
    expect(['bog', 'lake', 'creek', 'creekspring'].some(hasShore)).toBe(false);
  });
});
