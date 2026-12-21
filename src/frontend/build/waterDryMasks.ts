// Vite plugin: builds the water shader's art "dry" masks (docs/design/water-shader.md §4.4b)
// from the vendored tile atlas and serves them as `virtual:water-dry-masks`.
//
// For every `_base` frame of the non-showcase atlas pages that repeats a plain
// water tile (see dryMaskCore.ts) it computes a half-resolution mask of the
// pixels that are not plain water, and packs all masks into one grey+alpha PNG (alpha = dry).
// Every bog lake `_base` frame gets a wet mask (the lake water in it, `lakeWetMaskHalf`) packed into a second PNG,
// served as the module's `lake` atlas (docs/design/water-shader.md, "Bog lakes").
// `virtual:river-water-masks` serves the river water masks (docs/design/water-shader.md §4.4e): every river, bog creek and
// river building `_base` frame's painted water (riverMaskCore.ts), packed the same way.
// The results are computed once per build / dev-server start and cached.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { Plugin } from 'vite';
import { hasRiverWater, riverMaskHalf, riverTexelCount, RIVER_MASK_MIN_TEXELS } from '../src/lib/map/water/riverMaskCore.ts';
import {
  LAKE_FRAME_RE,
  LAKE_REFERENCE_FRAME_RE,
  LAKE_TOP_FRAME_RE,
  REFERENCE_FRAME_RE,
  SOURCE_H,
  SOURCE_W,
  TOP_FACE_H,
  TOP_FACE_Y,
  WATER_MATCH_MIN_RATIO,
  bestReference,
  cellSourceRect,
  unbledBaseTrim,
  cropHalf,
  dryMaskHalf,
  lakeWetMaskHalf,
  orientationOf,
  type DryMaskFrame,
  type SourceRect,
  type MaskAtlasData,
  type WaterDryMasksData,
} from '../src/lib/map/water/dryMaskCore.ts';

const VIRTUAL_ID = 'virtual:water-dry-masks';
const RIVER_ID = 'virtual:river-water-masks';
const ATLAS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../vendor/bg_assets_hextile/atlas');
/** Width of the packed mask atlas in texels. */
const ATLAS_WIDTH = 2048;
/** Empty texels between cells, so linear filtering never bleeds one frame's mask into its neighbour's. */
const CELL_GAP = 1;

interface ManifestFrame {
  frame: { x: number; y: number; w: number; h: number };
  spriteSourceSize: SourceRect & { w: number; h: number };
  sourceSize: { w: number; h: number };
  rotated?: boolean;
  bjarnoy?: { layer?: string };
}
interface Manifest {
  frames: Record<string, ManifestFrame>;
  meta?: { scale?: string | number; bjarnoy?: { tile?: { w: number; h: number; topFaceY: number; topFaceH: number } } };
}

/** `canvas` (RGBA8, `w * scale` x `h * scale`) averaged down to `w` x `h`, each output pixel the mean of its `scale` x `scale` block. */
export function downsampleCanvas(canvas: Uint8Array, w: number, h: number, scale: number): Uint8Array {
  if (scale === 1) return canvas;
  const out = new Uint8Array(w * h * 4);
  const sw = w * scale;
  const n = scale * scale;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0, 0];
      for (let dy = 0; dy < scale; dy++) {
        let i = ((y * scale + dy) * sw + x * scale) * 4;
        for (let dx = 0; dx < scale; dx++, i += 4) {
          sum[0]! += canvas[i]!;
          sum[1]! += canvas[i + 1]!;
          sum[2]! += canvas[i + 2]!;
          sum[3]! += canvas[i + 3]!;
        }
      }
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) out[o + c] = Math.round(sum[c]! / n);
    }
  }
  return out;
}

/**
 * Every non-showcase page's `_base` frames (the ones drawn under the water mesh), as full 200x300 RGBA canvases. A page packed
 * at a higher render scale (`meta.scale`, e.g. 400x600 frames at 2) is averaged down to that canvas and its trims divided by the
 * scale: the masks are made at the tile's own size, which is what the game's textures report too. Decoded once
 * and shared by both virtual modules (and the river tests' fixtures).
 */
export function loadBaseCanvases(): Promise<Map<string, { canvas: Uint8Array; trim: SourceRect }>> {
  baseCanvases ??= readBaseCanvases();
  return baseCanvases;
}
let baseCanvases: Promise<Map<string, { canvas: Uint8Array; trim: SourceRect }>> | null = null;

