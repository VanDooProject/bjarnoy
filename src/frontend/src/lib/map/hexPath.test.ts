import { describe, expect, it } from 'vitest';
import { coordKey, hexDistance, hexLine, neighbors, type AxialCoord } from '../hex/coords';
import { BURNT_BRIDGE_LEAVE_COST, findPath, findSeaPath, FLEET_SAND_COST, HALF_OPEN_END_COST, hoursFrom, leaveCost, MAX_TINT_HEXES, pathCost, reachableFrom, reachableRange, seaPathCost, timeOnHex, type MovementRules, type PathContext } from './hexPath';
import type { Terrain } from './types';

// Mirrors HexPathfinder's own cost tables (issue #159 part A/B) — kept as a
// literal here rather than imported, since the whole point of the golden
// fixture (hexPath.golden.test.ts) is to catch the two sides drifting apart;
// a plain unit test is free to use its own small numbers.
const RULES: MovementRules = {
  land: { grass: 1, sand: 1.1, forest: 1.3, mountain: 2, bog: 2 },
  riverCrossingCost: 8,
};

/** `wide`: the river hexes that are wide rivers (impassable); every other river hex is a stream. */
function contextFor(terrain: Map<string, Terrain>, rivers: Set<string> = new Set(), wide: Set<string> = new Set()): PathContext {
  return {
    terrainAt: (c) => terrain.get(coordKey(c)) ?? 'sea',
    isRiver: (c) => rivers.has(coordKey(c)),
    isWideRiver: (c) => wide.has(coordKey(c)),
    rules: RULES,
    hexesPerHour: 1,
  };
}

function grid(coords: AxialCoord[], terrain: Terrain): Map<string, Terrain> {
  return new Map(coords.map((c) => [coordKey(c), terrain]));
}

