// The V3 golden fixture (`src/shared/v3-water-golden.json`) as typed scenarios, and the generator's input built from one. Shared by the
// golden test and the property tests of V3 river and bog generation; not used by the app.
import goldenFixtureJson from '../../../../shared/v3-water-golden.json';
import { coordKey, type AxialCoord } from '../hex/coords';
import type { PeakGorge, PeakSpring } from './peakRule';
import type { BogTileKind, RiverTileShape, Terrain, TileOrientation } from './types';

export interface V3Scenario {
  name: string;
  worldSeed: number;
  radius: number;
  islandIndex: number;
  seed: number;
  tiles: [number, number, Terrain][];
  springSlots: [number, number, string, number, number, number, number, 'reads' | 'plain'][];
  gorges: [number, number, number, number][];
  rivers: {
    q: number;
    r: number;
    shape: RiverTileShape;
    inDirections: TileOrientation[];
    outDirection: TileOrientation | null;
    width: 'river' | 'stream' | 'widen' | 'riverstream';
  }[];
  bogs: {
    q: number;
    r: number;
    kind: BogTileKind;
    inDirections: TileOrientation[];
    outDirection: TileOrientation | null;
    waterEdges: TileOrientation[];
  }[];
  springLooks: [number, number, string, number, number, number, number, string][];
}

export const v3Scenarios = (goldenFixtureJson as unknown as { scenarios: V3Scenario[] }).scenarios;

/** The scenario's island as the generator takes it. */
export function v3Input(s: V3Scenario) {
  const tiles: AxialCoord[] = s.tiles.map(([q, r]) => ({ q, r }));
  const terrainByHex = new Map<string, Terrain>(s.tiles.map(([q, r, terrain]) => [coordKey({ q, r }), terrain]));
  const terrainOf = (c: AxialCoord): Terrain => terrainByHex.get(coordKey(c)) ?? 'sea';
  const springs: PeakSpring[] = s.springSlots.map(([cellQ, cellR, look, anchorQ, anchorR, rotation, edge, tier]) => ({
    look,
    anchorQ,
    anchorR,
    rotation,
    cellQ,
    cellR,
    edge,
    tier,
    base: '',
  }));
  const gorges: PeakGorge[] = s.gorges.map(([q, r, edgeA, edgeB]) => ({ q, r, edgeA, edgeB, base: '', baseRot: 0 }));
  return { tiles, terrainOf, plan: { springs, gorges }, seed: s.seed };
}