async function readBaseCanvases(): Promise<Map<string, { canvas: Uint8Array; trim: SourceRect }>> {
  const result = new Map<string, { canvas: Uint8Array; trim: SourceRect }>();
  // Page manifests only (`<category>-<N>.json`), not `atlas-index.json`.
  const pages = readdirSync(ATLAS_DIR).filter((f) => /^.+-\d+\.json$/.test(f) && !f.includes('showcase'));
  for (const jsonName of pages) {
    const manifest = JSON.parse(readFileSync(join(ATLAS_DIR, jsonName), 'utf8')) as Manifest;
    const scale = Number(manifest.meta?.scale ?? 1);
    const tile = manifest.meta?.bjarnoy?.tile;
    if (tile && (tile.w !== SOURCE_W || tile.h !== SOURCE_H || tile.topFaceY !== TOP_FACE_Y || tile.topFaceH !== TOP_FACE_H)) {
      throw new Error(`waterDryMasks: ${jsonName} has tile geometry ${JSON.stringify(tile)}, dryMaskCore assumes ${SOURCE_W}x${SOURCE_H} with the top face at ${TOP_FACE_Y}+${TOP_FACE_H}`);
    }
    // The base frames, plus the bog lake frames' top layers (their lily pads and islands are cut out of the lake wet mask).
    const names = Object.entries(manifest.frames).filter(
      ([name, f]) =>
        ((name.endsWith('_base') && f.bjarnoy?.layer === 'base') || (LAKE_TOP_FRAME_RE.test(name) && f.bjarnoy?.layer === 'top')) &&
        !f.rotated &&
        f.sourceSize.w === SOURCE_W * scale &&
        f.sourceSize.h === SOURCE_H * scale,
    );
    if (names.length === 0) continue;
    const { data, info } = await sharp(join(ATLAS_DIR, jsonName.replace(/\.json$/, '.webp')))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const cw = SOURCE_W * scale;
    const ch = SOURCE_H * scale;
    for (const [name, f] of names) {
      const full = new Uint8Array(cw * ch * 4);
      const { frame: src, spriteSourceSize: px } = f;
      // A base cell's edge bleed can reach past the canvas (negative offsets, or past the right/bottom): copy only what lies on it.
      const x0 = Math.max(0, -px.x);
      const x1 = Math.min(src.w, cw - px.x);
      for (let y = Math.max(0, -px.y); y < Math.min(src.h, ch - px.y); y++) {
        if (x1 <= x0) break;
        const from = ((src.y + y) * info.width + src.x + x0) * 4;
        full.set(data.subarray(from, from + (x1 - x0) * 4), ((px.y + y) * cw + px.x + x0) * 4);
      }
      const canvas = downsampleCanvas(full, SOURCE_W, SOURCE_H, scale);
      const trim = { x: px.x / scale, y: px.y / scale, w: px.w / scale, h: px.h / scale };
      // The masks are cut to the tile's own pixels: the bleed only repeats its edge and must not change the cell the river flow solves over.
      result.set(name, { canvas, trim: f.bjarnoy?.layer === 'base' ? unbledBaseTrim(trim) : trim });
    }
  }
  return result;
}

/** One frame's half-resolution mask, cropped to its cell. */
interface MaskCell {
  name: string;
  rect: ReturnType<typeof cellSourceRect>;
  mask: Uint8Array;
}