describe('hoursFrom', () => {
  it('prefers cheap terrain over shorter raw distance', () => {
    // Everything not listed defaults to sea (impassable), so Dijkstra has
    // exactly two candidate routes from (0,0) to (3,0): a 3-hop direct one
    // over bog (2.0/hex, 5.0h total) and a 4-hop detour around it over
    // grass (1.0/hex, 4.0h total) — fewer hexes is not what wins here.
    // (Bog stands in for the mountain this test used before mountains became impassable.)
    const direct = [
      { q: 1, r: 0 },
      { q: 2, r: 0 },
    ];
    const destination = { q: 3, r: 0 };
    const detour = [
      { q: 1, r: -1 },
      { q: 2, r: -1 },
      { q: 3, r: -1 },
    ];
    const terrain = new Map([
      ...grid([{ q: 0, r: 0 }], 'grass'),
      ...grid(direct, 'bog'),
      ...grid(detour, 'grass'),
      [coordKey(destination), 'grass' as Terrain],
    ]);

    const ctx = contextFor(terrain);
    const hours = hoursFrom({ q: 0, r: 0 }, ctx, 20);

    // Direct: steps of (1+2)/2, (2+2)/2 and (2+1)/2 = 1.5 + 2.0 + 1.5 = 5.0h.
    // Detour: 4 grass steps of 1.0 = 4.0h. Detour wins.
    expect(hours.get(coordKey(destination))).toBeCloseTo(4.0, 10);
  });

  it('treats sea as impassable to land units', () => {
    const terrain = grid([{ q: 0, r: 0 }], 'grass');
    // Every neighbour of the origin defaults to 'sea' (absent from the map).
    const ctx = contextFor(terrain);
    const hours = hoursFrom({ q: 0, r: 0 }, ctx, 100);

    expect([...hours.keys()]).toEqual([coordKey({ q: 0, r: 0 })]);
  });

  it('bills the stream flat crossing cost half wading in and half wading out, same as HexPathfinder', () => {
    const terrain = grid(
      [
        { q: 0, r: 0 },
        { q: 1, r: 0 },
        { q: 2, r: 0 },
      ],
      'grass',
    );
    const ctx = contextFor(terrain, new Set([coordKey({ q: 1, r: 0 })]));
    const hours = hoursFrom({ q: 0, r: 0 }, ctx, 20);

    // (1 + 9) / 2 into the river tile and (9 + 1) / 2 onto the far bank = 10h.
    expect(hours.get(coordKey({ q: 2, r: 0 }))).toBeCloseTo(10, 10);
  });

  it('routes around a river when the detour is cheaper than the crossing penalty', () => {
    // hexDistance(a, b) is 2, and (1,0) is the *only* hex adjacent to both —
    // so any detour around it needs an extra hop (3 instead of 2), same
    // shape as the real generator: going around a river tile always costs
    // at least one extra hop.
    const a = { q: 0, r: 0 };
    const b = { q: 2, r: 0 };
    const riverTile = { q: 1, r: 0 };
    const detour = [
      { q: 1, r: -1 },
      { q: 2, r: -1 },
    ];
    const terrain = grid([a, b, riverTile, ...detour], 'grass');
    const ctx = contextFor(terrain, new Set([coordKey(riverTile)]));
    const hours = hoursFrom(a, ctx, 20);

    // Direct: (1 + 9) / 2 into the river and (9 + 1) / 2 out of it = 10h.
    // Detour: two grass hexes (1 each) then b (1) = 3h. Detour wins.
    expect(hours.get(coordKey(b))).toBeCloseTo(3, 10);
  });

  it('never reports an hour figure past maxHours', () => {
    const coords: AxialCoord[] = [];
    for (let q = -6; q <= 6; q++) {
      for (let r = -6; r <= 6; r++) coords.push({ q, r });
    }
    const ctx = contextFor(grid(coords, 'grass'));
    const hours = hoursFrom({ q: 0, r: 0 }, ctx, 3);

    for (const value of hours.values()) {
      expect(value).toBeLessThanOrEqual(3);
    }
    // Sanity: the bound actually excluded something (else the test proves nothing).
    expect(hours.size).toBeLessThan(coords.length);
  });

  it('never visits more than MAX_TINT_HEXES hexes even with an unbounded maxHours', () => {
    const coords: AxialCoord[] = [];
    for (let q = -80; q <= 80; q++) {
      for (let r = -80; r <= 80; r++) coords.push({ q, r });
    }
    const ctx = contextFor(grid(coords, 'grass'));
    const hours = hoursFrom({ q: 0, r: 0 }, ctx, 10_000);

    expect(hours.size).toBeLessThanOrEqual(MAX_TINT_HEXES);
  });
});

describe('reachableRange', () => {
  it('for an ordinary dispatch (origin === home), collapses to 2 x one-way hours', () => {
    const coords: AxialCoord[] = [];
    for (let q = -5; q <= 5; q++) {
      for (let r = -5; r <= 5; r++) coords.push({ q, r });
    }
    const ctx = contextFor(grid(coords, 'grass'));
    const origin = { q: 0, r: 0 };
    const oneWay = hoursFrom(origin, ctx, 10);
    const range = reachableRange(origin, origin, 10, ctx);

    for (const [key, total] of range) {
      expect(total).toBeCloseTo(2 * oneWay.get(key)!, 10);
    }
  });

  it('excludes hexes whose round trip exceeds hoursOfFood', () => {
    const coords: AxialCoord[] = [];
    for (let q = -5; q <= 5; q++) {
      for (let r = -5; r <= 5; r++) coords.push({ q, r });
    }
    const ctx = contextFor(grid(coords, 'grass'));
    const origin = { q: 0, r: 0 };
    const range = reachableRange(origin, origin, 4, ctx);

    // 4h of food, round trip: reachable one-way hours must be <= 2.0.
    for (const [, total] of range) {
      expect(total).toBeLessThanOrEqual(4);
    }
    expect(range.get(coordKey({ q: 2, r: 0 }))).toBeCloseTo(4, 10);
    expect(range.has(coordKey({ q: 3, r: 0 }))).toBe(false);
  });

  it('sums two independent one-way fills for a field order (origin !== home)', () => {
    const coords: AxialCoord[] = [];
    for (let q = -6; q <= 6; q++) {
      for (let r = -6; r <= 6; r++) coords.push({ q, r });
    }
    const ctx = contextFor(grid(coords, 'grass'));
    const origin = { q: -2, r: 0 };
    const home = { q: 2, r: 0 };
    const range = reachableRange(origin, home, 20, ctx);

    const fromOrigin = hoursFrom(origin, ctx, 20);
    const fromHome = hoursFrom(home, ctx, 20);
    const midpoint = coordKey({ q: 0, r: 0 });
    expect(range.get(midpoint)).toBeCloseTo(fromOrigin.get(midpoint)! + fromHome.get(midpoint)!, 10);
  });

  it('is empty when there is no food to spend', () => {
    const ctx = contextFor(grid([{ q: 0, r: 0 }], 'grass'));
    expect(reachableRange({ q: 0, r: 0 }, { q: 0, r: 0 }, 0, ctx).size).toBe(0);
  });
});

