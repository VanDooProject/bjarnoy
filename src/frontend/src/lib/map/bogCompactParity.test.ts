// The compact preset switches the bog guarantee and the landing-spot bog rule off (`WorldGenerationOptions.Compact`: BogReach 0,
// BogGuaranteeMinTiles 0). The frontend used to hardcode 12 / 150, so on a compact world it placed guarantee bogs (and the rivers
// that follow) the backend does not. `src/shared/bog-compact-parity-golden.json` is read by this suite and by the backend's
// `CompactBogParityTests`: one real compact island, and the result both sides must give with the preset's switches.
import { describe, expect, it } from 'vitest';
import fixtureJson from '../../../../shared/bog-compact-parity-golden.json';
import { coordKey, type AxialCoord } from '../hex/coords';
import { DEFAULT_BOG_OPTIONS } from './bogGenerator';
import { emptyRiverStats, generateRiversWithBogs } from './riverGenerator';
import {
  COMPACT_GENERATION,
  DEFAULT_GENERATION,
  MOUNTAIN_GEN_V2,
  islandDepthAt,
  islandShapeAt,
  peakIslandInput,
  peakPlanFor,
  terrainAt,
  type WorldSeed,
} from './worldGenerator';
import type { Terrain } from './types';

const fixture = fixtureJson as unknown as {
  worldSeed: number;
  radius: number;
  islandIndex: number;
  tiles: [number, number, Terrain][];
  rivers: [number, number][];
};

const world: WorldSeed = { seed: fixture.worldSeed, generation: { ...COMPACT_GENERATION, worldRadius: fixture.radius, mountainGenVersion: MOUNTAIN_GEN_V2 } };
const tiles: AxialCoord[] = fixture.tiles.map(([q, r]) => ({ q, r }));
const terrainByHex = new Map(fixture.tiles.map(([q, r, t]) => [coordKey({ q, r }), t]));

function generate(bogOptions = { bogReach: world.generation.bogReach, bogGuaranteeMinTiles: world.generation.bogGuaranteeMinTiles }) {
  // The fixture island is cell (-1, -1) of compact seed 1: its peak plan comes from the same sampler the backend uses.
  const island = islandShapeAt(-1, -1, world)!;
  return generateRiversWithBogs(
    tiles,
    (c) => terrainByHex.get(coordKey(c)) ?? 'sea',
    (c) => islandDepthAt(c.q, c.r, world),
    (c) => terrainAt(c.q, c.r, world) !== 'sea',
    fixture.worldSeed,
    fixture.islandIndex,
    false,
    true,
    emptyRiverStats(),
    peakPlanFor(island, world),
    bogOptions,
  );
}

describe('compact preset bog switches (bog reach parity with the backend)', () => {
  it('the compact generation constants mirror the preset: both bog switches off, the default ones on', () => {
    expect(COMPACT_GENERATION.bogReach).toBe(0);
    expect(COMPACT_GENERATION.bogGuaranteeMinTiles).toBe(0);
    expect(DEFAULT_GENERATION.bogReach).toBe(12);
    expect(DEFAULT_GENERATION.bogGuaranteeMinTiles).toBe(150);
  });

  it('the fixture island is the one the compact world generates', () => {
    const island = islandShapeAt(-1, -1, world)!;
    expect(peakIslandInput(island, world).land.map(([q, r]) => [q, r])).toEqual(fixture.tiles.map(([q, r]) => [q, r]));
  });

  it('a compact world gets no guarantee bog and the same rivers as the backend', () => {
    const { bogs, rivers } = generate();
    expect(bogs).toHaveLength(0);
    expect(rivers.map((t) => [t.q, t.r])).toEqual(fixture.rivers);
  });

  it('the island is one where the guarantee fires when it is on (the test would fail on the old hardcoded 12 / 150)', () => {
    expect(generate(DEFAULT_BOG_OPTIONS).bogs.length).toBeGreaterThan(0);
  });
});
