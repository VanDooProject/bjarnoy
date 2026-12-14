// "Giant tiles": one art object spanning a centre hex plus its six
// neighbours (a 7-hex plate — the render side is documented in
// VanDooProject/3D_assets `docs/giant-tiles.md`; the game-side contract lives
// here and in WorldModel.placeGiant).
//
// The art pipeline (VanDooProject/3D_assets) renders the whole giant once per
// camera rotation and slices it into 7 per-hex TOP frames, one per covered
// hex, so each slice depth-sorts with `isoDepthKey(its own hex)` exactly like
// any other top sprite — no new draw-order logic needed. Only the top layer
// is replaced; each of the 7 hexes keeps its own normal terrain base sprite.
//
// Frame name contract: `<family>_<CAM>_level<NNN>_part<DIR>`, e.g.
// `giantmountain_SE_level000_partNE`. `<CAM>` is a `TileOrientation` (the
// orientation of the whole giant — every one of its 7 parts shares the
// anchor's orientation). `<DIR>` is a `GiantPart`: `C` for the anchor hex
// itself, or one of the six screen directions a covered neighbour hex sits
// in relative to the anchor (`GIANT_NEIGHBOR_PARTS`, derived from and
// verified against `isoGridPosition` — see `giantTiles.test.ts`).
//
// These frames deliberately bypass `classifyFamilyFrames`/`buildTileTextures`
// (textures.ts): that path indexes a family's frames by a numbered
// `variantNNN`/`levelNNN` suffix at the *end* of the name, and every part of
// one giant/level shares the same (or no) such suffix — feeding it through
// that path would collide all 7 parts onto index 0. Giants get their own
// lookup instead (`buildGiantTextures`/`giantTop`).
import type { AxialCoord } from '../hex/coords';
import { hexUnionOutline, type Point } from '../hex/geometry';
import { TILE_ORIENTATIONS, type TileOrientation } from './types';
import { isActionClip, resolveClip, withActionLoop, type ClipLoop } from './actionClip';

// Mirrors textures.ts's TILE_ART_NATIVE_H (300) — not imported from there to
// avoid a textures.ts <-> giantTiles.ts import cycle (textures.ts imports
// this module to build TileTextures.giants).
const NATIVE_CANVAS_H = 300;
/** The native height of the tallest shipped giant part frame (the mountain, volcano, shrine and Utgard parts); a taller one needs the renderer's margins re-checked. */
export const GIANT_MAX_NATIVE_H = 692;
/** How far, in native px, a giant part's art rises above the hex's normal canvas at most. */
export const GIANT_MAX_RISE_NATIVE = GIANT_MAX_NATIVE_H - NATIVE_CANVAS_H;

/** One family's atlas frame, narrowed to what `classifyGiantFrames` needs — the same shape `textures.ts`'s `FamilyFrame` uses (kept as a local structural type here, not imported, to avoid a textures.ts <-> giantTiles.ts import cycle: textures.ts imports this module to build `TileTextures.giants`). */
export interface GiantFamilyFrame<T> {
  name: string;
  value: T;
}

/** A giant's own hex (`C`), or which screen direction a covered neighbour sits in relative to it. */
export type GiantPart = 'C' | 'N' | 'NE' | 'SE' | 'S' | 'SW' | 'NW';

/**
 * `neighbors()`'s (coords.ts) six axial deltas, translated to the screen
 * direction each lands in under this renderer's flat-top odd-q iso lattice
 * — index-for-index the same order as `neighbors()`/`NEIGHBOR_DIRS`, i.e.
 * axial `(1,0)` -> `SE`, `(1,-1)` -> `NE`, `(0,-1)` -> `N`, `(-1,0)` -> `NW`,
 * `(-1,1)` -> `SW`, `(0,1)` -> `S`.
 *
 * Derived from (and pixel-checked against) `isoGridPosition` in
 * `giantTiles.test.ts` rather than just asserted here: `isoGridPosition`
 * places a hex by column (`axialToOddQ().col`, which *is* the axial `q`) and
 * row, with odd columns sitting half a row lower on screen — so a neighbour
 * one column over lands either above or below the anchor's own row instead
 * of level with it, and only the neighbours with the *same* column
 * (`(0,-1)`/`(0,1)`) land a full row directly above/below.
 */