describe('findPath', () => {
  it('keeps an open-grass route on the straight line between the endpoints', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 30, r: -12 };
    const everywhere: PathContext = { ...contextFor(new Map()), terrainAt: () => 'grass' };

    const path = findPath(from, to, everywhere)!;

    expect(path).toHaveLength(hexDistance(from, to) + 1);
    expect(path[0]).toEqual(from);
    expect(path.at(-1)).toEqual(to);
    // standard hex line: cube lerp and round
    const n = hexDistance(from, to);
    const line = Array.from({ length: n + 1 }, (_, k) => {
      const t = k / n;
      const x = from.q + (to.q - from.q) * t;
      const z = from.r + (to.r - from.r) * t;
      const y = -x - z;
      let rx = Math.round(x);
      const ry = Math.round(y);
      let rz = Math.round(z);
      const [dx, dy, dz] = [Math.abs(rx - x), Math.abs(ry - y), Math.abs(rz - z)];
      if (dx > dy && dx > dz) rx = -ry - rz;
      else if (!(dy > dz)) rz = -rx - ry;
      return { q: rx, r: rz };
    });
    for (const hex of path) expect(Math.min(...line.map((l) => hexDistance(l, hex)))).toBeLessThanOrEqual(1);
  });

  // A 5x3 meadow: q 0..4, r -1..1 (fits a parallelogram, everything else is sea).
  const meadow = (): Map<string, Terrain> => {
    const t = new Map<string, Terrain>();
    for (let q = 0; q <= 4; q++) for (let r = -1; r <= 1; r++) t.set(coordKey({ q, r }), 'grass');
    return t;
  };
  const from = { q: 0, r: 0 };
  const to = { q: 4, r: 0 };

  it('walks a straight line over open grass, endpoints included', () => {
    const path = findPath(from, to, contextFor(meadow()))!;
    expect(path.map(coordKey)).toEqual(['0,0', '1,0', '2,0', '3,0', '4,0']);
    expect(pathCost(path, contextFor(meadow()))).toBe(4);
  });

  it('splits the cost of a path into the time spent on each hex: half on the first and the last, the full price between', () => {
    const ctx = contextFor(meadow());
    const path = findPath(from, to, ctx)!;
    const times = path.map((_, i) => timeOnHex(path, i, ctx));
    expect(times).toEqual([0.5, 1, 1, 1, 0.5]);
    expect(times.reduce((a, b) => a + b, 0)).toBe(pathCost(path, ctx));
  });

  it('returns null when an endpoint is sea or the sea cuts the two apart', () => {
    expect(findPath(from, { q: 9, r: 9 }, contextFor(meadow()))).toBeNull();
    const split = meadow();
    for (let r = -1; r <= 1; r++) split.set(coordKey({ q: 2, r }), 'sea');
    expect(findPath(from, to, contextFor(split))).toBeNull();
  });

  it('is the identity for from === to', () => {
    expect(findPath(from, from, contextFor(meadow()))).toEqual([from]);
  });

  it('crosses a stream at the flat crossing cost when there is no way round', () => {
    const rivers = new Set(['2,0']);
    const ctx = contextFor(meadow(), rivers);
    // Cheaper to go round than to pay +8 for (2,0).
    const path = findPath(from, to, ctx)!;
    expect(path.map(coordKey)).not.toContain('2,0');
    // With no room to go round, it crosses.
    const corridor = grid([from, { q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }, to], 'grass');
    const crossed = findPath(from, to, contextFor(corridor, rivers))!;
    expect(crossed.map(coordKey)).toContain('2,0');
    expect(pathCost(crossed, contextFor(corridor, rivers))).toBe(4 + 8);
  });
});

