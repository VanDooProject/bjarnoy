// The peak pieces' art on the docs page: the frames of one piece in one orientation, found by name in the atlas and placed by each
// frame's `bjarnoy.giant.hex` (the map offset from the anchor, already turned for that camera; never the part name).
// Contract: 3D_assets "Giant parts of any footprint". Every part is a 200-wide 1x top frame whose bottom edge sits on the bottom of
// its hex's normal 200x300 canvas; every covered hex keeps its own base sprite (`grasstile_<CAM>_base`, or the water look's own base
// on its `waterBase.part`).
import type { AxialCoord } from '../../hex/coords';
import { isoGridPosition } from '../../hex/geometry';
import { findAtlasFrame, findAtlasFramesByPrefix, type AtlasFrameRect, type AtlasFrameWithMeta } from '../../map/atlas';
import type { TileOrientation } from '../../map/types';
import { giantTopPartBox, tileSpriteBox, type SpriteGeom } from '../wastedIsland';
import { boundsOfBoxes, type ContainBounds } from '../containBounds';
import { PEAK_CATALOGUE, type PeakCatalogue } from './peakDocs';

/** A terrain tile's geometry at 1x (`meta.bjarnoy.tile`): 200x300 canvas, top face 92 high, 140 down from the canvas top. */
export const PEAK_TILE_W = 200;
export const PEAK_TOP_FACE_H = 92;
export const PEAK_TOP_FACE_Y = 140;

export interface PeakPart {
  hex: AxialCoord;
  top: AtlasFrameRect;
  base?: AtlasFrameRect;
}

export interface PeakSprite {
  kind: 'base' | 'top';
  rect: AtlasFrameRect;
  box: SpriteGeom;
}

/** The pixel offset the atlas contract gives a part at hex offset `(dq, dr)`: `(150 * dq, round(92 * (dr + dq / 2)))`. */
export function contractOffset(dq: number, dr: number): [number, number] {
  return [150 * dq, Math.round(92 * (dr + dq / 2))];
}

export interface PeakArtLookups {
  /** Top-part frames by name prefix. */
  framesByPrefix: (prefix: string) => AtlasFrameWithMeta[];
  /** A terrain frame by name. */
  frame: (name: string) => AtlasFrameRect | undefined;
}

const REAL_LOOKUPS: PeakArtLookups = {
  framesByPrefix: (prefix) => findAtlasFramesByPrefix('terrain', prefix),
  frame: (name) => findAtlasFrame('terrain', name),
};

/**
 * The parts of `name` in `orientation`, each with the hex it is drawn on, its top frame and its base frame; `undefined` when the atlas
 * has no top part frame of that piece in that orientation (the art is not in the game yet). The base is left out when its frame is missing.
 */
export function peakPieceParts(
  name: string,
  orientation: TileOrientation,
  catalogue: PeakCatalogue = PEAK_CATALOGUE,
  lookups: PeakArtLookups = REAL_LOOKUPS,
): PeakPart[] | undefined {
  const waterBase = catalogue.pieces[name]?.waterBase;
  const parts: PeakPart[] = [];
  for (const { rect, meta } of lookups.framesByPrefix(`${name}_${orientation}_level000_part_q`)) {
    const giant = meta?.giant;
    if (!giant) continue;
    const family = waterBase && giant.part === waterBase.part ? waterBase.family : 'grasstile';
    parts.push({
      hex: { q: giant.hex[0], r: giant.hex[1] },
      top: rect,
      base: lookups.frame(`${family}_${orientation}_base`),
    });
  }
  return parts.length > 0 ? parts : undefined;
}

/**
 * Every sprite of a piece with its box in a 1x world: a hex's origin is its iso grid position minus the top face's offset in the
 * canvas. All bases come first, back to front (by origin y, then x), then all tops back to front, so a tall top never sits under
 * a neighbour's base.
 */
export function peakPieceLayout(parts: PeakPart[]): { sprites: PeakSprite[]; bounds: ContainBounds } {
  const placed = parts.map((part) => {
    const g = isoGridPosition(part.hex, PEAK_TILE_W, PEAK_TOP_FACE_H);
    return { part, origin: { x: g.x, y: g.y - PEAK_TOP_FACE_Y } };
  });
  placed.sort((a, b) => a.origin.y - b.origin.y || a.origin.x - b.origin.x);
  const sprites: PeakSprite[] = [];
  for (const { part, origin } of placed) {
    if (part.base) sprites.push({ kind: 'base', rect: part.base, box: tileSpriteBox(origin, part.base) });
  }
  for (const { part, origin } of placed) {
    sprites.push({ kind: 'top', rect: part.top, box: giantTopPartBox(origin, part.top, 1) });
  }
  return {
    sprites,
    bounds: boundsOfBoxes(
      sprites.map((s) => s.box),
      { width: PEAK_TILE_W, height: PEAK_TOP_FACE_H },
    ),
  };
}
