// Typed view of the two peak-style data files behind /docs/peak-mountains:
// `peakCatalogue.json` (every piece and water look: footprint, exits, group, water base) and
// `peakShareSnapshot.json` (the study numbers measured from the Python rule, see
// scripts/peak-share-snapshot/generate.py). Pure helpers only; the page and the art module read from here.
import catalogueJson from './peakCatalogue.json';
import snapshotJson from './peakShareSnapshot.json';
import { TILE_ORIENTATIONS, type TileOrientation } from '../../map/types';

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
export type PeakReadability = Partial<Record<TileOrientation, { rating: PeakReadabilityRating }>>;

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
  /** Per slot placement, the best readability tier the rule had for the rotation the chain placed it in. */
  rotationTiers: Record<PeakTier | 'none', number>;
  /** Placements of a look through the rule's plain-spring fallback (no look of the slot showed in that rotation). */
  fallback: number;
  fallbackShare: number;
  /** Slot placements that kept the plain chain piece (caps, gaps, no stream route). */
  kept: number;
  keptShare: number;
}

/** The rule's readability tiers: `reads` (full or good), `partial`, `plain` (the plain-spring fallback). */
export type PeakTier = 'reads' | 'partial' | 'plain';

export interface PeakLookShare {
  kind: string;
  slot: string;
  inRule: boolean;
  placedByTier: Record<PeakTier, number>;
  readability: PeakReadability | null;
  readabilitySource: string | null;
}

export interface PeakCoverageHex {
  mean: number;
  min: number;
  minNoArch: number;
  /** Cameras where one of the hex's exits faces the viewer (left out of the worst-camera value). */
  archCameras: string[];
  tree: number;
  snow: number;
  rockByCamera: Record<TileOrientation, number>;
  /** Cameras where the hex centre is not rock (a tree counts here too). Information only. */
  centreNotRockCameras: string[];
  exit: boolean;
}

export interface PeakCoveragePiece {
  family: string;
  mean: number;
  min: number;
  tree: number;
  snow: number;
  hexes: Record<string, PeakCoverageHex>;
  rule: { exempt: boolean; meanOk: boolean; floorOk: boolean; pass: boolean };
}

export interface PeakCoverageSeed {
  seed: number;
  landHexes: number;
  mountainHexes: number;
  rockMean: number;
  rockMedian: number;
  under60: number;
  under60Share: number;
  faces: { grass: number; rock: number; snow: number; trees: number };
}

export interface PeakCoverage {
  tool: string;
  doc: string;
  note: string;
  rule: { pieceMean: number; hexFloor: number; exemptHexes: number };
  pieces: Record<string, PeakCoveragePiece>;
  world: {
    seeds: PeakCoverageSeed[];
    families: { family: string; hexes: number; rockMean: number; under60Share: number }[];
  };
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
  coverage: PeakCoverage;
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

export type PeakCoverageLevel = 'low' | 'mid' | 'high';

/** Colour class of a rock-coverage share (0..1): under the hex floor (45 %) low, under the piece mean (60 %) mid, else high. */
export function coverageLevel(value: number, rule: PeakCoverage['rule'] = PEAK_SNAPSHOT.coverage.rule): PeakCoverageLevel {
  if (value < rule.hexFloor) return 'low';
  if (value < rule.pieceMean) return 'mid';
  return 'high';
}

export type PeakCoverageVerdict = 'pass' | 'fail' | 'exempt';

/** The verdict of a piece and, for a fail, which criteria it misses. */
export function coverageVerdict(piece: PeakCoveragePiece): {
  verdict: PeakCoverageVerdict;
  meanFails: boolean;
  floorFails: boolean;
} {
  if (piece.rule.exempt) return { verdict: 'exempt', meanFails: false, floorFails: false };
  if (piece.rule.pass) return { verdict: 'pass', meanFails: false, floorFails: false };
  return { verdict: 'fail', meanFails: !piece.rule.meanOk, floorFails: !piece.rule.floorOk };
}

/** The worst camera of a hex with its exit-facing cameras left out; null when every camera is left out. */
export function worstCamera(hex: PeakCoverageHex): { camera: string; value: number } | null {
  let worst: { camera: string; value: number } | null = null;
  for (const [camera, value] of Object.entries(hex.rockByCamera)) {
    if (hex.archCameras.includes(camera)) continue;
    if (worst === null || value < worst.value) worst = { camera, value };
  }
  return worst;
}

/**
 * The turn an entry opens on: a water look's best-rated turn (full, else good, in `TILE_ORIENTATIONS` order), so its water shows
 * rather than lying behind the mountain; SE for everything else, as on the other docs pages.
 */
export function startOrientation(name: string, snapshot: PeakShareSnapshot = PEAK_SNAPSHOT): TileOrientation {
  const readability = snapshot.looks[name]?.readability;
  if (readability) {
    for (const rating of ['full', 'good'] as const) {
      const cam = TILE_ORIENTATIONS.find((c) => readability[c]?.rating === rating);
      if (cam) return cam;
    }
  }
  return 'SE';
}
