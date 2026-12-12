import { describe, expect, it } from 'vitest';
import { millReachFor } from './millReach';
import { hexDistance } from '../hex/coords';
import { radiusBoostPercent } from './buildingEconomy';
import type { Tile } from './types';

const MILL = { q: 0, r: 0 };
type Overrides = Record<string, Partial<Tile>>;

function world(overrides: Overrides) {
  return (q: number, r: number): Tile => ({ q, r, terrain: 'grass', ownerId: 'me', ...overrides[`${q},${r}`] });
}
const sawmill = (level: number, extra: Partial<Tile> = {}): Tile => ({
  q: 0,
  r: 0,
  terrain: 'grass',
  ownerId: 'me',
  buildingType: 'sawmill',
  buildingLevel: level,
  ...extra,
});
const lumberjack = (extra: Partial<Tile> = {}): Partial<Tile> => ({ buildingType: 'lumberjack', buildingLevel: 1, ...extra });

describe('millReachFor', () => {
  it('boosts an own, standing lumberjack in range and reports the percent', () => {
    const getTile = world({ '1,0': lumberjack() });
    const result = millReachFor(MILL, sawmill(1), getTile)!;
    expect(result.boosted).toEqual([{ q: 1, r: 0 }]);
    expect(result.percent).toBe(radiusBoostPercent(1));
    expect(result.reach.some((c) => c.q === 0 && c.r === 0)).toBe(false);
  });

  it('skips another owner, a level-0 building, one outside the realm, one out of range and the wrong type', () => {
    const getTile = world({
      '1,0': lumberjack({ ownerId: 'rival' }),
      '0,1': lumberjack({ buildingLevel: 0 }),
      '-1,0': lumberjack({ buildingOutsideRealm: true }),
      '2,0': lumberjack(),
      '-1,1': { buildingType: 'farm', buildingLevel: 3 },
    });
    expect(millReachFor(MILL, sawmill(1), getTile)!.boosted).toEqual([]);
  });

  it('grows with the level: range 1 at L1, 2 at L5 and L6, 3 at L9', () => {
    const none = world({});
    const sizes = [1, 5, 6, 9].map((level) => millReachFor(MILL, sawmill(level), none)!);
    expect(sizes.map((r) => r.range)).toEqual([1, 2, 2, 3]);
    expect(sizes.map((r) => r.reach.length)).toEqual([6, 18, 18, 36]);
    for (const r of sizes) expect(r.reach.every((c) => hexDistance(MILL, c) <= r.range)).toBe(true);
  });

  it('reaches the target beyond range 1 once the mill is leveled up', () => {
    const getTile = world({ '2,0': lumberjack() });
    expect(millReachFor(MILL, sawmill(1), getTile)!.boosted).toEqual([]);
    expect(millReachFor(MILL, sawmill(5), getTile)!.boosted).toEqual([{ q: 2, r: 0 }]);
  });

  it('is null for a level-0 mill, an outside-realm mill and a building that is no mill', () => {
    const none = world({});
    expect(millReachFor(MILL, sawmill(0), none)).toBeNull();
    expect(millReachFor(MILL, sawmill(3, { buildingOutsideRealm: true }), none)).toBeNull();
    expect(millReachFor(MILL, { ...sawmill(3), buildingType: 'lumberjack' }, none)).toBeNull();
    expect(millReachFor(MILL, null, none)).toBeNull();
  });
});