describe('PathContext.restrictions (the game rules are the default)', () => {
  const corridor = (terrain: Terrain = 'grass'): Map<string, Terrain> => {
    const t = new Map<string, Terrain>();
    for (let q = 0; q <= 4; q++) t.set(coordKey({ q, r: 0 }), q === 2 ? terrain : 'grass');
    return t;
  };
  const from = { q: 0, r: 0 };
  const to = { q: 4, r: 0 };
  const withRestrictions = (ctx: PathContext, restrictions: PathContext['restrictions']): PathContext => ({ ...ctx, restrictions });
  const allOff = { wideRiversImpassable: false, mountainsImpassable: false, streamsIgnoreTerrain: false };

  it('applies the same rules whether restrictions are absent or empty, and the preview can switch them all off', () => {
    const base = contextFor(corridor('mountain'), new Set(['2,0']));
    const expected = findPath(from, to, base)!;
    expect(findPath(from, to, withRestrictions(base, {}))).toEqual(expected);
    // A stream over a mountain: a flat 9, not 2 + 8.
    expect(pathCost(expected, base)).toBe(1 + 9 + 1 + 1);
    // Opted out (the preview tool's "before"): terrain cost + 8.
    expect(pathCost(findPath(from, to, withRestrictions(base, allOff))!, withRestrictions(base, allOff))).toBe(1 + (2 + 8) + 1 + 1);
  });

  it('mountains are impassable by default, and passable only when the preview opts out', () => {
    const base = contextFor(corridor('mountain'));
    expect(findPath(from, to, base)).toBeNull();
    expect(findPath(from, to, withRestrictions(base, { mountainsImpassable: false }))).not.toBeNull();
  });

  it('a wide river is impassable by default, a stream is not, and a wide flag on a non-river hex is ignored', () => {
    const rivers = new Set(['2,0']);
    expect(findPath(from, to, contextFor(corridor(), rivers))).not.toBeNull();
    const wide = contextFor(corridor(), rivers, new Set(['2,0']));
    expect(findPath(from, to, wide)).toBeNull();
    expect(findPath(from, to, withRestrictions(wide, { wideRiversImpassable: false }))).not.toBeNull();
    expect(findPath(from, to, contextFor(corridor(), new Set(), new Set(['2,0'])))).not.toBeNull();
  });

  it('blocked hexes stop everyone, a friendlyGate lets a friendly army through that hex only', () => {
    const base = contextFor(corridor());
    const wall = withRestrictions(base, { blocked: (c) => c.q === 2 });
    expect(findPath(from, to, wall)).toBeNull();
    const friendly = withRestrictions(base, { blocked: (c) => c.q === 2, friendlyGate: (c) => c.q === 2 });
    expect(findPath(from, to, friendly)!.map(coordKey)).toEqual(['0,0', '1,0', '2,0', '3,0', '4,0']);
    // A gate somewhere else does not open the wall.
    const wrongGate = withRestrictions(base, { blocked: (c) => c.q === 2, friendlyGate: (c) => c.q === 3 });
    expect(findPath(from, to, wrongGate)).toBeNull();
  });

  it('refuses a blocked destination and feeds reachableFrom and hoursFrom too', () => {
    const base = contextFor(corridor());
    const wall = withRestrictions(base, { blocked: (c) => c.q === 2 });
    expect(findPath(from, { q: 2, r: 0 }, wall)).toBeNull();
    expect([...reachableFrom(from, wall)].sort()).toEqual(['0,0', '1,0']);
    expect([...hoursFrom(from, wall, 100).keys()].sort()).toEqual(['0,0', '1,0']);
  });
});