/** Shelf-packs `cells` (tallest first) into one grey+alpha PNG: grey 0, alpha = the mask. The sea and lake atlases both use it. */
async function packMaskAtlas(cells: MaskCell[]): Promise<MaskAtlasData> {
  cells.sort((a, b) => b.rect.sh - a.rect.sh);
  const frames: Record<string, DryMaskFrame> = {};
  let x = 0;
  let y = 0;
  let shelfH = 0;
  for (const cell of cells) {
    const w = cell.rect.sw >> 1;
    const h = cell.rect.sh >> 1;
    if (x + w > ATLAS_WIDTH) {
      x = 0;
      y += shelfH + CELL_GAP;
      shelfH = 0;
    }
    frames[cell.name] = { x, y, ...cell.rect };
    x += w + CELL_GAP;
    shelfH = Math.max(shelfH, h);
  }
  const height = Math.max(1, y + shelfH);

  const raw = new Uint8Array(ATLAS_WIDTH * height * 2);
  for (const cell of cells) {
    const { x: cx, y: cy } = frames[cell.name];
    const w = cell.rect.sw >> 1;
    const h = cell.rect.sh >> 1;
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        raw[((cy + row) * ATLAS_WIDTH + cx + col) * 2 + 1] = cell.mask[row * w + col];
      }
    }
  }
  const png = await sharp(raw, { raw: { width: ATLAS_WIDTH, height, channels: 2 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return { url: `data:image/png;base64,${png.toString('base64')}`, width: ATLAS_WIDTH, height, frames };
}

/**
 * Computes every dry mask (sea) and every lake wet mask (bog lakes) and packs each set into its own PNG. Exported for the build
 * log and tooling.
 */
export async function buildWaterDryMasks(): Promise<WaterDryMasksData> {
  const bases = await loadBaseCanvases();
  const referencesByOrientation = new Map<string, Uint8Array[]>();
  const lakeReferenceByOrientation = new Map<string, Uint8Array>();
  for (const [name, { canvas }] of bases) {
    if (LAKE_REFERENCE_FRAME_RE.test(name)) lakeReferenceByOrientation.set(orientationOf(name)!, canvas);
    if (!REFERENCE_FRAME_RE.test(name)) continue;
    const orientation = orientationOf(name)!;
    referencesByOrientation.set(orientation, [...(referencesByOrientation.get(orientation) ?? []), canvas]);
  }

  const seaCells: MaskCell[] = [];
  const lakeCells: MaskCell[] = [];
  for (const [name, { canvas, trim }] of bases) {
    // A lake top layer only feeds its base frame's wet mask; it is no frame of its own.
    if (LAKE_TOP_FRAME_RE.test(name)) continue;
    const orientation = orientationOf(name);
    // Every bog lake frame gets a wet mask, the plain lake included: the family name decides, not a match ratio.
    if (LAKE_FRAME_RE.test(name)) {
      const reference = orientation ? lakeReferenceByOrientation.get(orientation) : undefined;
      if (!reference) continue;
      const rect = cellSourceRect(trim);
      const top = bases.get(name.replace(/_base$/, ''))?.canvas;
      lakeCells.push({ name, rect, mask: cropHalf(lakeWetMaskHalf(canvas, reference, top), rect) });
      continue;
    }
    if (REFERENCE_FRAME_RE.test(name)) continue;
    const references = orientation ? referencesByOrientation.get(orientation) : undefined;
    if (!references) continue;
    const best = bestReference(canvas, references);
    if (!best || best.ratio < WATER_MATCH_MIN_RATIO) continue;
    const rect = cellSourceRect(trim);
    seaCells.push({ name, rect, mask: cropHalf(dryMaskHalf(canvas, references[best.index]), rect) });
  }

  const [sea, lake] = await Promise.all([packMaskAtlas(seaCells), packMaskAtlas(lakeCells)]);
  return { ...sea, lake };
}

/** Computes every river water mask (river, bog creek and river building frames with painted river water) and packs them into one PNG. */
export async function buildRiverWaterMasks(): Promise<MaskAtlasData> {
  const bases = await loadBaseCanvases();
  const cells: MaskCell[] = [];
  for (const [name, { canvas, trim }] of bases) {
    if (!hasRiverWater(name) || riverTexelCount(canvas) < RIVER_MASK_MIN_TEXELS) continue;
    const rect = cellSourceRect(trim);
    cells.push({ name, rect, mask: cropHalf(riverMaskHalf(canvas), rect) });
  }
  return packMaskAtlas(cells);
}

export function waterDryMasksPlugin(): Plugin {
  const cache = new Map<string, Promise<unknown>>();
  const builders: Record<string, () => Promise<unknown>> = { [VIRTUAL_ID]: buildWaterDryMasks, [RIVER_ID]: buildRiverWaterMasks };
  return {
    name: 'water-dry-masks',
    resolveId(id) {
      return Object.hasOwn(builders, id) ? '\0' + id : null;
    },
    async load(id) {
      const virtualId = id.startsWith('\0') ? id.slice(1) : '';
      if (!Object.hasOwn(builders, virtualId)) return null;
      if (!cache.has(virtualId)) cache.set(virtualId, builders[virtualId]());
      return `export default ${JSON.stringify(await cache.get(virtualId))};`;
    },
  };
}
