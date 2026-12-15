import { afterEach, describe, expect, it, vi } from 'vitest';
import { coordKey, hexDistance, neighbors, type AxialCoord } from '../hex/coords';
import { BURNT_BRIDGE_LEAVE_COST, findPath, findPathSteps, findSeaPath, findSeaPathSteps, hoursFrom, pathCost, REVERSE_PROBE_NODES, STEP_MS, CLOCK_CHECK_EVERY, type PathContext } from './hexPath';
import type { Terrain } from './types';

// The fail-fast reverse probe and the sliced search must never change an answer: compared against an independent breadth-first search
// (sea: every step costs 1) and against the Dijkstra fill `hoursFrom` (land) on seeded random maps.

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random map of radius `radius` around the origin; everything outside is sea. `landShare` of the hexes are land. */
function randomMap(seed: number, radius: number, landShare: number): (c: AxialCoord) => Terrain {
  const rand = rng(seed);
  const land = new Set<string>();
  for (let q = -radius; q <= radius; q++) {
    for (let r = -radius; r <= radius; r++) if (rand() < landShare) land.add(`${q},${r}`);
  }
  return (c) => (land.has(`${c.q},${c.r}`) ? 'grass' : 'sea');
}

/** Shortest hop count from `from` to `to` for a fleet (endpoints exempt, every hex in between sea), or null. Plain BFS over the same box. */
function bfsSea(from: AxialCoord, to: AxialCoord, terrainAt: (c: AxialCoord) => Terrain): number | null {
  if (from.q === to.q && from.r === to.r) return 0;
  const pad = Math.max(10, hexDistance(from, to));
  const inBox = (c: AxialCoord) =>
    c.q >= Math.min(from.q, to.q) - pad && c.q <= Math.max(from.q, to.q) + pad && c.r >= Math.min(from.r, to.r) - pad && c.r <= Math.max(from.r, to.r) + pad;
  const dist = new Map<string, number>([[coordKey(from), 0]]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i]!;
    for (const n of neighbors(cur)) {
      if (!inBox(n) || dist.has(coordKey(n))) continue;
      const isTo = n.q === to.q && n.r === to.r;
      if (!isTo && terrainAt(n) !== 'sea') continue;
      dist.set(coordKey(n), dist.get(coordKey(cur))! + 1);
      if (isTo) return dist.get(coordKey(n))!;
      queue.push(n);
    }
  }
  return null;
}

function landContext(terrainAt: (c: AxialCoord) => Terrain): PathContext {
  return {
    terrainAt,
    isRiver: () => false,
    isWideRiver: () => false,
    rules: { land: { grass: 1 }, riverCrossingCost: 8 },
    hexesPerHour: 1,
  };
}

function drainSteps<T>(gen: Generator<void, T, void>): { value: T; yields: number } {
  let yields = 0;
  for (let r = gen.next(); ; r = gen.next()) {
    if (r.done) return { value: r.value, yields };
    yields++;
  }
}

describe('findSeaPath with the reverse probe', () => {
  it('answers like a plain breadth-first search on many random maps (reachable, walled-in goal, walled-in start)', () => {
    let nulls = 0;
    let found = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const radius = 6 + (seed % 7);
      const terrainAt = randomMap(seed, radius, 0.1 + (seed % 5) * 0.1);
      const rand = rng(seed * 31);
      for (let i = 0; i < 6; i++) {
        const pick = (): AxialCoord => ({ q: Math.floor(rand() * (2 * radius + 1)) - radius, r: Math.floor(rand() * (2 * radius + 1)) - radius });
        const from = pick();
        const to = pick();
        const expected = bfsSea(from, to, terrainAt);
        const path = findSeaPath(from, to, terrainAt);
        if (expected === null) {
          expect(path).toBeNull();
          nulls++;
        } else {
          expect(path).not.toBeNull();
          expect(path!.length - 1).toBe(expected);
          expect(path![0]).toEqual(from);
          expect(path![path!.length - 1]).toEqual(to);
          found++;
        }
      }
    }
    expect(nulls).toBeGreaterThan(10);
    expect(found).toBeGreaterThan(20);
  });

  it('finds a long open-sea route (past the probe cap) with the same length as plain BFS', () => {
    const open = () => 'sea' as Terrain;
    const from = { q: 0, r: 0 };
    const to = { q: 90, r: -20 };
    expect(REVERSE_PROBE_NODES).toBeLessThan(90 * 90);
    expect(findSeaPath(from, to, open)!.length - 1).toBe(bfsSea(from, to, open));
  });

  it('gives up on a goal ringed by land after a handful of terrain lookups, not a full search', () => {
    // The goal sits inland: its neighbours are all land, so nothing can enter it. The plain search would flood the whole box.
    const to = { q: 200, r: 0 };
    const ring = new Set(neighbors(to).map(coordKey));
    let lookups = 0;
    const terrainAt = (c: AxialCoord): Terrain => {
      lookups++;
      return ring.has(coordKey(c)) ? 'grass' : 'sea';
    };
    expect(findSeaPath({ q: 0, r: 0 }, to, terrainAt)).toBeNull();
    expect(lookups).toBeLessThan(30);
  });

  it('gives up on a start ringed by land too, and still finds a goal reachable through a gap', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 12, r: 0 };
    const walled = new Set(neighbors(from).map(coordKey));
    expect(findSeaPath(from, to, (c) => (walled.has(coordKey(c)) ? 'grass' : 'sea'))).toBeNull();
    const gap = new Set([...walled].filter((k) => k !== coordKey({ q: 1, r: 0 })));
    expect(findSeaPath(from, to, (c) => (gap.has(coordKey(c)) ? 'grass' : 'sea'))).not.toBeNull();
  });
});

