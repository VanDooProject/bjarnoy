import { describe, expect, it } from 'vitest';
import { coordKey } from '../hex/coords';
import { generateIslandWater } from './islandWater';
import { peakPlacementsFor } from './peakPlacements';
import { generateV3Water } from './v3Water';
import { floodFillLandmass, WorldModel } from './WorldModel';
import { DEFAULT_GENERATION, GENERATION_V2, GENERATION_V3, hash2, peakPlanAt, terrainAt, type WorldSeed } from './worldGenerator';

const SEED = 20260824;

/** The demo island the model generates around its landfall, with the inputs `placeGiantsForIsland` feeds the water generator. */
function demoIsland(generationVersion: number) {
  const generation = { ...DEFAULT_GENERATION, generationVersion };
  const world: WorldSeed = { seed: SEED, generation };
  const model = new WorldModel(SEED, generation);
  const near = model.findLandfall({ q: 0, r: 0 })!;
  const tiles = floodFillLandmass(near, (c) => terrainAt(c.q, c.r, world) !== 'sea', 400)!;
  const lowest = tiles.reduce((a, t) => (t.q < a.q || (t.q === a.q && t.r < a.r) ? t : a), tiles[0]!);
  const islandIndex = Math.floor(hash2(lowest.q, lowest.r, SEED) * 1_000_000);
  model.placeGiantsForIsland(near, SEED);
  return { model, world, tiles, lowest, islandIndex };
}

describe('generation version 3 in demo mode', () => {
  it('gives a green island the rivers, bogs and springs generateV3Water makes of it, and the model holds them', () => {
    const { model, world, tiles, lowest, islandIndex } = demoIsland(GENERATION_V3);
    const plan = peakPlanAt(lowest.q, lowest.r, world)!;
    const expected = generateV3Water(tiles, (c) => terrainAt(c.q, c.r, world), plan, SEED + islandIndex * 104_729);
    expect(expected.rivers.length).toBeGreaterThan(0);

    for (const tile of expected.rivers) expect(model.getRiverTile(tile.q, tile.r), coordKey(tile)).toEqual(tile);
    for (const tile of expected.bogs) expect(model.getTile(tile.q, tile.r).terrain).toMatch(/^(bog|lake)$/);
    const riverCount = tiles.filter((t) => model.getRiverTile(t.q, t.r)).length;
    expect(riverCount).toBe(expected.rivers.length);
  });

  it('draws spring art exactly where a version-3 river starts', () => {
    const { model, world, lowest } = demoIsland(GENERATION_V3);
    const plan = peakPlanAt(lowest.q, lowest.r, world)!;
    const placements = peakPlacementsFor(plan, (q, r) => model.getRiverTile(q, r));
    const springArt = placements.filter((p) => p.outflow).map((p) => coordKey(p.outflow!.cell));
    const starts = plan.springs
      .map((s) => ({ q: s.cellQ, r: s.cellR }))
      .filter((c) => model.getRiverTile(c.q, c.r)?.shape === 'spring')
      .map(coordKey);
    expect(starts.length).toBeGreaterThan(0);
    expect(springArt.sort()).toEqual(starts.sort());
  });

  it('keeps every enclosed sea pocket as an inland lake and the terrain of version 2', () => {
    const v3 = demoIsland(GENERATION_V3);
    const v2: WorldSeed = { seed: SEED, generation: { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 } };
    for (const t of v3.tiles) expect(terrainAt(t.q, t.r, v3.world)).toBe(terrainAt(t.q, t.r, v2));
    const water = generateIslandWater({
      islandTiles: v3.tiles,
      world: v3.world,
      terrainOf: (c) => terrainAt(c.q, c.r, v3.world),
      depthAt: () => null,
      globalIsLand: (c) => terrainAt(c.q, c.r, v3.world) !== 'sea',
      worldSeed: SEED,
      islandIndex: v3.islandIndex,
      wasted: false,
      lowest: v3.lowest,
      bogOptions: v3.world.generation,
    });
    for (const lake of water.inlandLakes) expect(terrainAt(lake.q, lake.r, v3.world)).toBe('sea');
  });
});
