// Rivers on mountain generation version 2 (the peak plan): mountains are closed to water, a river starts on a plan spring
// slot and leaves by its edge, and crosses a mountain range only through a gorge, straight from one gorge edge to the other.
// The twin of the backend's `RiverPeakTests`.
import { describe, expect, it } from 'vitest';
import mountainGoldenJson from '../../../../shared/mountain-gen-v2-golden.json';
import { coordKey, hexDistance, type AxialCoord } from '../hex/coords';
import { generateRiversWithBogs, emptyRiverStats } from './riverGenerator';
import { peakKey, type PeakPlan, type PeakSpring } from './peakRule';
import {
  COMPACT_GENERATION,
  MOUNTAIN_GEN_V1,
  MOUNTAIN_GEN_V2,
  islandDepthAt,
  islandShapeAt,
  peakIslandInput,
  peakPlanFor,
  terrainAt,
  type WorldSeed,
} from './worldGenerator';
import { TILE_ORIENTATIONS, type RiverTile, type Terrain } from './types';

const DIR = (t: RiverTile['outDirection']): number => (t === null ? -1 : TILE_ORIENTATIONS.indexOf(t));

interface GoldenIsland {
  seed: number;
  preset: 'compact' | 'default';
  radius: number;
  cellCol: number;
  cellRow: number;
  land: number;
}

/** The compact version-2 islands of the peak-rule golden with enough land to carry a river. */
const compactIslands = (mountainGoldenJson as unknown as GoldenIsland[]).filter((g) => g.preset === 'compact' && g.land >= 150).slice(0, 10);

function riversOf(g: GoldenIsland) {
  const world: WorldSeed = { seed: g.seed, generation: { ...COMPACT_GENERATION, worldRadius: g.radius, mountainGenVersion: MOUNTAIN_GEN_V2 } };
  const is = islandShapeAt(g.cellCol, g.cellRow, world)!;
  const tiles = peakIslandInput(is, world).land.map(([q, r]) => ({ q, r }));
  const plan = peakPlanFor(is, world)!;
  const stats = emptyRiverStats();
  const result = generateRiversWithBogs(
    tiles,
    (c) => terrainAt(c.q, c.r, world),
    (c) => islandDepthAt(c.q, c.r, world),
    (c) => terrainAt(c.q, c.r, world) !== 'sea',
    g.seed,
    0,
    false,
    true,
    stats,
    plan,
    world.generation,
  );
  return { plan, result, stats };
}

describe('rivers on mountain generation version 2', () => {
  it('only spring and gorge tiles stand on mountains, a spring leaves by its slot edge, a gorge is crossed edge to edge', () => {
    let springs = 0;
    for (const g of compactIslands) {
      const { plan, result } = riversOf(g);
      const gorges = new Map(plan.gorges.map((x) => [coordKey({ q: x.q, r: x.r }), x]));
      for (const t of result.rivers) {
        if (!plan.mountains.has(peakKey(t.q, t.r))) continue;
        const where = `${g.seed}/${g.cellCol},${g.cellRow} ${t.q},${t.r}`;
        if (t.shape === 'spring') {
          springs++;
          const slot = result.springLooks.get(coordKey(t));
          expect(slot, where).toBeDefined();
          expect(DIR(t.outDirection), where).toBe(slot!.edge);
          continue;
        }
        const gorge = gorges.get(coordKey(t));
        expect(gorge, `${where}: a river tile on a mountain that is neither a spring nor a gorge`).toBeDefined();
        expect(t.inDirections).toHaveLength(1);
        const [a, b] = [TILE_ORIENTATIONS.indexOf(t.inDirections[0]!), DIR(t.outDirection)];
        expect([a, b].sort()).toEqual([gorge!.edgeA, gorge!.edgeB].sort());
      }
    }
    expect(springs).toBeGreaterThan(3);
  }, 60_000);

  it('every recorded spring look is a plan slot on a river spring tile', () => {
    let looks = 0;
    for (const g of compactIslands) {
      const { plan, result } = riversOf(g);
      const byKey = new Map(result.rivers.map((t) => [coordKey(t), t]));
      for (const [key, slot] of result.springLooks) {
        looks++;
        expect(plan.springs).toContain(slot);
        expect(coordKey({ q: slot.cellQ, r: slot.cellR })).toBe(key);
        expect(byKey.get(key)?.shape).toBe('spring');
      }
      const slots = new Set(plan.springs.map((s) => coordKey({ q: s.cellQ, r: s.cellR })));
      for (const t of result.rivers) if (t.shape === 'spring' && slots.has(coordKey(t))) expect(result.springLooks.has(coordKey(t))).toBe(true);
    }
    expect(looks).toBeGreaterThan(3);
  }, 60_000);

  it('a version 1 plan-less call records no spring looks', () => {
    const g = compactIslands[0]!;
    const world: WorldSeed = { seed: g.seed, generation: { ...COMPACT_GENERATION, worldRadius: g.radius, mountainGenVersion: MOUNTAIN_GEN_V1 } };
    const is = islandShapeAt(g.cellCol, g.cellRow, world)!;
    const tiles = peakIslandInput(is, { ...world, generation: { ...world.generation, mountainGenVersion: MOUNTAIN_GEN_V2 } }).land.map(([q, r]) => ({ q, r }));
    const result = generateRiversWithBogs(
      tiles,
      (c) => terrainAt(c.q, c.r, world),
      (c) => islandDepthAt(c.q, c.r, world),
      (c) => terrainAt(c.q, c.r, world) !== 'sea',
      g.seed,
      0,
    );
    expect(result.springLooks.size).toBe(0);
  });
});