describe('PathRestrictions.halfOpen (a palisade land end)', () => {
  const corridor = new Map<string, Terrain>();
  for (let q = 0; q <= 4; q++) corridor.set(coordKey({ q, r: 0 }), 'grass');
  const from = { q: 0, r: 0 };
  const to = { q: 4, r: 0 };
  const make = (restrictions: PathContext['restrictions']): PathContext => ({ ...contextFor(corridor), restrictions });
  const wall = (c: AxialCoord) => c.q === 2;

  it('crosses a half-open end at the ground cost plus the penalty, for any army', () => {
    const ctx = make({ blocked: wall, halfOpen: wall });
    const path = findPath(from, to, ctx)!;
    expect(path.map(coordKey)).toContain('2,0');
    expect(pathCost(path, ctx)).toBe(1 + (1 + HALF_OPEN_END_COST) + 1 + 1);
    expect(pathCost(path, ctx)).toBe(7);
    expect(pathCost(path, make({ blocked: wall, halfOpen: wall, halfOpenCost: 5 }))).toBe(1 + (1 + 5) + 1 + 1);
    // A friendly gate on the same hex changes nothing: it is already passable.
    expect(findPath(from, to, make({ blocked: wall, halfOpen: wall, friendlyGate: wall }))).not.toBeNull();
  });

  it('adds the penalty to a forest and to a bog under the end, not to a flat grass price', () => {
    for (const [terrain, ground] of [['forest', 1.3], ['bog', 2]] as const) {
      const land = new Map(corridor);
      land.set(coordKey({ q: 2, r: 0 }), terrain);
      const ctx = make({ blocked: wall, halfOpen: wall });
      const withTerrain = { ...ctx, terrainAt: (c: AxialCoord) => land.get(coordKey(c)) ?? 'sea' } as PathContext;
      const path = findPath(from, to, withTerrain)!;
      expect(pathCost(path, withTerrain)).toBeCloseTo(1 + (ground + HALF_OPEN_END_COST) + 1 + 1, 9);
    }
  });

  it('a sealed end (blocked, not half open) blocks; default off blocks too', () => {
    expect(findPath(from, to, make({ blocked: wall, halfOpen: () => false }))).toBeNull();
    expect(findPath(from, to, make({ blocked: wall }))).toBeNull();
  });

  it('prefers going round when that is cheaper than the penalty', () => {
    const land = new Map(corridor);
    for (const q of [1, 2, 3]) land.set(coordKey({ q, r: 1 }), 'grass');
    const ctx = { ...contextFor(land), restrictions: { blocked: (c: AxialCoord) => c.q === 2 && c.r === 0, halfOpen: (c: AxialCoord) => c.q === 2 && c.r === 0 } };
    const path = findPath(from, to, ctx)!;
    expect(path.map(coordKey)).not.toContain('2,0');
  });
});

describe('streams (the flat crossing cost over any terrain)', () => {
  const corridor = (terrain: Terrain): Map<string, Terrain> => {
    const t = new Map<string, Terrain>();
    for (let q = 0; q <= 4; q++) t.set(coordKey({ q, r: 0 }), q === 2 ? terrain : 'grass');
    return t;
  };
  const from = { q: 0, r: 0 };
  const to = { q: 4, r: 0 };
  const flat = 1 + RULES.riverCrossingCost;

  it('a stream on a mountain hex is walkable at a flat 9, not blocked and not 2 + 8', () => {
    const ctx = contextFor(corridor('mountain'), new Set(['2,0']));
    const path = findPath(from, to, ctx)!;
    expect(path.map(coordKey)).toContain('2,0');
    expect(pathCost(path, ctx)).toBe(1 + flat + 1 + 1);
    // Forest under a stream costs the same flat 9 (not 1.3 + 8).
    const forest = contextFor(corridor('forest'), new Set(['2,0']));
    expect(pathCost([{ q: 1, r: 0 }, { q: 2, r: 0 }], forest)).toBe((1 + flat) / 2);
  });

  it('a mountain hex without a stream stays blocked, and a wide river on a mountain stays impassable', () => {
    expect(findPath(from, to, contextFor(corridor('mountain')))).toBeNull();
    const wide = contextFor(corridor('mountain'), new Set(['2,0']), new Set(['2,0']));
    expect(findPath(from, to, wide)).toBeNull();
  });

  it('a stream over sea or a lake is still impassable', () => {
    expect(findPath(from, to, contextFor(corridor('sea'), new Set(['2,0'])))).toBeNull();
    expect(findPath(from, to, contextFor(corridor('lake' as Terrain), new Set(['2,0'])))).toBeNull();
  });

  it('range tint: a stream-on-a-mountain pass is reachable at its flat cost, a mountain wall is not', () => {
    const pass = contextFor(corridor('mountain'), new Set(['2,0']));
    expect(hoursFrom(from, pass, 100).get('4,0')).toBeCloseTo(1 + flat + 1 + 1, 10);
    expect(hoursFrom(from, contextFor(corridor('mountain')), 100).has('4,0')).toBe(false);
  });
});

