// River generation on mountain generation version 2, cross-language (frontend half): `src/shared/river-generation-v2-golden.json`
// is read by this suite and by `Bjarnoy.Domain.Tests.RiverGenerationV2GoldenTests`. Each side traces the rivers of the same real
// island of a default-preset version-2 world with its OWN production implementation (the peak plan comes from its own terrain code) and
// asserts the frozen, order-sensitive river tile list and the spring looks. Never regenerate it to make this pass.
import { describe, expect, it } from 'vitest';
import goldenFixtureJson from '../../../../shared/river-generation-v2-golden.json';
import { coordKey, type AxialCoord } from '../hex/coords';
import { DEFAULT_GENERATION, MOUNTAIN_GEN_V2, islandDepthAt, peakPlanAt, terrainAt, type WorldSeed } from './worldGenerator';
import { generateRiversWithBogs } from './riverGenerator';
import type { RiverTileShape, Terrain, TileOrientation } from './types';

interface Scenario {
  name: string;
  worldSeed: number;
  radius: number;
  islandIndex: number;
  tiles: [number, number, Terrain][];
  rivers: {
    q: number;
    r: number;
    shape: RiverTileShape;
    inDirections: TileOrientation[];
    outDirection: TileOrientation | null;
    width: 'river' | 'stream' | 'widen' | 'riverstream';
  }[];
  springLooks: [number, number, string, number, number, number, number, string][];
}

const fixture = goldenFixtureJson as unknown as { scenarios: Scenario[] };

describe('river-generation v2 golden fixture (river generation parity on mountain generation version 2)', () => {
  it('has scenarios with springs and a confluence', () => {
    expect(fixture.scenarios.length).toBeGreaterThanOrEqual(4);
    expect(fixture.scenarios.some((s) => s.rivers.some((r) => r.shape === 'confluence'))).toBe(true);
    for (const s of fixture.scenarios) expect(s.springLooks.length).toBeGreaterThan(0);
  });

  it.each(fixture.scenarios)('$name: matches the shared golden fixture', (scenario: Scenario) => {
    const tiles: AxialCoord[] = scenario.tiles.map(([q, r]) => ({ q, r }));
    const terrainByHex = new Map<string, Terrain>(scenario.tiles.map(([q, r, terrain]) => [coordKey({ q, r }), terrain]));
    const terrainOf = (c: AxialCoord): Terrain => terrainByHex.get(coordKey(c)) ?? 'sea';
    const world: WorldSeed = {
      seed: scenario.worldSeed,
      generation: { ...DEFAULT_GENERATION, worldRadius: scenario.radius, mountainGenVersion: MOUNTAIN_GEN_V2 },
    };

    const actual = generateRiversWithBogs(
      tiles,
      terrainOf,
      (c) => islandDepthAt(c.q, c.r, world),
      (c) => terrainAt(c.q, c.r, world) !== 'sea',
      scenario.worldSeed,
      scenario.islandIndex,
      false,
      true,
      undefined,
      peakPlanAt(tiles[0]!.q, tiles[0]!.r, world),
    );

    expect(actual.rivers.map((t) => ({ ...t, wasted: undefined }))).toEqual(scenario.rivers.map((t) => ({ ...t, wasted: undefined })));
    const looks = [...actual.springLooks.values()]
      .map((s) => [s.cellQ, s.cellR, s.look, s.anchorQ, s.anchorR, s.rotation, s.edge, s.tier])
      .sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
    expect(looks).toEqual(scenario.springLooks);
  }, 60_000);
});
