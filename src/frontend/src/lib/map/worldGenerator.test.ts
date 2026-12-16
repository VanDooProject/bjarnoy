// Regression coverage for demo mode showing no island names at all on the
// world map: `stores/world.ts`'s island-name init (`WorldModel.setIslands`)
// only ever ran on the live-world path (fed by `GET /worlds/{id}/islands`),
// so `HexMapRenderer`'s island-label loop had nothing to draw in demo. This
// exercises `enumerateIslands`, demo mode's own island list, directly.
import { describe, expect, it } from 'vitest';
import { hexDistance } from '../hex/coords';
import {
  DEFAULT_GENERATION,
  enumerateIslands,
  enumerateIslandShapes,
  generateTile,
  islandsTooClose,
  GENERATION_V1,
  GENERATION_V2,
  GENERATION_V3,
  GENERATION_VERSION_LATEST,
  GENERATION_VERSION_NEW_WORLD_DEFAULT,
  MOUNTAIN_SHAPE_WEIGHTS,
  peakPlanAt,
  soilAt,
  terrainAt,
  variantAt,
  wastedVariantAt,
  type WorldSeed,
} from './worldGenerator';
import { WorldModel } from './WorldModel';

const SEED: WorldSeed = { seed: 20260824, generation: DEFAULT_GENERATION };

describe('soilAt', () => {
  it('is seed-stable for the same island centre', () => {
    for (const centre of [
      { q: 0, r: 0 },
      { q: 15, r: -8 },
      { q: -20, r: 4 },
    ]) {
      const a = soilAt(centre.q, centre.r, SEED);
      const b = soilAt(centre.q, centre.r, SEED);
      expect(a).toBe(b);
    }
  });

  it('produces both crops over a sample of island centres, not always the same one', () => {
    const crops = new Set<string>();
    for (let q = 0; q < 60; q++) {
      crops.add(soilAt(q, 0, SEED));
    }
    expect(crops).toEqual(new Set(['wheat', 'pumpkin']));
  });
});

describe('enumerateIslands', () => {
  // A production-size world: islands ~150 hexes across, ~100+ apart.
  const WORLD_RADIUS = DEFAULT_GENERATION.worldRadius;

  it('finds islands across the world', () => {
    const islands = enumerateIslands(SEED, WORLD_RADIUS);
    expect(islands.length).toBeGreaterThan(5);
  });

  it('only returns islands whose cell centre is within the requested radius', () => {
    const near = enumerateIslands(SEED, 400);
    const all = enumerateIslands(SEED, WORLD_RADIUS);
    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThan(all.length);
    // Every island that is left is one the full list has too.
    const allIds = new Set(all.map((i) => i.id));
    for (const island of near) expect(allIds.has(island.id)).toBe(true);
  });

  it('never puts an island beyond the world radius: the world edge drops an island rather than cutting it', () => {
    for (const island of enumerateIslands(SEED, WORLD_RADIUS * 2)) {
      expect(hexDistance({ q: 0, r: 0 }, island)).toBeLessThanOrEqual(WORLD_RADIUS);
    }
  });

  it('gives every island a distinct id and a non-empty name', () => {
    const islands = enumerateIslands(SEED, WORLD_RADIUS);
    const ids = new Set(islands.map((i) => i.id));
    expect(ids.size).toBe(islands.length);
    for (const island of islands) expect(island.name.length).toBeGreaterThan(0);
  });

  it('is deterministic for the same seed and radius', () => {
    expect(enumerateIslands(SEED, WORLD_RADIUS)).toEqual(enumerateIslands(SEED, WORLD_RADIUS));
  });

  it('places each island label on actual land (a crescent\'s middle is water), so WorldModel.islandFootprint has something to measure', () => {
    // Version 1: `isLand` on every island of a production-size world would build a peak plan per island under version 2.
    const v1: WorldSeed = { seed: SEED.seed, generation: { ...SEED.generation, generationVersion: GENERATION_V1 } };
    const model = new WorldModel(v1.seed, v1.generation);
    const islands = enumerateIslands(v1, WORLD_RADIUS);
    expect(islands.length).toBeGreaterThan(0);
    for (const island of islands) {
      expect(model.isLand(island.q, island.r)).toBe(true);
    }
  });
});

