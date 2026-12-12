// Peak-style mountain pieces: multi-hex mountain art of any footprint (1 to 19 hexes) for worlds whose
// `mountainStyle` is `peak`.
//
// The world generator (generationVersion 2, the peak rule) places pieces per island and hands the renderer a
// `PeakPlacement` list. The art comes from the `peak` atlas pack (`peak-terrain`, `peak-buildings-anim`): every part frame
// carries `bjarnoy.giant = {part, axial, hex, offset}` (VanDooProject/3D_assets README, "Giant parts of any footprint"),
// where `hex` is the map axial offset from the piece's anchor to the hex the frame is drawn on, already turned for the
// frame's camera. A part is drawn as the top sprite of `anchor + hex` with the flower giants' crop (`giantCrop`), so it
// depth-sorts with that hex like any other top sprite — the same order `compose_peakstyle.py compose` pastes them in
// (every base, then every top by screen row, then column).
//
// Frames are indexed by `hex`, never by the name's `_part_q<dq>_r<dr>` token: that names the part in the piece's build
// frame, not where it lands on the map.
import { coordKey, type AxialCoord } from '../hex/coords';
import type { AtlasGiantPlacement } from './atlas';
import { TILE_ORIENTATIONS, type TileOrientation } from './types';

/**
 * The camera a piece placed with rotation `rot` (0-5, the peak rule's rotation index) is drawn from — the reference
 * compositor's `CAM` (`compose_peakstyle.py`): a piece turned by 60·rot degrees is the unturned piece seen from this camera.
 */
export const PEAK_ROTATION_ORIENTATION: readonly TileOrientation[] = ['W', 'NW', 'NE', 'E', 'SE', 'SW'];

/**
 * A base drawn under one covered hex in place of the grass base: a side base (`peaksc_end_base`, ..., rock on the hex's open sides), a
 * water look's outflow hex (the stream's channel out to the edge) or a gorge. `family` is the base art's generator name (looked up through `peakArtFamily`); it is drawn from
 * `orientation`, which is the piece's own camera (turned further only where the look says so, e.g. a gorge's `base_rot`).
 */
export interface PeakBase {
  cell: AxialCoord;
  family: string;
  orientation: TileOrientation;
}

/**
 * One placed peak piece, as the peak rule (generationVersion 2) produces it per island — the interface between the
 * generator and this renderer. A water look (spring, tarn, waterfall) is a piece of its own: it replaces the plain piece
 * with the same cells and exits, so `piece` is the look's name and `outflow`/`bases` say where its stream leaves.
 */
export interface PeakPlacement {
  /** The piece's generator name (e.g. `peaksc_massif19`, or a look such as `peakspring_seep`). Art via `peakArtFamily`. */
  piece: string;
  /** The hex the piece's part `[0, 0]` stands on — every part frame's `hex` is an offset from it. */
  anchor: AxialCoord;
  /** The camera the whole piece is drawn from (`PEAK_ROTATION_ORIENTATION[rot]`); every part of the piece uses it. */
  orientation: TileOrientation;
  /** Every hex the piece covers, in map axial coordinates, anchor included. */
  cells: AxialCoord[];
  /** The piece's saddle exits: a covered hex and the direction (river convention: `neighbors(cell)[TILE_ORIENTATIONS.indexOf(direction)]`) the crest leaves by. */
  exits: { cell: AxialCoord; direction: TileOrientation }[];
  /**
   * Where a water look's stream leaves the piece: the covered hex the channel runs out of, and the direction of the
   * downstream hex (the river convention, the same value the river tile on `cell` carries as `outDirection`). Absent for
   * a piece without water.
   */
  outflow?: { cell: AxialCoord; direction: TileOrientation };
  /** Base overrides on covered hexes (a 1-hex range piece's base, a look's outflow base, a gorge's base); every other covered hex draws the grass base. */
  bases?: PeakBase[];
}

/**
 * Generator piece name -> atlas art family, the one place piece names meet art names: the pieces are being renamed for
 * shipping (3D_assets `feat/peak-ship`), and only this table changes with it. A name missing here has no art and its hexes
 * draw single-tile.
 */
