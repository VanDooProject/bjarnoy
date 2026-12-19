// One island's rivers, bogs and inland lakes for any generation version: the one place the client generates them (demo mode, where
// the client builds the world itself; a real world's client reads them from the API). Twin of the backend's `IslandWater.Generate`.
import type { AxialCoord } from '../hex/coords';
import type { BogOptions } from './bogGenerator';
import { enclosedWaterTiles } from './enclosedWater';
import type { PeakPlan } from './peakRule';
import { generateRiversWithBogs, type RiversAndBogs } from './riverGenerator';
import type { Terrain } from './types';
import { generateV3Water } from './v3Water';
import { GENERATION_V3, peakPlanAt, terrainAt, type WorldSeed } from './worldGenerator';

export interface IslandWaterInput {
  islandTiles: AxialCoord[];
  world: WorldSeed;
  /** the terrain the island is generated on (the model's terrain; the V3 generator reads the seed's plain terrain instead) */
  terrainOf: (c: AxialCoord) => Terrain;
  depthAt: (c: AxialCoord) => number | null;
  globalIsLand: (c: AxialCoord) => boolean;
  worldSeed: number;
  islandIndex: number;
  wasted: boolean;
  /** the island's lowest tile, which owns the peak plan */
  lowest: AxialCoord;
  bogOptions: BogOptions;
}

/**
 * Rivers, bogs and inland lakes of the island: a green island of a version-3 world from `generateV3Water` (every enclosed sea pocket
 * stays an inland lake), every other island from `generateRiversWithBogs`.
 */
export function generateIslandWater(input: IslandWaterInput): RiversAndBogs {
  const { islandTiles, world, wasted } = input;
  const plan: PeakPlan | null = wasted ? null : peakPlanAt(input.lowest.q, input.lowest.r, world);
  if (!wasted && world.generation.generationVersion >= GENERATION_V3) {
    if (!plan) throw new Error('A version-3 island has no peak plan.');
    const plain = (c: AxialCoord) => terrainAt(c.q, c.r, world);
    const water = generateV3Water(islandTiles, plain, plan, input.worldSeed + input.islandIndex * 104_729);
    return {
      rivers: water.rivers,
      bogs: water.bogs,
      inlandLakes: enclosedWaterTiles(islandTiles, input.globalIsLand),
      springLooks: water.springLooks,
    };
  }

  return generateRiversWithBogs(
    islandTiles,
    input.terrainOf,
    input.depthAt,
    input.globalIsLand,
    input.worldSeed,
    input.islandIndex,
    wasted,
    !wasted,
    undefined,
    // On a version-2 world the rivers start on the peak plan's spring slots and run through its gorges.
    plan,
    input.bogOptions,
  );
}
