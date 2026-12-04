// Typed view of the two peak-style data files behind /docs/peak-mountains:
// `peakCatalogue.json` (every piece and water look: footprint, exits, group, water base) and
// `peakShareSnapshot.json` (the study numbers measured from the Python rule, see
// scripts/peak-share-snapshot/generate.py). Pure helpers only; the page and the art module read from here.
import catalogueJson from './peakCatalogue.json';
import snapshotJson from './peakShareSnapshot.json';
import type { TileOrientation } from '../../map/types';

export type PeakGroup = 'base' | 'connected' | 'spring' | 'waterfall' | 'tarn' | 'gorge';

export interface PeakWaterBase {
  /** The family whose base sprite the water hex draws instead of the grass base (`<family>_<CAM>_base`). */
  family: string;
  /** The part (`q0_r1`) of the piece whose hex draws that base. */
  part: string;
}

export interface PeakPieceEntry {
  group: PeakGroup;
  hexes: number;
  exits: number;
  cells: [number, number][];
  /** A straight way through: exists in the art, the rule does not place it. */
  straight?: boolean;
  waterBase?: PeakWaterBase;
  /** The chain pieces whose place a water look takes. */
  slotPieces?: string[];
}

export interface PeakCatalogue {
  source: { repo: string; checkoutHead: string; refs: Record<string, string>; rule: string };
  pieces: Record<string, PeakPieceEntry>;
}

export type PeakReadabilityRating = 'full' | 'good' | 'partial' | 'none';
export type PeakReadability = Partial<Record<TileOrientation, { rating: PeakReadabilityRating; percent?: number }>>;

export interface PeakPieceShare {
  placements: number;
  placementShare: number;
  hexes: number;
  mapHexShare: number;
  mountainHexShare: number;
  rangePlacements: number;
  foothillPlacements: number;
  byOrientation: Record<TileOrientation, number>;
}

export interface PeakSlotShare {
  id: string;
  pieces: string[];
  placements: number;
  looks: Record<string, number>;
  fallback: number;
  fallbackShare: number;
}

export interface PeakLookShare {
  kind: string;
  slot: string;
  inRule: boolean;
  readability: PeakReadability | null;
  readabilitySource: string | null;
}

export interface PeakShareSnapshot {
  kind: string;
  generator: string;
  source: PeakCatalogue['source'];
  seeds: { from: number; to: number; count: number };
  totals: { placements: number; mountainHexes: number; mapHexes: number };
  pieces: Record<string, PeakPieceShare>;
  slots: PeakSlotShare[];
  looks: Record<string, PeakLookShare>;
}

export const PEAK_CATALOGUE = catalogueJson as unknown as PeakCatalogue;
export const PEAK_SNAPSHOT = snapshotJson as unknown as PeakShareSnapshot;

/** Page sections in order; each lists the catalogue groups it shows. */
export const PEAK_SECTIONS = [
  { id: 'base', groups: ['base'] },
  { id: 'connected', groups: ['connected'] },
  { id: 'springs', groups: ['spring'] },
  { id: 'waterfalls', groups: ['waterfall'] },
  { id: 'tarns', groups: ['tarn', 'gorge'] },
] as const satisfies readonly { id: string; groups: readonly PeakGroup[] }[];

export type PeakSectionId = (typeof PEAK_SECTIONS)[number]['id'];

/** Piece names of `groups`, in catalogue order. */
export function peakNamesInGroups(groups: readonly PeakGroup[], catalogue: PeakCatalogue = PEAK_CATALOGUE): string[] {
  return Object.entries(catalogue.pieces)
    .filter(([, piece]) => groups.includes(piece.group))
    .map(([name]) => name);
}

/** Connected pieces by hex count (ascending), each size's pieces in catalogue order. */
export function connectedBySize(catalogue: PeakCatalogue = PEAK_CATALOGUE): { hexes: number; names: string[] }[] {
  const bySize = new Map<number, string[]>();
  for (const name of peakNamesInGroups(['connected'], catalogue)) {
    const hexes = catalogue.pieces[name]!.hexes;
    bySize.set(hexes, [...(bySize.get(hexes) ?? []), name]);
  }
  return [...bySize.entries()].sort(([a], [b]) => a - b).map(([hexes, names]) => ({ hexes, names }));
}

/** The other looks of the slot a water look sits in (catalogue order), i.e. what it competes with for the same chain piece. */
export function competingLooks(
  name: string,
  snapshot: PeakShareSnapshot = PEAK_SNAPSHOT,
  catalogue: PeakCatalogue = PEAK_CATALOGUE,
): string[] {
  const slotId = snapshot.looks[name]?.slot;
  if (slotId === undefined) return [];
  return Object.keys(catalogue.pieces).filter((other) => other !== name && snapshot.looks[other]?.slot === slotId);
}

/** The snapshot's slot of a water look. */
export function slotOfLook(name: string, snapshot: PeakShareSnapshot = PEAK_SNAPSHOT): PeakSlotShare | undefined {
  const slotId = snapshot.looks[name]?.slot;
  return snapshot.slots.find((slot) => slot.id === slotId);
}
