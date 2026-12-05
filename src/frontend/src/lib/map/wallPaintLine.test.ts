import { describe, expect, it } from 'vitest';
import { appendPaintHex, computeWallLine } from './wallPaintLine';
import type { AxialCoord } from '../hex/coords';

const stock = { wood: 100, stone: 100, food: 100, iron: 100 };
const row = (n: number): AxialCoord[] => Array.from({ length: n }, (_, i) => ({ q: i, r: 0 }));
const cost = { wood: 10, stone: 5 };

describe('appendPaintHex', () => {
  it('starts the path with the first hex', () => {
    expect(appendPaintHex([], { q: 2, r: 1 })).toEqual([{ q: 2, r: 1 }]);
  });
  it('fills in the hexes the pointer skipped along the straight hex line', () => {
    expect(appendPaintHex([{ q: 0, r: 0 }], { q: 3, r: 0 })).toEqual(row(4));
  });
  it('does not add a hex twice and returns the same path when nothing is new', () => {
    const path = row(3);
    expect(appendPaintHex(path, { q: 1, r: 0 })).toBe(path);
    expect(appendPaintHex(path, { q: 2, r: 0 })).toBe(path);
    expect(appendPaintHex(path, { q: 4, r: 0 })).toEqual(row(5));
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