export const PEAK_ART_FAMILY: Readonly<Record<string, string>> = Object.fromEntries(
  [
    // chain pieces (`peaksc_*`, the rule's catalogue) and the free-standing study set (`peaks_*`)
    'peaksc_bar', 'peaksc_bend', 'peaksc_bend60', 'peaksc_ell', 'peaksc_ell_m', 'peaksc_end_a', 'peaksc_end_b',
    'peaksc_flower_fork', 'peaksc_flower_link', 'peaksc_flower_turn', 'peaksc_fork1', 'peaksc_line', 'peaksc_line_fork',
    'peaksc_line_turn', 'peaksc_link', 'peaksc_massif10', 'peaksc_massif12', 'peaksc_massif12_turn', 'peaksc_massif19',
    'peaksc_massif19_turn', 'peaksc_pair', 'peaksc_pair_fork', 'peaksc_pair_side', 'peaksc_pair_side_m', 'peaksc_pair_spur',
    'peaksc_pair_spur_m', 'peaksc_pair_turn', 'peaksc_pair_turn_m', 'peaksc_rhomb', 'peaksc_tri', 'peaksc_tri_turn',
    'peaks_grove', 'peaks_knoll', 'peaks_massif3', 'peaks_massif7', 'peaks_pair', 'peaks_pair_b', 'peaks_range3',
    'peaks_single_l', 'peaks_single_m', 'peaks_single_s', 'peaks_twin',
    // the side bases, one per set of open edges (a 1-hex piece's own, turned with the piece; end_a and end_b share one)
    'peaksc_end_base', 'peaksc_link_base', 'peaksc_bend_base', 'peaksc_bend60_base', 'peaksc_fork1_base',
    'peaksc_side012_base', 'peaksc_side013_base', 'peaksc_side014_base', 'peaksc_side2345_base', 'peaksc_side1345_base',
    'peaksc_side1245_base', 'peaksc_side12345_base', 'peaksc_side012345_base',
    // water looks and their bases
    'peakspring_bend_crook', 'peakspring_end_mouth', 'peakspring_flower_snowmelt', 'peakspring_pair_hollow', 'peakspring_seep',
    'peakspring_bend_crook_base', 'peakspring_end_mouth_base', 'peakspring_flower_snowmelt_base', 'peakspring_pair_hollow_base',
    'peakspring_seep_base',
    'peakt_cirque7', 'peakt_gorge1', 'peakt_meltwater7', 'peakt_paternoster3', 'peakt_saddle4',
    'peakt_cirque7_outflow', 'peakt_gorge1_base', 'peakt_meltwater7_outflow', 'peakt_paternoster3_outflow', 'peakt_saddle4_outflow',
    'peakfall_melt1', 'peakfall_ribbon7', 'peakfall_saddle3', 'peakfall_steps3',
    'peakfall_melt1_pool', 'peakfall_ribbon7_pool', 'peakfall_saddle3_pool', 'peakfall_steps3_pool',
  ].map((name) => [name, name]),
);

/** The atlas family a generator piece (or base) name draws with, or `undefined` when it has none (`PEAK_ART_FAMILY`). */
export function peakArtFamily(piece: string): string | undefined {
  return PEAK_ART_FAMILY[piece];
}

/** Key of a part by its map offset from the anchor. */
export function peakHexKey(dq: number, dr: number): string {
  return `${dq},${dr}`;
}

/** One family's parts per camera, keyed by `peakHexKey(hex)`. Generic over the texture so it tests with plain strings. */
export type PeakPartMap<T> = Record<TileOrientation, Map<string, T>>;

const CAMERA_RE = /_(NE|NW|SW|SE|E|W)_level(\d{3})_part_q-?\d+_r-?\d+$/;

/**
 * Groups part frames (static, `level000`) into a `PeakPartMap` per family, purely from each frame's `bjarnoy` block and
 * the camera in its name. Animation frames (`_fNN`, `_rest`) end differently and never match.
 */
export function classifyPeakFrames<T>(
  frames: { name: string; family: string; giant: AtlasGiantPlacement; value: T }[],
): Partial<Record<string, PeakPartMap<T>>> {
  const out: Partial<Record<string, PeakPartMap<T>>> = {};
  for (const { name, family, giant, value } of frames) {
    const match = CAMERA_RE.exec(name);
    if (!match || Number(match[2]) !== 0) continue;
    let map = out[family];
    if (!map) {
      map = {} as PeakPartMap<T>;
      for (const o of TILE_ORIENTATIONS) map[o] = new Map();
      out[family] = map;
    }
    map[match[1] as TileOrientation].set(peakHexKey(giant.hex[0], giant.hex[1]), value);
  }
  return out;
}

/** What one covered hex draws: its piece, its offset from the anchor, and its base override, if any. */
export interface PeakCoverage {
  placement: PeakPlacement;
  hex: AxialCoord;
  base?: PeakBase;
}

/** Every covered hex of `placements`, keyed by `coordKey`. A hex claimed twice keeps the first piece (the rule never overlaps). */
export function peakCoverage(placements: readonly PeakPlacement[]): Map<string, PeakCoverage> {
  const out = new Map<string, PeakCoverage>();
  for (const placement of placements) {
    const bases = new Map((placement.bases ?? []).map((b) => [coordKey(b.cell), b]));
    for (const cell of placement.cells) {
      const key = coordKey(cell);
      if (out.has(key)) continue;
      out.set(key, {
        placement,
        hex: { q: cell.q - placement.anchor.q, r: cell.r - placement.anchor.r },
        base: bases.get(key),
      });
    }
  }
  return out;
}

/** The part frame `coverage` draws as its top, or `undefined` when the pack has none (that hex then draws single-tile). */
export function peakPartFor<T>(parts: Partial<Record<string, PeakPartMap<T>>>, coverage: PeakCoverage): T | undefined {
  const family = peakArtFamily(coverage.placement.piece);
  if (!family) return undefined;
  return parts[family]?.[coverage.placement.orientation].get(peakHexKey(coverage.hex.q, coverage.hex.r));
}

/**
 * The offsets (`peakHexKey`) a family's frames cover under `orientation`. Lets a check compare the generator's `cells`
 * against what the art says the piece covers in that camera.
 */
export function peakArtFootprint<T>(parts: Partial<Record<string, PeakPartMap<T>>>, family: string, orientation: TileOrientation): string[] {
  return [...(parts[family]?.[orientation].keys() ?? [])].sort();
}