export const GIANT_NEIGHBOR_PARTS: readonly Exclude<GiantPart, 'C'>[] = ['SE', 'NE', 'N', 'NW', 'SW', 'S'];

export const GIANT_PARTS: readonly GiantPart[] = ['C', ...GIANT_NEIGHBOR_PARTS];

function isGiantPart(value: string): value is GiantPart {
  return (GIANT_PARTS as readonly string[]).includes(value);
}

/** One giant's frames, resolved per orientation + part. Generic over the resolved value for the same reason `ClassifiedFamily` is (see `textures.test.ts`) — unit-testable with plain strings, no Pixi dependency. */
export type GiantTextureMap<T> = Record<TileOrientation, Partial<Record<GiantPart, T>>>;

const GIANT_FRAME_RE = /_(NE|NW|SW|SE|E|W)_level(\d{3})_part(C|N|NE|SE|S|SW|NW)$/;

/** Parses a giant frame name's orientation, art level and part, or `null` if it doesn't match the `..._<CAM>_level<NNN>_part<DIR>` shape at all. */
export function parseGiantFrameName(name: string): { orientation: TileOrientation; level: number; part: GiantPart } | null {
  const match = GIANT_FRAME_RE.exec(name);
  if (!match) return null;
  const [, cam, level, dir] = match;
  if (!isGiantPart(dir)) return null;
  return { orientation: cam as TileOrientation, level: Number(level), part: dir };
}

/**
 * The key one art level of a giant family is stored under in `TileTextures.giants`: the family itself for `level000` (the only
 * level every giant has), `<family>#<level>` for a higher one (Naglfar's crewed `level001`). Lets the lookup stay a plain
 * (key, orientation, part) one.
 */
export function giantStageKey(family: string, level: number): string {
  return level === 0 ? family : `${family}#${level}`;
}

/** The art level a giant that stands for a camp shows: `level001` while the camp has crew, `level000` once its garrison is empty. A camp without live state (demo mode) counts as crewed. */
export function giantCampLevel(camp: { empty?: boolean }): number {
  return camp.empty ? 0 : 1;
}

/**
 * Groups one giant family's frames (already filtered to that family, e.g.
 * via `framesOfFamily(atlas, 'giantmountain')`) into `GiantTextureMap` —
 * purely from each frame's own name, no Pixi/Texture dependency (mirrors
 * `classifyFamilyFrames`'s own split for the same reason: unit-testable with
 * plain strings — see `giantTiles.test.ts`).
 *
 * A frame whose name doesn't parse as a giant frame at all (shouldn't happen
 * for a family that only ever renders giants, but cheap to be defensive
 * about) is silently skipped rather than thrown on.
 */
export function classifyGiantFrames<T>(frames: GiantFamilyFrame<T>[], level = 0): GiantTextureMap<T> {
  const result = {} as GiantTextureMap<T>;
  for (const orientation of TILE_ORIENTATIONS) result[orientation] = {};
  for (const { name, value } of frames) {
    const parsed = parseGiantFrameName(name);
    if (!parsed || parsed.level !== level) continue;
    result[parsed.orientation][parsed.part] = value;
  }
  return result;
}

/** The art levels a family's frames carry, ascending — `buildTileTextures` classifies each into its own `giantStageKey`. */
export function giantFrameLevels<T>(frames: GiantFamilyFrame<T>[]): number[] {
  const levels = new Set<number>();
  for (const { name } of frames) {
    const parsed = parseGiantFrameName(name);
    if (parsed) levels.add(parsed.level);
  }
  return [...levels].sort((a, b) => a - b);
}

