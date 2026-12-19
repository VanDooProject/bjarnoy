// Properties of V3 river and bog generation (`generateV3Water`), checked on the islands of the golden fixture: the bog rules, where
// rivers start, end and may cross, the flow and the confluences. The backend twin is `V3WaterTests`.
import { describe, expect, it } from 'vitest';
import { coordKey } from '../hex/coords';
import { checkBogRules } from './bogRules';
import { confluenceKindWithWidths, TILE_ORIENTATIONS, type RiverTile, type TileOrientation } from './types';
import { V3_PARAMS } from './v3Island';
import { generateV3Water } from './v3Water';
import { v3Input, v3Scenarios, type V3Scenario } from './v3WaterFixture';

const idx = (d: TileOrientation) => TILE_ORIENTATIONS.indexOf(d);

function run(s: V3Scenario) {
  const input = v3Input(s);
  const water = generateV3Water(input.tiles, input.terrainOf, input.plan, input.seed);
  return { water, input };
}

const step = (q: number, r: number, d: number) => ({ q: q + [1, 1, 0, -1, -1, 0][d]!, r: r + [0, -1, -1, 0, 1, 1][d]! });

describe.each(v3Scenarios)('V3 water on $name', (scenario: V3Scenario) => {
  it('breaks no bog rule but the outflow rule of lakes without a river through', () => {
    const { water, input } = run(scenario);
    const v = checkBogRules(water.bogs, water.rivers, input.terrainOf);
    // R8 asks every lake on land for exactly one outflow and an inflow; V3 also has still lakes, sinks and spring lakes.
    const lakesWithoutThrough = water.raw.lakes.filter((l) => l.role !== 'river').length;
    expect(v.R8).toBe(lakesWithoutThrough);
    expect({ ...v, R8: 0 }).toEqual({ R1: 0, R2: 0, R3: 0, R4: 0, R5: 0, R6: 0, R7: 0, R8: 0, R9: 0, R10: 0, R11: 0, R12: 0 });
  });

  it('ends every river at a mouth, a lake creek or a join', () => {
    const { water } = run(scenario);
    const rivers = new Map(water.rivers.map((t) => [coordKey(t), t]));
    const bogs = new Map(water.bogs.map((t) => [coordKey(t), t]));
    for (const t of water.rivers) {
      if (t.outDirection === null) {
        expect(t.shape).toBe('mouth');
        continue;
      }
      const out = idx(t.outDirection);
      const next = step(t.q, t.r, out);
      const back = (out + 3) % 6;
      const other = rivers.get(coordKey(next));
      if (other) {
        expect(other.inDirections.map(idx)).toContain(back);
      } else {
        const creek = bogs.get(coordKey(next));
        expect(creek !== undefined && (creek.kind === 'creek' || creek.kind === 'mouth') && creek.inDirections.map(idx).includes(back)).toBe(true);
      }
    }
    for (const b of water.bogs.filter((x) => x.kind === 'mouth')) expect(b.waterEdges).toHaveLength(1);
  });

  it('puts springs on peak spring slots, leaving by the slot edge', () => {
    const { water } = run(scenario);
    const slots = new Map(scenario.springSlots.map(([q, r, , , , , edge]) => [coordKey({ q, r }), edge]));
    const springs = water.rivers.filter((t) => t.shape === 'spring');
    expect(springs.length).toBeGreaterThan(0);
    for (const t of springs) {
      expect(slots.has(coordKey(t))).toBe(true);
      expect(idx(t.outDirection!)).toBe(slots.get(coordKey(t)));
      expect(t.width).toBe('stream');
      expect(water.springLooks.has(coordKey(t))).toBe(true);
    }
    expect(water.springLooks.size).toBe(springs.length);
  });

  it('keeps river tiles off the mountains except springs and gorges', () => {
    const { water, input } = run(scenario);
    const gorges = new Map(scenario.gorges.map(([q, r, a, b]) => [coordKey({ q, r }), [a, b].sort()]));
    for (const t of water.rivers) {
      if (input.terrainOf(t) !== 'mountain' || t.shape === 'spring') continue;
      const edges = gorges.get(coordKey(t));
      expect(edges, `river tile ${coordKey(t)} on a mountain that is no gorge`).toBeDefined();
      expect([idx(t.inDirections[0]!), idx(t.outDirection!)].sort()).toEqual(edges);
    }
  });

  it('never runs a stream on moss or a creek and gives a delta at most four springs', () => {
    const { water } = run(scenario);
    const { rivers: net } = water.raw;
    for (const c of net.creeks) for (const t of c.tiles) expect(net.flow.get(t) ?? 0).toBeGreaterThanOrEqual(2);
    // The cap is lifted only for a source that has no other way out; every delta over it is one such lift.
    const overCap = net.mouths.filter((m) => (net.flow.get(m) ?? 0) > 4).length;
    expect(overCap).toBeLessThanOrEqual(net.capLifts);
  });

  it('never runs a river on moss or into it', () => {
    const { water } = run(scenario);
    const bogs = new Map(water.bogs.map((t) => [coordKey(t), t]));
    for (const t of water.rivers) {
      expect(bogs.has(coordKey(t)), `river tile ${coordKey(t)} sits on a bog tile`).toBe(false);
      if (t.outDirection === null) continue;
      const next = bogs.get(coordKey(step(t.q, t.r, idx(t.outDirection))));
      if (next) expect(['creek', 'mouth', 'creekspring'], `river tile ${coordKey(t)} flows into a ${next.kind} bog tile`).toContain(next.kind);
    }
  });

  it('draws every confluence', () => {
    const { water } = run(scenario);
    const rivers = new Map<string, RiverTile>(water.rivers.map((t) => [coordKey(t), t]));
    for (const t of water.rivers.filter((x) => x.shape === 'confluence')) {
      const isRiver = (d: number) => rivers.get(coordKey(step(t.q, t.r, d)))!.width !== 'stream';
      const [a, b] = t.inDirections.map(idx) as [number, number];
      expect(confluenceKindWithWidths(a, isRiver(a), b, isRiver(b), idx(t.outDirection!))).not.toBeNull();
      expect(t.width === 'riverstream').toBe(isRiver(a) !== isRiver(b));
    }
  });

  /** A stream run of the island: the stream-width tiles from a spring on (the spring is tile 0). */
  function streamRunsOf(water: ReturnType<typeof generateV3Water>) {
    const byKey = new Map<string, RiverTile>(water.rivers.map((t) => [coordKey(t), t]));
    return new Map(
      water.rivers
        .filter((t) => t.shape === 'spring')
        .map((spring) => {
          const tiles: RiverTile[] = [];
          let cur: RiverTile | undefined = spring;
          while (cur && cur.width === 'stream') {
            tiles.push(cur);
            cur = cur.outDirection ? byKey.get(coordKey(step(cur.q, cur.r, idx(cur.outDirection)))) : undefined;
          }
          return [coordKey(spring), tiles] as const;
        }),
    );
  }

  function generateWith(s: V3Scenario, streamWidenShare: number) {
    const input = v3Input(s);
    return { input, water: generateV3Water(input.tiles, input.terrainOf, input.plan, input.seed, { ...V3_PARAMS, streamWidenShare }) };
  }

  it('widens a stream on a qualifying straight tile at streamWidenShare of its run, with no gorge below it and not beside a mountain', () => {
    const { input, water } = generateWith(scenario, V3_PARAMS.streamWidenShare);
    const off = streamRunsOf(generateWith(scenario, 2).water);
    const gorges = new Set(scenario.gorges.map((g) => `${g[0]},${g[1]}`));
    const beside = (t: { q: number; r: number }) =>
      input.terrainOf(t) === 'mountain' || [0, 1, 2, 3, 4, 5].some((d) => input.terrainOf(step(t.q, t.r, d)) === 'mountain');
    const runs = streamRunsOf(water);
    expect(runs.size).toBeGreaterThan(0);
    for (const [spring, tiles] of runs) {
      const full = off.get(spring)!;
      const target = Math.ceil(V3_PARAMS.streamWidenShare * full.length);
      const lastGorge = full.reduce((last, t, k) => (gorges.has(coordKey(t)) ? k : last), -1);
      for (let k = Math.max(target, lastGorge + 1); k < tiles.length; k++) {
        const t = tiles[k]!;
        expect(t.shape === 'straight' && !beside(t), `stream tile #${k} (${t.q},${t.r}) should have widened`).toBe(false);
      }
    }
  });

  it('never makes more streams with the length rule than without it', () => {
    const streams = (share: number) => generateWith(scenario, share).water.rivers.filter((t) => t.width === 'stream').length;
    expect(streams(V3_PARAMS.streamWidenShare)).toBeLessThanOrEqual(streams(2));
  });

  it('is deterministic', () => {
    const first = run(scenario).water;
    const second = run(scenario).water;
    expect(second.rivers).toEqual(first.rivers);
    expect(second.bogs).toEqual(first.bogs);
  });
});

describe('V3 stream widening by length', () => {
  it('turns stream tiles into river width on the fixture islands', () => {
    const streams = (share: number) =>
      v3Scenarios.reduce((sum, s) => {
        const input = v3Input(s);
        const water = generateV3Water(input.tiles, input.terrainOf, input.plan, input.seed, { ...V3_PARAMS, streamWidenShare: share });
        return sum + water.rivers.filter((t) => t.width === 'stream').length;
      }, 0);
    expect(streams(V3_PARAMS.streamWidenShare)).toBeLessThan(streams(2));
  });
});
