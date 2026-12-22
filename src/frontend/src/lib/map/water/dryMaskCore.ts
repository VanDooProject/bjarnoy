// The pure half of the art "dry" mask (docs/design/water-shader.md §4.4b).
//
// The water shader draws caustics and foam over the painted water tiles. Where
// the art on a sea hex is not plain water (a rock, a boat, a dock, a hut, their
// reflections) the shader must stay off it. This file decides, per pixel,
// which pixels of a sea-hex art frame are such objects, by comparing the frame
// with the plain water tile of the same orientation. It runs at build time
// (build/waterDryMasks.ts feeds it the decoded atlas pages) and works on plain
// RGBA byte arrays, so it needs no image library and is unit-testable.

/** The 200x300 canvas every tile frame is cut from. */
export const SOURCE_W = 200;
export const SOURCE_H = 300;

/** A frame placed on the full source canvas: RGBA8, `SOURCE_W * SOURCE_H * 4` bytes. */
/**
 * The tile's flat top face inside the source canvas: the `isoTopPoints` hexagon, `SOURCE_W` wide, starting `TOP_FACE_Y` px
 * down and `TOP_FACE_H` px tall — the atlas manifests' `meta.bjarnoy.tile.topFaceY`/`topFaceH` (the build checks they agree).
 */
export const TOP_FACE_Y = 140;
export const TOP_FACE_H = 92;

/**
 * How far inside the top face's front edges the dry mask stops, in source px. Everything below those edges (the skirt, and
 * the face's own antialiased rim) is painted over on screen by the hexes in front, so a dry pixel there would cut the
 * caustics and foam of *their* water; the inset keeps the closed, grown mask off the rim too.
 */
export const FRONT_EDGE_INSET = 2;

/** Whether source pixel (x, y) is above the top face's lower outline (left vertex → bottom edge → right vertex), less `inset`. */
export function aboveFrontEdges(x: number, y: number, inset = FRONT_EDGE_INSET): boolean {
  const cy = TOP_FACE_Y + TOP_FACE_H / 2;
  const bottom = TOP_FACE_Y + TOP_FACE_H;
  const px = x + 0.5;
  const py = y + 0.5;
  // Lower outline as a function of x: rises from the side vertices (cy) to the bottom edge (bottom) over a quarter width.
  const q = SOURCE_W / 4;
  const t = Math.min(1, Math.min(px, SOURCE_W - px) / q);
  const edgeY = cy + (bottom - cy) * t;
  // Distance to a sloped edge is shorter than the vertical gap; scale the inset by the slope so it is a true perpendicular inset.
  const slope = t < 1 ? (bottom - cy) / q : 0;
  return py <= edgeY - inset * Math.sqrt(1 + slope * slope);
}

export type Canvas = Uint8Array | Uint8ClampedArray;

/**
 * Two pixels count as "the same" when both are opaque and no RGB channel
 * differs by more than this. Lossless art differs by exactly 0 where the
 * reference water shows through; a small slack absorbs render noise between
 * variants of one water tile. Colour-independent: a blue sail is dry because it
 * differs from the reference pixel at that spot, not because of its hue.
 */
export const SAME_PIXEL_EPS = 6;

/** Alpha at or above which a pixel counts as opaque. */
/**
 * How far (max RGB channel) a pixel of the art may differ from the plain water tile and still count as water for the dry mask.
 * Higher than `SAME_PIXEL_EPS`: the art's soft ambient shadow on the water (a few levels darker, dithered) stays water, so foam
 * and caustics are cut only at the object and its contact shadow, not along a speckled halo around it.
 */
export const DRY_PIXEL_EPS = 20;

export const OPAQUE_ALPHA = 128;

/**
 * A frame is water-based art (and gets a mask) when at least this share of the
 * reference water tile's opaque pixels are the same in it. Measured over the
 * vendored art: water-based frames (coastal variants, huts, docks, palisades,
 * ice) score 0.57 and up, every land tile 0.14 or less.
 */
export const WATER_MATCH_MIN_RATIO = 0.4;

/** Reference (plain water) base frames: the art a sea hex is compared against. */
export const REFERENCE_FRAME_RE = /^(coastalwatertile|watertile|taintedwater|blacksandcoast|icecoast)_(E|NE|NW|SE|SW|W)_base$/;

