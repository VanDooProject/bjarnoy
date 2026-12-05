// Giant placement on a mountain generation version 2 island (frontend half) — `src/shared/giant-placement-v2-golden.json`
// is read by this suite and by `Bjarnoy.Domain.Tests.GiantPlacementV2Tests` (backend): each side places the giants of the
// same real island (tiles, rivers, the core pieces of its peak plan) with its OWN production implementation
// (`placeGiants` here, `GiantGenerator.PlaceCore` there) and asserts the fixture's frozen, ORDER-SENSITIVE giants list.
import { describe, expect, it } from 'vitest';
import goldenFixtureJson from '../../../../shared/giant-placement-v2-golden.json';
import type { AxialCoord } from '../hex/coords';
import { coordKey } from '../hex/coords';
import { placeGiants, MinimumGiantSpacing, MinimumCoreCells } from './giantPlacement';
import type { PeakPiece } from './peakRule';
import type { Terrain } from './types';

interface Scenario {
  name: string;
  worldSeed: number;
  islandIndex: number;
  tiles: [number, number, Terrain][];
  rivers: [number, number][];
  cores: { anchor: [number, number]; cells: [number, number][] }[];
  giants: { q: number; r: number; family: string }[];
}

const fixture = goldenFixtureJson as unknown as { scenarios: Scenario[] };

function pieces(scenario: Scenario): PeakPiece[] {
  return scenario.cores.map((c) => ({
    name: 'core',
    anchorQ: c.anchor[0],
    anchorR: c.anchor[1],
    rotation: 0,
    range: 0,
    kind: 'core',
    cells: c.cells,
    exits: [],
    base: null,
    baseRot: 0,
  }));
}

describe('giant-placement-v2 golden fixture', () => {
  it.each(fixture.scenarios)('$name: matches the shared golden fixture', (scenario: Scenario) => {
    const tiles: AxialCoord[] = scenario.tiles.map(([q, r]) => ({ q, r }));
    const terrainByHex = new Map<string, Terrain>(scenario.tiles.map(([q, r, t]) => [coordKey({ q, r }), t]));
    const riverKeys = new Set(scenario.rivers.map(([q, r]) => coordKey({ q, r })));

    const actual = placeGiants(
      tiles,
      (c) => terrainByHex.get(coordKey(c)) ?? 'sea',
      scenario.worldSeed,
      scenario.islandIndex,
      (c) => riverKeys.has(coordKey(c)),
      false,
      { pieces: pieces(scenario) },
    );

    expect(actual.map((p) => ({ q: p.anchor.q, r: p.anchor.r, family: p.family }))).toEqual(scenario.giants);
  });

  it.each(fixture.scenarios)('$name: every mountain giant is a core anchor with its footprint inside the core', (scenario: Scenario) => {
    const mountain = scenario.giants.filter((g) => g.family === 'giantmountain');
    expect(mountain.length).toBeGreaterThan(0);
    for (const g of mountain) {
      const core = scenario.cores.find((c) => c.anchor[0] === g.q && c.anchor[1] === g.r);
      expect(core).toBeDefined();
      expect(core!.cells.length).toBeGreaterThanOrEqual(MinimumCoreCells);
      const cells = new Set(core!.cells.map(([q, r]) => coordKey({ q, r })));
      for (const h of [{ q: g.q, r: g.r }, ...[[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]].map(([dq, dr]) => ({ q: g.q + dq, r: g.r + dr }))]) {
        expect(cells.has(coordKey(h))).toBe(true);
      }
    }
    for (let a = 0; a < mountain.length; a++) {
      for (let b = a + 1; b < mountain.length; b++) {
        const dq = mountain[a].q - mountain[b].q;
        const dr = mountain[a].r - mountain[b].r;
        expect(Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr))).toBeGreaterThanOrEqual(MinimumGiantSpacing);
      }
    }
  });
});