describe('a step is billed half and half', () => {
  const row = (...terrains: Terrain[]) => new Map(terrains.map((t, q) => [coordKey({ q, r: 0 }), t]));
  const line = (n: number): AxialCoord[] => Array.from({ length: n }, (_, q) => ({ q, r: 0 }));

  it('costs half the hex left plus half the hex entered, the same both ways', () => {
    const ctx = contextFor(row('grass', 'forest', 'grass'));
    expect(pathCost(line(3), ctx)).toBeCloseTo((1 + 1.3) / 2 + (1.3 + 1) / 2, 9);
    expect(pathCost([...line(3)].reverse(), ctx)).toBeCloseTo(pathCost(line(3), ctx), 9);
    expect(hoursFrom({ q: 0, r: 0 }, ctx, 100).get('2,0')).toBeCloseTo(2.3, 9);
  });

  it('leaves a hex at the price it is entered at, wherever entering is allowed', () => {
    const ctx = contextFor(row('grass', 'sand', 'forest', 'bog', 'grass'), new Set(['4,0']));
    // Grass, the hex, grass: the walk costs the hex's enter price plus the two grass halves (1.0), so enter = walk - 1.
    const withGrass: PathContext = { ...ctx, terrainAt: (h) => (h.r === 1 ? 'grass' : ctx.terrainAt(h)), isRiver: (h) => h.r === 0 && ctx.isRiver(h) };
    const grass = { q: 0, r: 1 };
    for (const c of line(5)) expect(leaveCost(c, ctx)!, coordKey(c)).toBeCloseTo(pathCost([grass, c, grass], withGrass) - 1, 9);
  });

  it('leaves a palisade built under the army at the ground price, but never enters one', () => {
    const wall = { q: 0, r: 0 };
    const ctx: PathContext = { ...contextFor(row('forest', 'grass', 'grass')), restrictions: { blocked: (c) => c.q === 0 } };
    expect(leaveCost(wall, ctx)).toBe(1.3);
    const path = findPath(wall, { q: 2, r: 0 }, ctx)!;
    expect(pathCost(path, ctx)).toBeCloseTo((1.3 + 1) / 2 + 1, 9);
    expect(findPath({ q: 2, r: 0 }, wall, ctx)).toBeNull();
  });

  it('leaves a wide river whose bridge is gone at 12, a bridged one at the bridge price, and still cannot enter it', () => {
    const river = { q: 0, r: 0 };
    const base = contextFor(row('grass', 'grass', 'grass'), new Set(['0,0']), new Set(['0,0']));
    expect(BURNT_BRIDGE_LEAVE_COST).toBe(11);
    expect(leaveCost(river, base)).toBe(12);
    expect(pathCost([river, { q: 1, r: 0 }], base)).toBeCloseTo((12 + 1) / 2, 9);
    expect(findPath({ q: 2, r: 0 }, river, base)).toBeNull();
    const bridged: PathContext = { ...base, restrictions: { bridgeCost: () => 6 } };
    expect(leaveCost(river, bridged)).toBe(6);
  });

  it('cannot leave a plain mountain, sea or a lake: nothing is reachable from there', () => {
    for (const t of ['mountain', 'sea', 'lake'] as Terrain[]) {
      const ctx = contextFor(row(t, 'grass', 'grass'));
      expect(leaveCost({ q: 0, r: 0 }, ctx), t).toBeNull();
      expect([...reachableFrom({ q: 0, r: 0 }, ctx)], t).toEqual(['0,0']);
      expect([...hoursFrom({ q: 0, r: 0 }, ctx, 100).keys()], t).toEqual(['0,0']);
    }
  });
});