describe('findPath with the reverse probe', () => {
  it('has the cost of the cheapest route (the Dijkstra fill) on random land maps, and null exactly when the fill cannot reach', () => {
    let nulls = 0;
    let found = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const radius = 7;
      const terrainAt = randomMap(seed + 500, radius, 0.55 + (seed % 4) * 0.1);
      const ctx = landContext(terrainAt);
      const rand = rng(seed * 17);
      for (let i = 0; i < 5; i++) {
        const pick = (): AxialCoord => ({ q: Math.floor(rand() * (2 * radius + 1)) - radius, r: Math.floor(rand() * (2 * radius + 1)) - radius });
        const from = pick();
        const to = pick();
        if (terrainAt(from) !== 'grass' || terrainAt(to) !== 'grass') continue;
        // The search stays inside the endpoints' box (padded by at least 10); only compare where the whole map (radius 7) is inside it.
        const pad = Math.max(10, hexDistance(from, to));
        if (Math.min(from.q, to.q) - pad > -radius || Math.max(from.q, to.q) + pad < radius) continue;
        if (Math.min(from.r, to.r) - pad > -radius || Math.max(from.r, to.r) + pad < radius) continue;
        const reach = hoursFrom(from, ctx, 10_000);
        const path = findPath(from, to, ctx);
        // The map fits the box, so the search and the unboxed fill agree: a null (probe or search) means the fill cannot reach `to`.
        if (path) {
          expect(reach.get(coordKey(to))).toBeCloseTo(path.length - 1, 9);
          found++;
        } else {
          expect(reach.has(coordKey(to))).toBe(false);
          nulls++;
        }
      }
    }
    expect(found).toBeGreaterThan(20);
    expect(nulls).toBeGreaterThan(5);
  });
});