describe('mountain shape ratios', () => {
  it('rolls the table shape rarely and splits the rest between cone, saddleback and corrie', () => {
    expect(MOUNTAIN_SHAPE_WEIGHTS.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(MOUNTAIN_SHAPE_WEIGHTS[1]).toBeLessThan(0.05);

    // The weights are the version-1 rule's: a version-2 world takes its shapes from the peak plan's roles instead.
    const v1: WorldSeed = { seed: SEED.seed, generation: { ...SEED.generation, generationVersion: GENERATION_V1 } };
    const counts = [0, 0, 0, 0];
    for (let q = 0; q < 400; q++) {
      for (let r = 0; r < 400; r++) {
        if (terrainAt(q, r, v1) === 'mountain') counts[variantAt(q, r, v1)]!++;
      }
    }
    const total = counts.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(1500);
    counts.forEach((n, shape) => expect(Math.abs(n / total - MOUNTAIN_SHAPE_WEIGHTS[shape]!)).toBeLessThan(0.03));
  });
});

describe('wastedVariantAt', () => {
  const world: WorldSeed = { seed: 20260824, generation: DEFAULT_GENERATION };
  const histogram = (terrain: 'grass' | 'forest' | 'sand') => {
    const counts: number[] = [];
    for (let q = -60; q < 60; q++) {
      for (let r = -60; r < 60; r++) {
        const v = wastedVariantAt(q, r, world, terrain);
        counts[v] = (counts[v] ?? 0) + 1;
      }
    }
    return counts;
  };

  it('reaches every wasteland variant, lava ones included, with the rune crack the rarest', () => {
    const counts = histogram('grass');
    expect(counts).toHaveLength(6);
    const total = counts.reduce((a, b) => a + b, 0);
    expect(counts[3] / total).toBeLessThan(0.1);
    expect((counts[4] + counts[5]) / total).toBeGreaterThan(0.15);
    for (const c of counts) expect(c).toBeGreaterThan(0);
  });

  it('does not pin a variant to one orientation', () => {
    // Regression: salted next to orientation's hash, every variant only ever
    // showed in a single rotation.
    const rotations = new Map<number, Set<string>>();
    for (let q = -30; q < 30; q++) {
      for (let r = -30; r < 30; r++) {
        const v = wastedVariantAt(q, r, world, 'grass');
        const o = generateTile(q, r, world).orientation ?? 'SE';
        if (!rotations.has(v)) rotations.set(v, new Set());
        rotations.get(v)!.add(o);
      }
    }
    for (const seen of rotations.values()) expect(seen.size).toBe(6);
  });

  it('uses both frames of dead forest and black sand', () => {
    expect(histogram('forest')).toHaveLength(2);
    expect(histogram('sand')).toHaveLength(2);
  });
});

describe('wasted islands and the min gap', () => {
  it('keeps every kept wasted island the min gap away from green islands and from each other', () => {
    for (const seed of [1, 2]) {
      const world: WorldSeed = { seed, generation: DEFAULT_GENERATION };
      const gap = DEFAULT_GENERATION.islandMinGap;
      const green = enumerateIslandShapes(world, false);
      const wasted = enumerateIslandShapes(world, true);
      expect(wasted.length).toBeGreaterThanOrEqual(5);
      for (const w of wasted) {
        expect(green.some((g) => islandsTooClose(w, g, gap))).toBe(false);
        expect(wasted.some((o) => o !== w && islandsTooClose(w, o, gap))).toBe(false);
      }
    }
  });

  it('drops nothing on a legacy world (min gap 0): wasted islands there still crowd green ones', () => {
    const generation = { ...DEFAULT_GENERATION, islandCellSize: 260, islandMaxReach: 0, islandMinGap: 0, islandLargeShare: 0.12 };
    const world: WorldSeed = { seed: 1, generation };
    const green = enumerateIslandShapes(world, false);
    expect(enumerateIslandShapes(world, true).some((w) => green.some((g) => islandsTooClose(w, g, 24)))).toBe(true);
  });
});

describe('generateTile and inland lakes', () => {
  const world: WorldSeed = { seed: 1, generation: DEFAULT_GENERATION };
  const lake = { q: 0, r: 0 };

  it('treats an inland lake as water in the coastal mask: coastal beside land, not coastal among other lake hexes', () => {
    const besideLand = (q: number, r: number) => (q === lake.q && r === lake.r ? 'inlandlake' : 'grass');
    expect(generateTile(lake.q, lake.r, world, besideLand)).toMatchObject({ terrain: 'inlandlake', isCoastalWater: true });

    const allLake = () => 'inlandlake' as const;
    expect(generateTile(lake.q, lake.r, world, allLake).isCoastalWater).toBeFalsy();
  });

  it('does not count a neighbouring inland-lake hex as land for a sea hex', () => {
    const terrainOf = (q: number, r: number) => (q === 1 && r === 0 ? 'inlandlake' : 'sea');
    expect(generateTile(0, 0, world, terrainOf).isCoastalWater).toBeFalsy();
  });
});

describe('generation version 3', () => {
  const v2: WorldSeed = { seed: SEED.seed, generation: { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 } };
  const v3: WorldSeed = { seed: SEED.seed, generation: { ...DEFAULT_GENERATION, generationVersion: GENERATION_V3 } };

  it('is the latest version, and a new world still starts on version 2', () => {
    expect(GENERATION_VERSION_LATEST).toBe(GENERATION_V3);
    expect(GENERATION_VERSION_NEW_WORLD_DEFAULT).toBe(GENERATION_V2);
  });

  it('has the terrain and the peak plans of version 2 (it changes only rivers and bogs)', () => {
    const island = enumerateIslands(v2, DEFAULT_GENERATION.worldRadius)[0]!;
    let mountains = 0;
    for (let q = island.q - 40; q <= island.q + 40; q++) {
      for (let r = island.r - 40; r <= island.r + 40; r++) {
        const terrain = terrainAt(q, r, v3);
        expect(terrain).toBe(terrainAt(q, r, v2));
        if (terrain === 'mountain') mountains++;
      }
    }

    expect(mountains).toBeGreaterThan(0);
    expect(peakPlanAt(island.q, island.r, v3)).toEqual(peakPlanAt(island.q, island.r, v2));
    expect(peakPlanAt(island.q, island.r, v3)).not.toBeNull();
  });
});