describe('findSeaPath (a fleet)', () => {
  const sea = (c: AxialCoord): Terrain => (c.q === 3 && c.r >= -2 && c.r <= 2 ? 'grass' : 'sea');

  it('sails over open sea, one hex at a time', () => {
    const path = findSeaPath({ q: 0, r: 0 }, { q: 2, r: 0 }, () => 'sea');

    expect(path).toEqual([
      { q: 0, r: 0 },
      { q: 1, r: 0 },
      { q: 2, r: 0 },
    ]);
  });

  it('goes around a strip of land instead of over it', () => {
    const path = findSeaPath({ q: 0, r: 0 }, { q: 5, r: 0 }, sea)!;

    expect(path).not.toBeNull();
    expect(path.some((c) => sea(c) !== 'sea')).toBe(false);
    expect(path.length - 1).toBeGreaterThan(5);
  });

  it('may end on a land hex: the shore a fleet is sent at', () => {
    const path = findSeaPath({ q: 0, r: 0 }, { q: 3, r: 0 }, sea)!;

    expect(path[path.length - 1]).toEqual({ q: 3, r: 0 });
  });

  it('prices a sand beach at the end of the route at twice a sea hex, other land at 1', () => {
    const beach = (terrain: Terrain) => (c: AxialCoord): Terrain => (c.q === 3 && c.r === 0 ? terrain : 'sea');
    const toSand = findSeaPath({ q: 0, r: 0 }, { q: 3, r: 0 }, beach('sand'))!;
    const toGrass = findSeaPath({ q: 0, r: 0 }, { q: 3, r: 0 }, beach('grass'))!;

    // two full sea steps, then the beaching hop: half a sea hex plus half the beach
    expect(seaPathCost(toGrass, beach('grass'))).toBe(1 + 1 + (1 + 1) / 2);
    expect(seaPathCost(toSand, beach('sand'))).toBe(1 + 1 + (1 + FLEET_SAND_COST) / 2);
    expect(FLEET_SAND_COST).toBe(2);
  });

  it('prices pushing off a sand harbour at the start the same way', () => {
    const harbour = (c: AxialCoord): Terrain => (c.q === 0 && c.r === 0 ? 'sand' : 'sea');
    const path = findSeaPath({ q: 0, r: 0 }, { q: 2, r: 0 }, harbour)!;

    expect(seaPathCost(path, harbour)).toBe((FLEET_SAND_COST + 1) / 2 + 1);
  });

  it('prices a river hex as plain land at either end, even over sand: the river replaces the ground', () => {
    const river = (c: AxialCoord) => c.q === 3 && c.r === 0;
    const beach = (c: AxialCoord): Terrain => (c.q === 3 && c.r === 0 ? 'sand' : 'sea');
    const toRiver = findSeaPath({ q: 0, r: 0 }, { q: 3, r: 0 }, beach, river)!;

    expect(seaPathCost(toRiver, beach, river)).toBe(1 + 1 + (1 + 1) / 2);
    // Without the river the same hex is the sand beach it is stored as.
    expect(seaPathCost(toRiver, beach)).toBe(1 + 1 + (1 + FLEET_SAND_COST) / 2);
    const harbour = (c: AxialCoord): Terrain => (c.q === 0 && c.r === 0 ? 'sand' : 'sea');
    expect(seaPathCost(findSeaPath({ q: 0, r: 0 }, { q: 2, r: 0 }, harbour, (c) => c.q === 0)!, harbour, (c) => c.q === 0)).toBe(1 + 1);
  });

  it('finds nothing when the target is walled off by land', () => {
    const walled = (c: AxialCoord): Terrain => (Math.max(Math.abs(c.q - 8), Math.abs(c.r), Math.abs(-(c.q - 8) - c.r)) <= 1 && !(c.q === 8 && c.r === 0) ? 'grass' : 'sea');

    expect(findSeaPath({ q: 0, r: 0 }, { q: 8, r: 0 }, walled)).toBeNull();
  });
});