/**
 * One `buildings-anim` clip narrowed to what `classifyGiantClips` needs — a
 * local structural type (not `AtlasClip` from `atlas.ts`) for the same
 * import-cycle reason `GiantFamilyFrame` is kept local: `textures.ts` imports
 * this module to build `TileTextures.giantAnims`.
 */
export interface GiantFamilyClip {
  family: string;
  orientation: string;
  giant_part?: string;
  frames: string[];
  fps: number;
  playback: 'loop' | 'pingpong';
  /** See `AtlasClip.pause` — seconds held at the end of each cycle; absent in an older manifest means none. */
  pause?: number;
  /** See `AtlasClip.overlay` — a giant clip whose frames carry only its moving parts, to be drawn over `rest`. */
  overlay?: boolean;
  /** See `AtlasClip.rest` — only meaningful when `overlay` is true. */
  rest?: string;
  /** See `AtlasClip.source_level` — the art level the clip animates (`level001`); absent or unreadable counts as level 0. */
  source_level?: string | null;
  /** See `AtlasClip.loop` — `"action"` for a two-loop pass's action clip, which `classifyGiantClips` attaches to its part's ambient clip. */
  loop?: 'ambient' | 'action';
}

/** The art level a giant clip animates, from its `source_level` (`level001` → 1); level 0 when absent or unreadable. */
export function giantClipLevel(clip: Pick<GiantFamilyClip, 'source_level'>): number {
  const match = /^level(\d+)/.exec(clip.source_level ?? '');
  return match ? Number(match[1]) : 0;
}

/**
 * Groups one giant family's `buildings-anim` clips (already filtered to that
 * family) into a `GiantTextureMap`, purely from each clip's own
 * `orientation`/`giant_part` fields — no Pixi/Texture dependency, mirroring
 * `classifyGiantFrames`'s split of static frames for the same reason
 * (unit-testable with plain strings — see `giantTiles.test.ts`).
 *
 * `resolveFrame` resolves one clip frame name against the loaded atlas's
 * textures; a clip with any frame missing (a page that failed to parse) is
 * dropped entirely rather than partially resolved, same as
 * `classifyFamilyClips` in textures.ts. A clip whose `orientation` isn't a
 * `TileOrientation` or whose `giant_part` isn't a `GiantPart` is skipped —
 * shouldn't happen for a family that only ever renders giants, but cheap to
 * be defensive about (mirrors `classifyGiantFrames`'s own silent skip).
 */
export function classifyGiantClips<T>(
  clips: GiantFamilyClip[],
  resolveFrame: (name: string) => T | undefined,
): GiantTextureMap<ClipLoop<T> & { rest?: T; action?: ClipLoop<T> }> {
  const result = {} as GiantTextureMap<ClipLoop<T> & { rest?: T; action?: ClipLoop<T> }>;
  for (const orientation of TILE_ORIENTATIONS) result[orientation] = {};
  // A part's action clip (`..._part<DIR>_action`) attaches to that part's ambient clip, so ambient clips go first.
  const ordered = [...clips.filter((c) => !isActionClip(c)), ...clips.filter(isActionClip)];
  for (const clip of ordered) {
    const orientation = clip.orientation as TileOrientation;
    if (!TILE_ORIENTATIONS.includes(orientation)) continue;
    if (!clip.giant_part || !isGiantPart(clip.giant_part)) continue;
    const resolved = resolveClip(clip, resolveFrame);
    if (!resolved) continue;
    const parts = result[orientation];
    if (isActionClip(clip)) {
      const entry = withActionLoop(parts[clip.giant_part], resolved);
      if (entry) parts[clip.giant_part] = entry;
      continue;
    }
    parts[clip.giant_part] = resolved;
  }
  return result;
}

/**
 * The top-layer value for one part of one giant family, or `undefined` if
 * there's no such frame (e.g. the real art hasn't landed yet — callers must
 * degrade gracefully). Generic over the resolved value for the same reason
 * `classifyGiantFrames` is — unit-testable with plain strings, no Pixi
 * dependency (`textures.ts`'s `giantTopTextureFor` is the real, `Texture`-
 * typed caller).
 */