describe('findPath with the reverse probe on direction-dependent edges', () => {
  // A palisade hex can be left but not entered; a wide river without a bridge likewise (leaving costs 1 + BURNT_BRIDGE_LEAVE_COST).
  // Reference: Dijkstra written out here over the same prices, not through hexPath's own search.
  type Kind = 'grass' | 'palisade' | 'wide' | 'sea';
  function scenario(kindAt: (c: AxialCoord) => Kind): PathContext {
    return {
      terrainAt: (c) => (kindAt(c) === 'sea' ? 'sea' : 'grass'),
      isRiver: (c) => kindAt(c) === 'wide',
      isWideRiver: (c) => kindAt(c) === 'wide',
      rules: { land: { grass: 1 }, riverCrossingCost: 8 },
      hexesPerHour: 1,
      restrictions: { blocked: (c) => kindAt(c) === 'palisade', friendlyGate: () => false },
    };
  }
  function enter(kind: Kind): number | null {
    return kind === 'grass' ? 1 : null;
  }
  function leave(kind: Kind): number | null {
    return kind === 'grass' ? 1 : kind === 'palisade' ? 1 : kind === 'wide' ? 1 + BURNT_BRIDGE_LEAVE_COST : null;
  }
  function dijkstra(from: AxialCoord, to: AxialCoord, kindAt: (c: AxialCoord) => Kind, radius: number): number | null {
    const dist = new Map<string, number>([[coordKey(from), 0]]);
    const done = new Set<string>();
    for (;;) {
      let best: string | null = null;
      for (const [k, d] of dist) if (!done.has(k) && (best === null || d < dist.get(best)!)) best = k;
      if (best === null) return null;
      done.add(best);
      const [q, r] = best.split(',').map(Number) as [number, number];
      const cur = { q, r };
      if (q === to.q && r === to.r) return dist.get(best)!;
      const l = leave(kindAt(cur));
      if (l === null) continue;
      for (const n of neighbors(cur)) {
        if (Math.abs(n.q) > radius || Math.abs(n.r) > radius) continue;
        const e = enter(kindAt(n));
        if (e === null) continue;
        const nd = dist.get(best)! + (l + e) / 2;
        if (nd < (dist.get(coordKey(n)) ?? Infinity)) dist.set(coordKey(n), nd);
      }
    }
  }

  it('a start on a palisade hex can leave it, a goal on one cannot be entered', () => {
    const kindAt = (c: AxialCoord): Kind => (Math.abs(c.q) > 5 || Math.abs(c.r) > 5 ? 'sea' : c.q === 0 && c.r === 0 ? 'palisade' : c.q === 3 && c.r === 0 ? 'palisade' : 'grass');
    const ctx = scenario(kindAt);
    expect(findPath({ q: 0, r: 0 }, { q: 2, r: 0 }, ctx)).not.toBeNull();
    expect(findPath({ q: 2, r: 0 }, { q: 3, r: 0 }, ctx)).toBeNull();
  });

  it('a start on a wide river with a burnt bridge can leave it, a goal on one cannot be entered', () => {
    const kindAt = (c: AxialCoord): Kind => (Math.abs(c.q) > 5 || Math.abs(c.r) > 5 ? 'sea' : c.q === 0 && c.r === 0 ? 'wide' : c.q === 3 && c.r === 0 ? 'wide' : 'grass');
    const ctx = scenario(kindAt);
    const path = findPath({ q: 0, r: 0 }, { q: 2, r: 0 }, ctx);
    expect(path).not.toBeNull();
    expect(pathCost(path!, ctx)).toBeCloseTo(dijkstra({ q: 0, r: 0 }, { q: 2, r: 0 }, kindAt, 5)!, 9);
    expect(findPath({ q: 2, r: 0 }, { q: 3, r: 0 }, ctx)).toBeNull();
  });

  it('matches an independent Dijkstra (null or cost) on random maps with palisades and burnt wide rivers, starts often standing on one', () => {
    let nulls = 0;
    let found = 0;
    const radius = 7;
    for (let seed = 1; seed <= 80; seed++) {
      const rand = rng(seed * 31);
      const kinds = new Map<string, Kind>();
      for (let q = -radius; q <= radius; q++) {
        for (let r = -radius; r <= radius; r++) {
          const x = rand();
          kinds.set(`${q},${r}`, x < 0.12 ? 'sea' : x < 0.3 ? 'palisade' : x < 0.42 ? 'wide' : 'grass');
        }
      }
      const kindAt = (c: AxialCoord): Kind => kinds.get(coordKey(c)) ?? 'sea';
      const ctx = scenario(kindAt);
      const pick = (): AxialCoord => ({ q: Math.floor(rand() * (2 * radius + 1)) - radius, r: Math.floor(rand() * (2 * radius + 1)) - radius });
      for (let i = 0; i < 6; i++) {
        const from = pick();
        const to = pick();
        if (kindAt(from) === 'sea' || kindAt(to) === 'sea') continue;
        const pad = Math.max(10, hexDistance(from, to));
        if (Math.min(from.q, to.q) - pad > -radius || Math.max(from.q, to.q) + pad < radius) continue;
        if (Math.min(from.r, to.r) - pad > -radius || Math.max(from.r, to.r) + pad < radius) continue;
        const expected = from.q === to.q && from.r === to.r ? 0 : dijkstra(from, to, kindAt, radius);
        const path = findPath(from, to, ctx);
        if (expected === null) {
          expect(path).toBeNull();
          nulls++;
        } else {
          expect(path).not.toBeNull();
          expect(pathCost(path!, ctx)).toBeCloseTo(expected, 9);
          found++;
        }
      }
    }
    expect(found).toBeGreaterThan(20);
    expect(nulls).toBeGreaterThan(5);
  });
});