/** Direction changes along a route: 0 for one straight run, 1 for two legs with a corner. */
function turns(path: AxialCoord[]): number {
  let n = 0;
  for (let i = 2; i < path.length; i++) {
    const a = { q: path[i - 1]!.q - path[i - 2]!.q, r: path[i - 1]!.r - path[i - 2]!.r };
    const b = { q: path[i]!.q - path[i - 1]!.q, r: path[i]!.r - path[i - 1]!.r };
    if (a.q !== b.q || a.r !== b.r) n++;
  }
  return n;
}

function expectHexByHex(path: AxialCoord[]): void {
  for (let i = 1; i < path.length; i++) expect(neighbors(path[i - 1]!).some((n) => n.q === path[i]!.q && n.r === path[i]!.r)).toBe(true);
}

describe('route smoothing', () => {
  it('sails open sea between off-axis points on one straight hex line, not two legs with a corner', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 30, r: -11 };
    const path = findSeaPath(from, to, () => 'sea')!;
    expect(path).toEqual(hexLine(from, to));
    expect(path).toHaveLength(hexDistance(from, to) + 1);
    expect(turns(path)).not.toBe(1); // not the unsmoothed two-leg shape (axis leg + diagonal leg, one corner)
    expectHexByHex(path);
  });

  it('walks open grass between off-axis points on the straight hex line', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 30, r: -11 };
    const ctx: PathContext = { ...contextFor(new Map()), terrainAt: () => 'grass' };
    expect(findPath(from, to, ctx)).toEqual(hexLine(from, to));
  });

  it('keeps the detour when the straight line is passable but dearer', () => {
    // Forest band across the straight line (0,0)..(8,0) with a grass strip one row above: the line costs more than the detour.
    const t = new Map<string, Terrain>();
    for (let q = 0; q <= 8; q++) {
      t.set(coordKey({ q, r: 0 }), 'forest');
      t.set(coordKey({ q, r: -1 }), 'grass');
    }
    t.set(coordKey({ q: 0, r: 0 }), 'grass');
    t.set(coordKey({ q: 8, r: 0 }), 'grass');
    const ctx = contextFor(t);
    const from = { q: 0, r: 0 };
    const to = { q: 8, r: 0 };
    const path = findPath(from, to, ctx)!;
    const line = hexLine(from, to);
    expect(pathCost(line, ctx)).toBeGreaterThan(pathCost(path, ctx));
    expect(path).not.toEqual(line);
    expect(path.some((c) => c.r === -1)).toBe(true);
    expectHexByHex(path);
  });

  it('never prices a route above the cheapest cost on mixed terrain, and keeps it hex by hex', () => {
    const kinds: Terrain[] = ['grass', 'grass', 'forest', 'sand', 'bog'];
    const t = new Map<string, Terrain>();
    for (let q = 0; q <= 14; q++) for (let r = -14; r <= 0; r++) t.set(coordKey({ q, r }), kinds[(q * 7 + r * 5 + 140) % kinds.length]!);
    const ctx = contextFor(t);
    const from = { q: 0, r: 0 };
    const to = { q: 14, r: -9 };
    const path = findPath(from, to, ctx)!;
    expectHexByHex(path);
    // hoursFrom is a plain Dijkstra over the same step pricing: the smoothed route must still reach its optimum.
    expect(pathCost(path, ctx)).toBeCloseTo(hoursFrom(from, ctx, Number.POSITIVE_INFINITY).get(coordKey(to))!, 9);
  });

  it('keeps a fleet route hex by hex with the shore goal as its only land hex', () => {
    const t = new Map<string, Terrain>([[coordKey({ q: 20, r: -7 }), 'sand']]);
    const terrainAt = (c: AxialCoord): Terrain => t.get(coordKey(c)) ?? 'sea';
    const path = findSeaPath({ q: 0, r: 0 }, { q: 20, r: -7 }, terrainAt)!;
    expectHexByHex(path);
    expect(seaPathCost(path, terrainAt)).toBe(19 + (1 + FLEET_SAND_COST) / 2);
  });
});