/**
 * Reference frames of the bog lake: the plain lake tile of each orientation. Every other `boglake*` frame (inlet, shore,
 * half, mouth, art variants) is compared against the one of its own orientation to find the lake water in it
 * (docs/design/water-shader.md, "Bog lakes").
 */
export const LAKE_REFERENCE_FRAME_RE = /^boglake_(E|NE|NW|SE|SW|W)_base$/;

/** Every bog lake `_base` frame: the plain lake, `inlet`, `shore`, `half` and `mouth` families, with or without art variants. */
export const LAKE_FRAME_RE = /^boglake(_(inlet|shore|half|mouth))?_(E|NE|NW|SE|SW|W)(_variant\d+)?_base$/;

/** A bog lake frame's top layer (lily pads, reed islands, reeds): the `_base` frame's name without `_base`. */
export const LAKE_TOP_FRAME_RE = /^boglake(_(inlet|shore|half|mouth))?_(E|NE|NW|SE|SW|W)(_variant\d+)?$/;

/** The orientation token of a frame name, or null. */
export function orientationOf(frameName: string): string | null {
  return /_(E|NE|NW|SE|SW|W)_/.exec(frameName)?.[1] ?? null;
}

/** Share of `reference`'s opaque pixels that `art` repeats (both opaque, RGB within `SAME_PIXEL_EPS`). */
export function matchRatio(art: Canvas, reference: Canvas): number {
  let opaque = 0;
  let same = 0;
  for (let i = 0; i < reference.length; i += 4) {
    if (reference[i + 3] < OPAQUE_ALPHA) continue;
    opaque++;
    if (isSame(art, reference, i)) same++;
  }
  return opaque === 0 ? 0 : same / opaque;
}

function isSame(art: Canvas, reference: Canvas, i: number, eps = SAME_PIXEL_EPS): boolean {
  return (
    art[i + 3] >= OPAQUE_ALPHA &&
    Math.abs(art[i] - reference[i]) <= eps &&
    Math.abs(art[i + 1] - reference[i + 1]) <= eps &&
    Math.abs(art[i + 2] - reference[i + 2]) <= eps
  );
}

/** Binary dilation (`grow`) or erosion (`!grow`) by a square of `radius`; outside the canvas counts as not dry. */
function morph(src: Uint8Array, width: number, height: number, radius: number, grow: boolean): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = grow ? 0 : 1;
      for (let dy = -radius; dy <= radius && v === (grow ? 0 : 1); dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          const s = xx >= 0 && xx < width && yy >= 0 && yy < height ? src[yy * width + xx] : 0;
          if (grow ? s : !s) {
            v = grow ? 1 : 0;
            break;
          }
        }
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/**
 * The best reference for `art`: the one it repeats the largest share of. Returns
 * its index and ratio, or null for an empty list.
 */
export function bestReference(art: Canvas, references: readonly Canvas[]): { index: number; ratio: number } | null {
  let best: { index: number; ratio: number } | null = null;
  for (const [index, reference] of references.entries()) {
    const ratio = matchRatio(art, reference);
    if (!best || ratio > best.ratio) best = { index, ratio };
  }
  return best;
}

/** Box-downsamples a full-canvas 0/1 map 2x2 to bytes. */
function downsampleHalf(map: ArrayLike<number>, width: number, height: number): Uint8Array {
  const halfW = width >> 1;
  const halfH = height >> 1;
  const out = new Uint8Array(halfW * halfH);
  for (let y = 0; y < halfH; y++) {
    for (let x = 0; x < halfW; x++) {
      const i = 2 * y * width + 2 * x;
      out[y * halfW + x] = Math.round((255 * (map[i] + map[i + 1] + map[i + width] + map[i + width + 1])) / 4);
    }
  }
  return out;
}

/**
 * The dry mask of `art` against `reference`, at half resolution.
 *
 * Dry = art opaque AND (reference transparent OR RGB differs by more than
 * `DRY_PIXEL_EPS`). The 0/1 map is closed and grown by one source pixel (so the
 * shader stops just outside the object's outline, not on it), cleared below the
 * top face's front edges (`aboveFrontEdges`) and box-downsampled 2x2,
 * which makes the edge soft. Output is `(SOURCE_W / 2) * (SOURCE_H / 2)` bytes,
 * 255 = dry.
 */
