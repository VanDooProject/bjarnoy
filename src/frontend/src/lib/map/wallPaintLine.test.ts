import { describe, expect, it } from 'vitest';
import { computeWallLine, nearestDirection, wallPaintPath } from './wallPaintLine';
import type { AxialCoord } from '../hex/coords';

const stock = { wood: 100, stone: 100, food: 100, iron: 100 };
const row = (n: number): AxialCoord[] => Array.from({ length: n }, (_, i) => ({ q: i, r: 0 }));
const cost = { wood: 10, stone: 5 };

describe('wallPaintPath', () => {
  it('is one straight when start and end lie on a straight line of the grid', () => {
    expect(wallPaintPath({ q: 0, r: 0 }, { q: 3, r: 0 })).toEqual(row(4));
    expect(wallPaintPath({ q: 0, r: 0 }, { q: 0, r: -2 })).toEqual([{ q: 0, r: 0 }, { q: 0, r: -1 }, { q: 0, r: -2 }]);
    expect(wallPaintPath({ q: 2, r: 1 }, { q: 2, r: 1 })).toEqual([{ q: 2, r: 1 }]);
  });

  it('is two straights joined by one wide bend when the end is off every straight line', () => {
    // (3, 1) = 3 steps east (1, 0) + 1 step south-east (0, 1): neighbouring directions, so one bend.
    const path = wallPaintPath({ q: 0, r: 0 }, { q: 3, r: 1 });
    expect(path).toEqual([{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }, { q: 3, r: 1 }]);
    const steps = path.slice(1).map((c, i) => ({ q: c.q - path[i]!.q, r: c.r - path[i]!.r }));
    const turns = steps.slice(1).filter((s, i) => s.q !== steps[i]!.q || s.r !== steps[i]!.r);
    expect(turns).toHaveLength(1);
  });

  it('runs the first straight in the direction the drag first moved, which moves the corner', () => {
    const end = { q: 3, r: 1 };
    // First move south-east (0, 1): that straight comes first.
    expect(wallPaintPath({ q: 0, r: 0 }, end, nearestDirection({ q: 0, r: 1 }))).toEqual([
      { q: 0, r: 0 }, { q: 0, r: 1 }, { q: 1, r: 1 }, { q: 2, r: 1 }, { q: 3, r: 1 },
    ]);
    // First move east (1, 0): east first.
    expect(wallPaintPath({ q: 0, r: 0 }, end, nearestDirection({ q: 1, r: 0 }))[1]).toEqual({ q: 1, r: 0 });
  });

  it('takes the nearer of the two directions when the first move was in neither', () => {
    // First move north-east (1, -1); the line to (3, 1) runs east and south-east: east is the nearer one.
    expect(wallPaintPath({ q: 0, r: 0 }, { q: 3, r: 1 }, nearestDirection({ q: 1, r: -1 }))[1]).toEqual({ q: 1, r: 0 });
  });

  it('every step goes to a neighbouring hex', () => {
    for (const end of [{ q: -4, r: 2 }, { q: 2, r: -5 }, { q: -1, r: -3 }, { q: 5, r: 5 }]) {
      const path = wallPaintPath({ q: 0, r: 0 }, end);
      expect(path.at(-1)).toEqual(end);
      for (let i = 1; i < path.length; i++) {
        const d = { q: path[i]!.q - path[i - 1]!.q, r: path[i]!.r - path[i - 1]!.r };
        expect(Math.max(Math.abs(d.q), Math.abs(d.r), Math.abs(d.q + d.r))).toBe(1);
      }
    }
  });
});

describe('computeWallLine', () => {
  it('adds up the cost of the green hexes', () => {
    const line = computeWallLine({ path: row(3), fit: () => ({ fits: true, cost }), stock, queueRoom: 10 });
    expect(line.hexes.map((h) => h.fits)).toEqual([true, true, true]);
    expect(line.count).toBe(3);
    expect(line.cost).toEqual({ wood: 30, stone: 15 });
    expect(line.stoppedAt).toBeNull();
  });

  it('counts a hex that is in the path twice once', () => {
    const path = [...row(2), { q: 0, r: 0 }];
    const line = computeWallLine({ path, fit: () => ({ fits: true, cost }), stock, queueRoom: 10 });
    expect(line.hexes).toHaveLength(2);
  });

  it('tells the fit check which earlier hexes of the line are already wall', () => {
    const seen: number[] = [];
    computeWallLine({
      path: row(3),
      fit: (_hex, earlier) => {
        seen.push(earlier.length);
        return { fits: true, cost };
      },
      stock,
      queueRoom: 10,
    });
    expect(seen).toEqual([0, 1, 2]);
  });

  it('a hex that is red is left out, does not count as wall for the next, and the line goes on', () => {
    const earliers: AxialCoord[][] = [];
    const line = computeWallLine({
      path: row(3),
      fit: (hex, earlier) => {
        earliers.push([...earlier]);
        return { fits: hex.q !== 1, cost };
      },
      stock,
      queueRoom: 10,
    });
    expect(line.hexes.map((h) => h.fits)).toEqual([true, false, true]);
    expect(line.count).toBe(2);
    expect(line.cost).toEqual({ wood: 20, stone: 10 });
    expect(earliers[2]).toEqual([{ q: 0, r: 0 }]);
    expect(line.stoppedAt).toBeNull();
  });

  it('stops at the first hex the stock can no longer pay for, all line hexes added up', () => {
    const line = computeWallLine({ path: row(6), fit: () => ({ fits: true, cost }), stock: { ...stock, wood: 35 }, queueRoom: 10 });
    expect(line.hexes.map((h) => h.fits)).toEqual([true, true, true, false]);
    expect(line.stoppedAt).toBe(3);
    expect(line.count).toBe(3);
    expect(line.cost).toEqual({ wood: 30, stone: 15 });
  });

  it('stops at the first hex the queue has no room for', () => {
    const line = computeWallLine({ path: row(5), fit: () => ({ fits: true, cost }), stock, queueRoom: 2 });
    expect(line.hexes.map((h) => h.fits)).toEqual([true, true, false]);
    expect(line.stoppedAt).toBe(2);
    expect(line.count).toBe(2);
  });

  it('does not stop at a red hex that costs nothing: only a hex that fits can run out of stock', () => {
    const line = computeWallLine({ path: row(3), fit: (h) => ({ fits: h.q === 0 }), stock, queueRoom: 0 + 1 });
    expect(line.hexes.map((h) => h.fits)).toEqual([true, false, false]);
    expect(line.stoppedAt).toBeNull();
  });
});