export function giantTop<T>(
  giants: Partial<Record<string, GiantTextureMap<T>>>,
  family: string,
  orientation: TileOrientation,
  part: GiantPart,
): T | undefined {
  return giants[family]?.[orientation]?.[part];
}

/** One of a giant's 7 covered hexes, alongside the part it renders as. */
export interface GiantCoverage {
  coord: AxialCoord;
  part: GiantPart;
}

/**
 * The 7 hexes a giant placed at `anchor` covers, and which part each one
 * renders — the anchor itself (`C`) plus its six neighbours in
 * `neighbors()`/`GIANT_NEIGHBOR_PARTS` order. Pulled out of `WorldModel` so
 * both it and `HexMapRenderer`/tests can share one definition of "which
 * hexes does a giant at this anchor cover".
 */
export function giantCoverage(anchor: AxialCoord): GiantCoverage[] {
  // Inlines `neighbors()`'s own NEIGHBOR_DIRS (coords.ts) rather than
  // importing it, to keep the zip/part ordering visibly paired with
  // GIANT_NEIGHBOR_PARTS right here instead of two files apart.
  const deltas: AxialCoord[] = [
    { q: 1, r: 0 },
    { q: 1, r: -1 },
    { q: 0, r: -1 },
    { q: -1, r: 0 },
    { q: -1, r: 1 },
    { q: 0, r: 1 },
  ];
  const out: GiantCoverage[] = [{ coord: anchor, part: 'C' }];
  for (let i = 0; i < deltas.length; i++) {
    out.push({ coord: { q: anchor.q + deltas[i].q, r: anchor.r + deltas[i].r }, part: GIANT_NEIGHBOR_PARTS[i] });
  }
  return out;
}

/**
 * `syncSpriteLayer`'s `crop` for a giant part's texture, from that texture's
 * own (untrimmed) native height alone.
 *
 * A giant frame is native width 200 (`TILE_ART_NATIVE_W`, same as every tile)
 * but height `H >= 300`, drawn so its BOTTOM edge lines up with the bottom of
 * the hex's normal 200x300 canvas — i.e. the extra height rises *above* the
 * canvas rather than extending below it. `syncSpriteLayer` already positions
 * a cropped sprite at `grid.y - TILE_TOPFACE_Y_OFFSET + cropOffsetY` where
 * `cropOffsetY` scales `crop.nativeY`, so a negative `nativeY` (this frame
 * starting `H - 300` px above where a normal tile's canvas would start) is
 * exactly what pushes the sprite up by that amount — no special-casing of
 * "full, non-sub texture" needed on top of what `splitLegacyTexture`'s crops
 * already exercise, since `syncSpriteLayer` only ever reads `nativeY`/
 * `nativeH`, never whether the texture itself is a sub-region of a larger one.
 */
export function giantCrop(nativeH: number): { nativeY: number; nativeH: number } {
  return { nativeY: NATIVE_CANVAS_H - nativeH, nativeH };
}

/**
 * The union outline (in the renderer's world coords, same space the normal
 * single-hex hover polygon is drawn in) of the 7 hexes a giant at `anchor`
 * covers — for highlighting a whole giant's footprint on hover instead of
 * just the one hex under the cursor (see HexMapRenderer's giant hover
 * layer). Generic over the giant family: it only reads `anchor` and the
 * tile geometry, never which family occupies it, so it works unchanged for
 * any future giant building.
 *
 * Delegates the actual edge-cancellation to `hexUnionOutline`
 * (hex/geometry.ts), which is generic over any hex set — see its own doc
 * comment for how the 42 half-edges of the 7 hexes collapse to the 18-edge
 * outer boundary.
 */
export function giantFootprintOutline(anchor: AxialCoord, w: number, h: number): Point[] {
  return hexUnionOutline(
    giantCoverage(anchor).map((c) => c.coord),
    w,
    h,
  );
}