export function dryMaskHalf(art: Canvas, reference: Canvas, width = SOURCE_W, height = SOURCE_H): Uint8Array {
  const dry = new Uint8Array(width * height);
  for (let p = 0; p < dry.length; p++) {
    const i = p * 4;
    if (art[i + 3] < OPAQUE_ALPHA) continue;
    dry[p] = reference[i + 3] < OPAQUE_ALPHA || !isSame(art, reference, i, DRY_PIXEL_EPS) ? 1 : 0;
  }

  // Close (grow 2, shrink 1): fills the pinholes the dithered render leaves inside an object and leaves the mask 1 px wider
  // than the object, so neither foam nor caustics show a seam along its edge.
  const dilated = morph(morph(dry, width, height, 2, true), width, height, 1, false);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (!aboveFrontEdges(x, y)) dilated[y * width + x] = 0;
  }
  return downsampleHalf(dilated, width, height);
}

/**
 * Whether the reference pixel at byte offset `i` is lake water: opaque and blue-dominant. The blue test is what keeps the
 * tile prism's side faces (which repeat the reference as well, but are earth, not water) out of the lake mask.
 */
export function isLakeWaterPixel(reference: Canvas, i: number): boolean {
  return reference[i + 3] >= OPAQUE_ALPHA && reference[i + 2] > reference[i] + 15 && reference[i + 2] > reference[i + 1] + 5;
}

/**
 * The lake wet mask of `art` against `reference` (the plain lake tile of the same orientation), at half resolution.
 *
 * Wet = the reference pixel is lake water (`isLakeWaterPixel`) AND the art repeats it within `DRY_PIXEL_EPS`, so the
 * bank, the rocks, a creek's brighter water and the prism's sides are all not wet. The 0/1 map is eroded by one source
 * pixel (the opposite of `dryMaskHalf`'s growth: the effect stays off the bank outline) and box-downsampled 2x2, which
 * makes the edge soft. Output is `(SOURCE_W / 2) * (SOURCE_H / 2)` bytes, 255 = wet.
 *
 * `top` is the frame's top layer (lily pads, reed islands, reeds), drawn over the water in the game: its opaque pixels, grown by one
 * source pixel, are not wet either, so nothing on the lake (a blop) is placed under them and peeks out around them.
 */
export function lakeWetMaskHalf(art: Canvas, reference: Canvas, top?: Canvas, width = SOURCE_W, height = SOURCE_H): Uint8Array {
  const wet = new Uint8Array(width * height);
  for (let p = 0; p < wet.length; p++) {
    const i = p * 4;
    if (isLakeWaterPixel(reference, i) && isSame(art, reference, i, DRY_PIXEL_EPS)) wet[p] = 1;
  }
  if (top) {
    const covered = new Uint8Array(width * height);
    for (let p = 0; p < covered.length; p++) covered[p] = top[p * 4 + 3] >= OPAQUE_ALPHA ? 1 : 0;
    const grown = morph(covered, width, height, 1, true);
    for (let p = 0; p < wet.length; p++) if (grown[p]) wet[p] = 0;
  }
  return downsampleHalf(morph(wet, width, height, 1, false), width, height);
}