describe('sliced search', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Mocked `performance.now` that advances `perCall` ms per read; returns the current mocked time. */
  function advancingClock(perCall: number): () => number {
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += perCall));
    return () => t;
  }

  /** Drains a search and returns the mocked time between each resume (and the start) and the following yield. */
  function drainTimed<T>(gen: Generator<void, T, void>, now: () => number): { value: T; yields: number; gaps: number[] } {
    const gaps: number[] = [];
    let resumedAt = now();
    for (let r = gen.next(); ; r = gen.next()) {
      if (r.done) return { value: r.value, yields: gaps.length, gaps };
      gaps.push(now() - resumedAt);
      resumedAt = now();
    }
  }

  // A wall across the way with a gap far off makes the search fan out over thousands of hexes.
  const wall = (c: AxialCoord): Terrain => (c.q === 20 && c.r > -40 ? 'grass' : 'sea');

  it('yields after every STEP_MS of work on a long search and returns the same path as the synchronous call', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 40, r: 0 };
    const expected = findSeaPath(from, to, wall);
    const now = advancingClock(0.5);
    const { value, yields, gaps } = drainTimed(findSeaPathSteps(from, to, wall), now);
    expect(value).not.toBeNull();
    expect(value).toEqual(expected);
    expect(yields).toBeGreaterThan(5);
    // At least a step's budget, and not much more: the clock is read every CLOCK_CHECK_EVERY iterations, here 0.5 ms per read.
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(STEP_MS);
      expect(gap).toBeLessThanOrEqual(STEP_MS + 2);
    }
  });

  it('never yields with a frozen clock and still returns the same path', () => {
    const from = { q: 0, r: 0 };
    const to = { q: 40, r: 0 };
    const expected = findSeaPath(from, to, wall);
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    expect(drainSteps(findSeaPathSteps(from, to, wall))).toEqual({ value: expected, yields: 0 });
  });

  it('yields inside the reverse probe, before answering null for an unreachable goal', () => {
    // The goal sits in a walled-in sea pocket of ~90 hexes: the probe floods the pocket and runs dry, so only its own clock check can yield.
    const to = { q: 30, r: 0 };
    const terrainAt = (c: AxialCoord): Terrain => {
      const d = hexDistance(c, to);
      return d <= 5 ? 'sea' : d === 6 ? 'grass' : 'sea';
    };
    const from = { q: 0, r: 0 };
    expect(findSeaPath(from, to, terrainAt)).toBeNull();
    // Every clock read is a whole step late, so the first check inside the probe is already due.
    advancingClock(STEP_MS * 100);
    const { value, yields } = drainSteps(findSeaPathSteps(from, to, terrainAt));
    expect(value).toBeNull();
    expect(yields).toBeGreaterThanOrEqual(1);
  });

  it('yields inside smoothing of a long open-sea route and returns the same path', () => {
    const from = { q: -150, r: 0 };
    const to = { q: 150, r: 0 };
    const open = (): Terrain => 'sea';
    const expected = findSeaPath(from, to, open);
    // Every clock read is a step late, so every clock check yields. The probe visits at most REVERSE_PROBE_NODES hexes and A* on open
    // sea expands about one hex per hex of the route, so those two together check the clock fewer than (REVERSE_PROBE_NODES + 2 * 300) /
    // CLOCK_CHECK_EVERY times; smoothing checks it per hex of every line it tries (~n²/2), so the yields beyond that come from smoothing.
    const now = advancingClock(STEP_MS * 100);
    const timed = drainTimed(findSeaPathSteps(from, to, open), now);
    expect(timed.value).toEqual(expected);
    expect(timed.yields).toBeGreaterThan(2 * Math.ceil((REVERSE_PROBE_NODES + 2 * 300) / CLOCK_CHECK_EVERY));
  });

  it('matches findPath for land searches', () => {
    const terrainAt = randomMap(7, 25, 0.9);
    const ctx = landContext(terrainAt);
    for (const to of [{ q: 20, r: -5 }, { q: -18, r: 10 }, { q: 3, r: 3 }]) {
      const from = { q: -10, r: -10 };
      expect(drainSteps(findPathSteps(from, to, ctx)).value).toEqual(findPath(from, to, ctx));
    }
  });

  it('answers a trivial search without yielding', () => {
    const c = { q: 2, r: 2 };
    advancingClock(STEP_MS * 100);
    expect(drainSteps(findSeaPathSteps(c, c, () => 'sea'))).toEqual({ value: [c], yields: 0 });
  });
});