// A hand-built island: a grass disc cut in two by a closed mountain wall (the column q = 0), one gorge in the wall and one
// spring slot in it. The west side has no coast (the land goes on there), so the one outlet lies east and the river from the
// spring (which lets its water out westwards) can only reach it through the gorge.
describe('a mountain wall with a gorge', () => {
  const RADIUS = 14;
  const ORIGIN: AxialCoord = { q: 0, r: 0 };
  const GORGE: AxialCoord = { q: 0, r: 3 };
  const SPRING: AxialCoord = { q: 0, r: -6 };

  function wall(seed: number, springEdge: number) {
    const tiles: AxialCoord[] = [];
    for (let q = -RADIUS; q <= RADIUS; q++) {
      for (let r = Math.max(-RADIUS, -q - RADIUS); r <= Math.min(RADIUS, -q + RADIUS); r++) tiles.push({ q, r });
    }
    const slot: PeakSpring = { look: 'seep', anchorQ: SPRING.q, anchorR: SPRING.r, rotation: 0, cellQ: SPRING.q, cellR: SPRING.r, edge: springEdge, tier: 'reads', base: 'seep' };
    const wallKeys = tiles.filter((t) => t.q === 0).map((t) => peakKey(t.q, t.r));
    const plan: PeakPlan = {
      cellCol: 0,
      cellRow: 0,
      pieces: [],
      mountains: new Set(wallKeys),
      roles: new Map(wallKeys.map((k) => [k, 'crest'])),
      corrieShoulders: new Set(),
      springs: [slot],
      gorges: [{ q: GORGE.q, r: GORGE.r, edgeA: 3, edgeB: 0, base: 'gorge', baseRot: 0 }],
    };
    const result = generateRiversWithBogs(
      tiles,
      (c): Terrain => (c.q === 0 ? 'mountain' : 'grass'),
      (c) => (RADIUS - hexDistance(ORIGIN, c)) / RADIUS,
      (c) => c.q <= 0 || hexDistance(ORIGIN, c) <= RADIUS,
      seed,
      0,
      false,
      true,
      undefined,
      plan,
    );
    return { result, slot };
  }

  it.each([1, 2, 3])('seed %i: the river from a west-facing spring crosses the wall by its gorge only', (seed) => {
    const { result, slot } = wall(seed, 3);
    const onWall = result.rivers.filter((t) => t.q === 0);
    expect(onWall.map((t) => coordKey(t)).sort()).toEqual([coordKey(SPRING), coordKey(GORGE)].sort());
    const spring = onWall.find((t) => coordKey(t) === coordKey(SPRING))!;
    expect(spring.shape).toBe('spring');
    expect(DIR(spring.outDirection)).toBe(3);
    const gorge = onWall.find((t) => coordKey(t) === coordKey(GORGE))!;
    expect(gorge.shape).toBe('straight');
    expect(gorge.inDirections.map((d) => TILE_ORIENTATIONS.indexOf(d))).toEqual([3]);
    expect(DIR(gorge.outDirection)).toBe(0);
    expect([...result.springLooks.values()]).toEqual([slot]);
  });

  it('a spring lets its water out by its slot edge only', () => {
    const { result } = wall(1, 0);
    const spring = result.rivers.find((t) => t.shape === 'spring')!;
    expect(coordKey(spring)).toBe(coordKey(SPRING));
    expect(DIR(spring.outDirection)).toBe(0);
    expect(result.rivers.filter((t) => t.q === 0).map((t) => coordKey(t))).toEqual([coordKey(SPRING)]);
    expect(result.rivers.every((t) => t.q >= 0)).toBe(true);
  });
});