/** Where a frame's mask cell sits in the packed atlas, and which part of the source canvas it covers. */
export interface DryMaskFrame {
  /** Cell origin in the mask atlas (texels). */
  x: number;
  y: number;
  /** The source-canvas rect the cell covers (source px, even-aligned: the cell is half this size). */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** One packed mask atlas and where each frame's cell sits in it. */
export interface MaskAtlasData {
  /** `data:image/png;base64,...` — a grey+alpha PNG; alpha is the mask (dry for the sea, wet for the lakes). */
  url: string;
  /** Atlas size in texels. */
  width: number;
  height: number;
  frames: Record<string, DryMaskFrame>;
}

/**
 * What the `virtual:water-dry-masks` module exports: the sea hexes' dry masks, plus under `lake` the bog lakes' wet masks
 * (`lakeWetMaskHalf`, a grey+alpha PNG whose alpha is the mask) in an atlas of their own.
 */
export interface WaterDryMasksData extends MaskAtlasData {
  lake: MaskAtlasData;
}

/** A frame's trim rect on the source canvas (the atlas's `spriteSourceSize`). */
export interface SourceRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How far the atlas build (3D_assets `build_atlas.py`, `DEFAULT_EDGE_BLEED`) grows every base-layer cell past the tile's own
 * pixels on each side, repeating the edge pixels so mipmaps don't pull in the transparent gutter. Not recorded in the manifest.
 * In source px: a page packed at `meta.scale` 2 bleeds 8 page px, which `frameOnSourceCanvas` brings down to these 4. The
 * packer rounds the bleed to whole page px, so this is exact wherever 4 x scale is whole (1, 1.25, 1.5, 2); at e.g. 1.2 the
 * cell keeps a fraction of a source px of bleed per side.
 */
export const ATLAS_BASE_EDGE_BLEED = 4;

/** One atlas frame's rects in page px, as the manifest gives them. */
export interface PageFrame {
  frame: { x: number; y: number; w: number; h: number };
  spriteSourceSize: SourceRect;
}

/**
 * Whether a frame of a page packed at `scale` (its `meta.scale`) is one the masks are built from: a tile's base layer (drawn
 * under the water mesh), or a bog lake frame's top layer (its lily pads and islands are cut out of the lake wet mask), cut
 * from a whole tile canvas (`SOURCE_W`x`SOURCE_H` source px, so `scale` times that in page px) and not rotated.
 */
export function isMaskSourceFrame(
  name: string,
  frame: { sourceSize: { w: number; h: number }; rotated?: boolean; bjarnoy?: { layer?: string } },
  scale: number,
): boolean {
  const layer = frame.bjarnoy?.layer;
  return (
    ((name.endsWith('_base') && layer === 'base') || (LAKE_TOP_FRAME_RE.test(name) && layer === 'top')) &&
    !frame.rotated &&
    frame.sourceSize.w === SOURCE_W * scale &&
    frame.sourceSize.h === SOURCE_H * scale
  );
}

/**
 * One atlas frame on the `SOURCE_W`x`SOURCE_H` canvas the masks are cut from, with its trim in source px. `page` is the decoded
 * page (RGBA8, `pageWidth` px wide) and `scale` its `meta.scale`: a page packed from a higher-resolution render tree (3D_assets
 * README "Higher-resolution trees", a 400x600 tile canvas at 2) keeps its frames in page px, so the frame is placed on its
 * `scale` times larger canvas first and brought down by area, each source pixel averaging the page pixels it covers (colour
 * weighted by alpha), the way a mip level of that texture is drawn at 1x. Its trim becomes the smallest whole-pixel rect
 * covering it. At `scale` 1 the canvas holds the frame's own pixels.
 */
export function frameOnSourceCanvas(
  page: Canvas,
  pageWidth: number,
  { frame: src, spriteSourceSize: trim }: PageFrame,
  scale: number,
): { canvas: Uint8Array; trim: SourceRect } {
  const w = Math.round(SOURCE_W * scale);
  const h = Math.round(SOURCE_H * scale);
  const full = new Uint8Array(w * h * 4);
  // A base cell's edge bleed can reach past the canvas (negative offsets, or past the right/bottom): copy only what lies on it.
  const x0 = Math.max(0, -trim.x);
  const x1 = Math.min(src.w, w - trim.x);
  for (let y = Math.max(0, -trim.y); y < Math.min(src.h, h - trim.y); y++) {
    if (x1 <= x0) break;
    const from = ((src.y + y) * pageWidth + src.x + x0) * 4;
    full.set(page.subarray(from, from + (x1 - x0) * 4), ((trim.y + y) * w + trim.x + x0) * 4);
  }
  const x = Math.floor(trim.x / scale);
  const y = Math.floor(trim.y / scale);
  return {
    canvas: downscaleByArea(full, w, h, scale),
    trim: { x, y, w: Math.ceil((trim.x + trim.w) / scale) - x, h: Math.ceil((trim.y + trim.h) / scale) - y },
  };
}

/** For each of `n` target pixels, the source pixels it covers at `scale` source px per target px, with their overlap. */
function areaSpans(n: number, scale: number): { start: number; weights: number[] }[] {
  const spans: { start: number; weights: number[] }[] = [];
  for (let t = 0; t < n; t++) {
    const a = t * scale;
    const b = (t + 1) * scale;
    const start = Math.floor(a);
    const weights: number[] = [];
    for (let s = start; s < b; s++) weights.push(Math.min(b, s + 1) - Math.max(a, s));
    spans.push({ start, weights });
  }
  return spans;
}

/** `src` (`w`x`h`) brought down to `SOURCE_W`x`SOURCE_H` by area; see `frameOnSourceCanvas`. A fully transparent pixel keeps the plain colour average. */
function downscaleByArea(src: Uint8Array, w: number, h: number, scale: number): Uint8Array {
  if (scale === 1) return src;
  const xs = areaSpans(SOURCE_W, scale);
  const ys = areaSpans(SOURCE_H, scale);
  const out = new Uint8Array(SOURCE_W * SOURCE_H * 4);
  for (let ty = 0; ty < SOURCE_H; ty++) {
    const sy = ys[ty]!;
    for (let tx = 0; tx < SOURCE_W; tx++) {
      const sx = xs[tx]!;
      let area = 0;
      let alpha = 0;
      let wr = 0;
      let wg = 0;
      let wb = 0;
      let pr = 0;
      let pg = 0;
      let pb = 0;
      for (let j = 0; j < sy.weights.length; j++) {
        const row = sy.start + j;
        if (row >= h) break;
        for (let i = 0; i < sx.weights.length; i++) {
          const col = sx.start + i;
          if (col >= w) break;
          const cover = sy.weights[j]! * sx.weights[i]!;
          const p = (row * w + col) * 4;
          const a = src[p + 3]! * cover;
          wr += src[p]! * a;
          wg += src[p + 1]! * a;
          wb += src[p + 2]! * a;
          pr += src[p]! * cover;
          pg += src[p + 1]! * cover;
          pb += src[p + 2]! * cover;
          alpha += a;
          area += cover;
        }
      }
      const q = (ty * SOURCE_W + tx) * 4;
      out[q] = Math.round(alpha > 0 ? wr / alpha : pr / area);
      out[q + 1] = Math.round(alpha > 0 ? wg / alpha : pg / area);
      out[q + 2] = Math.round(alpha > 0 ? wb / alpha : pb / area);
      out[q + 3] = Math.round(alpha / area);
    }
  }
  return out;
}

/**
 * A base-layer frame's trim without the atlas edge bleed: the tile's own pixels. The masks are cut to this rect, so the river
 * flow solves over the same cell with or without the bleed.
 */
export function unbledBaseTrim(trim: SourceRect): SourceRect {
  const b = ATLAS_BASE_EDGE_BLEED;
  return { x: trim.x + b, y: trim.y + b, w: trim.w - 2 * b, h: trim.h - 2 * b };
}

/**
 * The even-aligned source rect covering `trim`, so a half-resolution cell maps
 * onto it exactly (2 source px per texel), clipped to the source canvas: a base
 * cell's edge bleed (the atlas build grows base cells past the hex for mipmaps)
 * can start left of or above the canvas, where there is no mask.
 */
export function cellSourceRect(trim: SourceRect): { sx: number; sy: number; sw: number; sh: number } {
  const sx = Math.max(0, trim.x) & ~1;
  const sy = Math.max(0, trim.y) & ~1;
  const ex = (Math.min(SOURCE_W, trim.x + trim.w) + 1) & ~1;
  const ey = (Math.min(SOURCE_H, trim.y + trim.h) + 1) & ~1;
  return { sx, sy, sw: ex - sx, sh: ey - sy };
}

/** Copies the half-resolution rect for `rect` (from `cellSourceRect`) out of a full-canvas half mask. */
export function cropHalf(half: Uint8Array, rect: { sx: number; sy: number; sw: number; sh: number }): Uint8Array {
  const halfW = SOURCE_W >> 1;
  const cw = rect.sw >> 1;
  const ch = rect.sh >> 1;
  const out = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const from = ((rect.sy >> 1) + y) * halfW + (rect.sx >> 1);
    out.set(half.subarray(from, from + cw), y * cw);
  }
  return out;
}
