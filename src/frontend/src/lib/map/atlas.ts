// Loads the WebP + JSON atlas pages produced by VanDooProject/3D_assets'
// `scripts/build_atlas.py` (see that repo's README, "Packing into atlases").
// Each *category* (`terrain`, `buildings-static`, `buildings-anim`, ...) is
// split across one or more numbered pages (`<category>-<page>.webp` +
// `.json`) once its cells don't fit one page — `related_multi_packs` in a
// page's own manifest lists its sibling pages, but we don't rely on that:
// every page of every category is vendored here, so discovering them by
// filename and merging every page of the category we're asked for is
// simpler and doesn't depend on page 0 always existing/being first.
//
// The manifest is TexturePacker-hash-shaped (`frames`/`meta`) so Pixi's own
// `Spritesheet` class parses it directly, plus a `bjarnoy` namespace (both at
// the top-level `meta` and per-frame) carrying what the game-specific side
// needs: the tile's pixel geometry, and — per frame — which render `family`
// and `layer` (`"base" | "top" | "composite"`) it is, which `Spritesheet`
// itself has no concept of and would otherwise discard during parsing. A
// `buildings-anim` page's manifest additionally carries a `clips` block
// (playback/fps/pause per clip) alongside the frames Spritesheet already
// understands — read directly off the raw manifest, not through Spritesheet.
import { Assets, Spritesheet, Texture, type TextureSource } from 'pixi.js';
import {
  MANIFESTS,
  PAGE_NAME_RE,
  atlasManifestVersion,
  discoveredCategories,
  discoveredPages,
  loadAtlasManifestPages,
  loadAtlasManifests,
} from './atlasManifests';

export { atlasManifestVersion, loadAtlasManifests };

export interface AtlasFrameMeta {
  family: string;
  layer: 'base' | 'top' | 'composite';
  /** Placement of one part of a multi-hex piece (peak mountains): see `AtlasGiantPlacement`. Absent on every ordinary frame. */
  giant?: AtlasGiantPlacement;
  /**
   * A `units` frame's figures (3D_assets `build_atlas.py`): `box` is [x0, y0, x1, y1] round their solid pixels (alpha 64 and up, so
   * not the shadow the frame carries over the whole hex), in the untrimmed 200 x 300 frame, exclusive of x1/y1. What the grey spot and
   * the ground ring are sized from (troopGrey.ts `unitFrameMeta`).
   */
  unit?: { box: [number, number, number, number] };
}

/**
 * Where one part of a multi-hex piece is drawn, from a part frame's `bjarnoy.giant` (3D_assets "Giant parts of any footprint"):
 * `part` is the name's `q<dq>_r<dr>` suffix and `axial` its own cell in the piece's unturned footprint; `hex` is the map axial offset from
 * the anchor to the hex the part is drawn on, already turned for the frame's camera (place parts by this, never by the name); `offset`
 * is the same offset in pixels, `(150 * dq, round(92 * (dr + dq / 2)))`.
 */
export interface AtlasGiantPlacement {
  part: string;
  axial: [number, number];
  hex: [number, number];
  offset: [number, number];
}

/**
 * A `meta.bjarnoy.aliases` entry — a frame name that isn't actually packed
 * on this page at all, but should resolve to another category's real frame
 * instead (e.g. a building-family's shared "grass_E_base" ground alias
 * pointing at `terrain`'s own `grasstile_E_base`, so the packer doesn't have
 * to duplicate terrain art into every building category that stands on
 * plain ground). `findFrameIn` resolves this synchronously (terrain's pages
 * are resolved from already-fetched manifests, same as every other category); `loadPages` resolves
 * it into a live Pixi `Texture` by loading `category` (already cached once
 * terrain has loaded) and copying its `frame`'s texture across. Not present
 * in the currently vendored atlas — every lookup degrades to "no aliases",
 * same as a missing pack page.
 */
export interface AtlasAliasEntry {
  category: string;
  frame: string;
  family: string;
  layer: 'base' | 'top' | 'composite';
}

export interface AtlasClip {
  name: string;
  family: string;
  orientation: string;
  camera: string;
  layer: string;
  source_level: string | null;
  variant: string | null;
  pass_suffix: string;
  anim_type: 'loop' | 'pingpong';
  playback: 'loop' | 'pingpong';
  fps: number;
  pause: number;
  frame_count: number;
  frame_padding: number;
  frames: string[];
  parts: string[];
  /** Which part of a "giant tile" (see `giantTiles.ts`) this clip animates — `C` for the anchor hex, or a `GiantPart` screen direction for a covered neighbour. Absent for every non-giant clip. */
  giant_part?: string;
  /**
   * True when `frames` carry only the clip's moving parts (everything else
   * transparent) rather than a full frame — 3D_assets PR #92's new render
   * convention. An overlay clip must be drawn on top of its own `rest` image
   * (the same building/tile with its moving parts held still, not
   * transparent), never in place of it, and never alongside the plain static
   * top texture (that would double the building). Absent/false for a clip
   * whose frames are still full images, same as every clip in the previous
   * render convention — those keep working exactly as before (frame replaces
   * the top texture, no `rest` involved).
   */
  overlay?: boolean;
  /**
   * The rest image's own frame name, resolved through the same category
   * search as `frames` (`findAtlasClip`'s `restRect`) — a normal frame in the
   * same `buildings-anim`/`wasted-buildings-anim` pages, same trimmed/
   * sourceSize conventions. Only meaningful when `overlay` is true.
   */
  rest?: string;
  /**
   * A billboard clip's per-orientation rest frame names (one clip covers
   * every camera rotation, `orientation: "*"`) — keyed by `TileOrientation`.
   * Not present in the currently vendored atlas (no billboard clip ships one
   * yet); `rest` above is what every clip that exists today uses.
   */
  rest_by_camera?: Record<string, string>;
  /** True for a clip every tile must play on the one global clock (a wind-sway clip), so a gust stays continuous across tiles. */
  shared_clock?: boolean;
  /**
   * Gust-wave metadata of a sway clip: the art is rendered so a tree's phase is `frame / N - s / wavelength` (s = position along screen-right in
   * render units), so a tile in map column k must show frame `(g - k * frames_per_column) mod N`. Read it through `swayFramesPerColumn`.
   */
  sway?: { wavelength: number; frames_per_column: number };
  /**
   * Which of its pass's two loops this clip is (3D_assets README "Two loops: ambient and action"). Absent on a pass with one
   * clip. `"ambient"`: the pass's ordinary clip (trees, smoke), named after the static image, its action clip named in `action`.
   * `"action"`: the action parts only (`<static>_action`, frames `<static>_action_fNN`), drawn over the ambient frame on its own
   * clock, over the same `rest`; `ambient` names its ambient clip, or is null when the pass has none.
   */
  loop?: 'ambient' | 'action';
  /** An ambient clip's action clip name (`<static>_action`). */
  action?: string;
  /** An action clip's ambient clip name, or null when the pass's only animated parts are action parts. */
  ambient?: string | null;
}

/** The clip's `sway.frames_per_column` when it is a non-negative integer, else 0 (no per-column offset: a malformed `sway` is ignored). */
export function swayFramesPerColumn(clip: Pick<AtlasClip, 'sway'>): number {
  const n = (clip.sway as { frames_per_column?: unknown } | undefined)?.frames_per_column;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * A sway clip's period in frames: `round(frames_per_column * wavelength / 1.5)` (16 for frames_per_column 4, wavelength 6). Returns it only when it is a
 * positive integer, else 0 (no period known: the caller treats the whole clip as one period).
 */
export function swayPeriodFrames(clip: Pick<AtlasClip, 'sway'>): number {
  const sway = clip.sway as { wavelength?: unknown; frames_per_column?: unknown } | undefined;
  const w = sway?.wavelength;
  const f = sway?.frames_per_column;
  if (typeof w !== 'number' || typeof f !== 'number' || !Number.isFinite(w) || !Number.isFinite(f)) return 0;
  const p = Math.round((f * w) / 1.5);
  return Number.isInteger(p) && p > 0 ? p : 0;
}

// Exported (only) so atlas.test.ts can build synthetic manifests for the
// pack-fallback tests (see pagesForIndex/findFrameIn/findClipIn below) —
// real pack pages aren't vendored yet.
export interface AtlasManifest {
  frames: Record<
    string,
    {
      frame: { x: number; y: number; w: number; h: number };
      rotated: boolean;
      trimmed: boolean;
      spriteSourceSize: { x: number; y: number; w: number; h: number };
      sourceSize: { w: number; h: number };
      bjarnoy?: AtlasFrameMeta;
    }
  >;
  meta: {
    image: string;
    size: { w: number; h: number };
    scale: string;
    bjarnoy?: {
      atlasVersion: number;
      category: string;
      sourceHash: string;
      tile: { w: number; h: number; topFaceY: number; topFaceH: number };
      /** See `AtlasAliasEntry`'s own doc comment — keyed by the alias frame's own name. */
      aliases?: Record<string, AtlasAliasEntry>;
    };
  };
  animations?: Record<string, string[]>;
  clips?: Record<string, AtlasClip>;
}

// The manifests themselves are fetched lazily (see atlasManifests.ts) — only
// their URLs are globbed, so page discovery works before anything is loaded.
// Atlas pages live in the VanDooProject/bg_assets_hextile submodule's own
// atlas/ directory, alongside (not replacing) the individual hextiles/
// PNGs buildingArt.ts still uses (see textures.ts's module doc comment).
// Globbing the (handful of) page files themselves
// for URL discovery is a different thing from the per-tile-PNG glob this
// atlas replaces: there are a few pages per category rather than one file
// per tile/orientation/level, and the page count isn't fixed (rectpack
// decides it), so discovering pages by filename is simpler than importing
// each one by a name that can change as the art set grows.
const ATLAS_WEBP = import.meta.glob(
  ['../../../vendor/bg_assets_hextile/atlas/*.webp', '../../../vendor/bg_assets_hextile/atlas-snow/*.webp'],
  { eager: true, import: 'default' },
) as Record<string, string>;

/**
 * The "family packs" a category can additionally ship as — `<pack>-<category>`
 * pages (e.g. `wasted-terrain-0.webp`) alongside the plain, always-loaded
 * core category (`terrain`) — see `scripts/build_atlas.py` in
 * VanDooProject/3D_assets and `loadAtlasPackCategory`/`loadPackAtlases`
 * (textures.ts) for why: a pack's art is only needed once the matching part
 * of the world is revealed (wasted islands; frozen isles later), so it's
 * kept out of the always-loaded core pages instead of bloating them. The
 * currently vendored atlas has no pack pages at all yet — every lookup below
 * degrades gracefully to "not found" for a pack, same as for any other
 * missing category.
 */
export const ATLAS_PACKS = ['wasted', 'frozen', 'peak'] as const;
export type AtlasPack = (typeof ATLAS_PACKS)[number];

// Exported (only) so atlas.test.ts can build a synthetic index for
// pagesForIndex/findFrameIn/findClipIn without touching the real
// vendored atlas.
export interface AtlasPageIndex {
  json: Record<string, AtlasManifest>;
  webp: Record<string, string>;
}

/** `json` is the live manifest store: it only holds the manifests fetched so far, of the active asset pack (assetPack.ts). */
const REAL_INDEX: AtlasPageIndex = { json: MANIFESTS, webp: ATLAS_WEBP };

/**
 * `pagesForIndex` and `categorySearchOrder` over the live index, per category. Every art lookup runs through both
 * (`findAtlasFrame`, and `findAtlasClip` once per frame of the clip), and each scan walks every manifest fetched so far
 * (300+ once a page has fetched them all). Uncached, a docs page spent most of every render in them, and the tech tree
 * page renders again after every manifest batch: its main thread stayed busy for seconds after load
 * (docs/tech/performance.md, "Atlas lookups on the docs pages"). Invalidation: `MANIFESTS` only changes together with an
 * `atlasManifestVersion` bump (atlasManifests.ts), so a new version clears both maps.
 */
const liveIndexMemo = {
  version: -1,
  pages: new Map<string, readonly PageInput[]>(),
  searchOrder: new Map<string, readonly string[]>(),
};

function liveIndexCache(): typeof liveIndexMemo {
  const version = atlasManifestVersion.value;
  if (liveIndexMemo.version !== version) {
    liveIndexMemo.version = version;
    liveIndexMemo.pages.clear();
    liveIndexMemo.searchOrder.clear();
  }
  return liveIndexMemo;
}

// Exported (only) so atlas.test.ts can check page discovery — in particular
// that `match[1]` is compared for exact equality, so `pagesForIndex(idx,
// 'terrain')` never picks up a `wasted-terrain-0.json` page — against
// synthetic manifests, without needing real pack pages vendored (the
// checked-in atlas doesn't ship any yet). The live index's answer is cached
// (`liveIndexMemo`), so the list is shared: callers must not change it.
export function pagesForIndex(index: AtlasPageIndex, category: string): readonly PageInput[] {
  if (index !== REAL_INDEX) return scanPages(index, category);
  const { pages } = liveIndexCache();
  let found = pages.get(category);
  if (!found) pages.set(category, (found = scanPages(index, category)));
  return found;
}

function scanPages(index: AtlasPageIndex, category: string): PageInput[] {
  const pages: PageInput[] = [];
  for (const [path, manifest] of Object.entries(index.json)) {
    const match = PAGE_NAME_RE.exec(path);
    if (!match || match[1] !== category) continue;
    const webpPath = path.slice(0, -'.json'.length) + '.webp';
    const webpUrl = index.webp[webpPath];
    if (!webpUrl) {
      throw new Error(`atlas.ts: manifest "${path}" has no matching .webp page`);
    }
    pages.push({ page: Number(match[2]), manifest, webpUrl });
  }
  pages.sort((a, b) => a.page - b.page);
  return pages;
}

/**
 * The load unit of the animation atlases: one family in one orientation, optionally at one art level (`forest_taiga/SE`,
 * `lumberjack_birch/E/4`). A unit without a level stands for every level of its family and orientation. A billboard clip (one
 * clip for every camera rotation, `orientation: "*"`) is the unit `family/*`; its pages belong to every unit of that family.
 */
export function animUnit(family: string, orientation: string, level?: number): string {
  return level === undefined ? `${family}/${orientation}` : `${family}/${orientation}/${level}`;
}

/** The parts of an `animUnit` string. */
export function parseAnimUnit(unit: string): { family: string; orientation: string; level?: number } {
  const [family, orientation, level] = unit.split('/');
  return level === undefined ? { family, orientation } : { family, orientation, level: Number(level) };
}

/**
 * Which pages of `category` carry the clips of each unit (`animUnit`), built from the pages' `clips` blocks. Every unit's list also holds the
 * pages of its family's `family/*` unit, so a lookup is one `get`. A clip's frames and its rest image are on one page, except
 * an action clip's shared rest image, which sits with its ambient clip on another page of the same unit (3D_assets README "Two loops").
 */
export function animUnitPagesIn(index: AtlasPageIndex, category: string): Map<string, number[]> {
  const sets = new Map<string, Set<number>>();
  for (const { page, manifest } of pagesForIndex(index, category)) {
    for (const clip of Object.values(manifest.clips ?? {})) {
      const key = animUnit(clip.family, clip.orientation);
      let set = sets.get(key);
      if (!set) sets.set(key, (set = new Set()));
      set.add(page);
    }
  }
  const out = new Map<string, number[]>();
  for (const [key, set] of sets) {
    const star = sets.get(animUnit(key.slice(0, key.lastIndexOf('/')), '*'));
    out.set(key, [...new Set([...set, ...(star ?? [])])].sort((a, b) => a - b));
  }
  return out;
}

/**
 * The pages a unit needs, from a manifest scan (`animUnitPagesIn`, which does not know levels - the level part of the unit is ignored): its own
 * `family/orientation` entry, else (a unit with no clip of its own) its family's `family/*` entry, else none.
 */
export function pagesOfAnimUnit(units: ReadonlyMap<string, number[]>, unit: string): number[] {
  const { family, orientation } = parseAnimUnit(unit);
  return units.get(animUnit(family, orientation)) ?? units.get(animUnit(family, '*')) ?? [];
}

const animUnitPagesCache = new Map<string, Map<string, number[]>>();

/** `animUnitPagesIn` over the real atlas, built once per category after its manifests are in. */
export async function animUnitPages(category: string): Promise<Map<string, number[]>> {
  await loadAtlasManifests(category);
  let units = animUnitPagesCache.get(category);
  if (!units) animUnitPagesCache.set(category, (units = animUnitPagesIn(REAL_INDEX, category)));
  return units;
}

/**
 * `buildings-static` (and `${pack}-buildings-static`) is split across two
 * categories on the newer atlas: `buildings-level1` carries every levelless
 * building frame (shared bases, levelless tops) plus every `_level001*`
 * frame, `buildings-static` keeps the rest (`_level000*`, `_level002*`+) —
 * see `textures.ts`'s `requestStaticFamilies`. Any lookup
 * of a "building static" frame by category (`findAtlasFrame`,
 * `buildingArt.ts`) has to search both, `buildings-level1` first (it's
 * loaded first — see `HexMapRenderer`'s staged merge), one place doing that
 * so it isn't sprinkled as ad hoc string lists at each call site. The older,
 * currently vendored atlas ships no `buildings-level1` pages at all, so this
 * is a harmless no-op there — `pagesForIndex` simply finds nothing for it.
 */
function withBuildingLevel1(category: string): readonly string[] {
  if (!category.endsWith('buildings-static')) return [category];
  const prefix = category.slice(0, -'buildings-static'.length);
  return [`${prefix}buildings-level1`, category];
}

/**
 * The categories `findAtlasFrame`/`findAtlasClip` search, in order: the
 * plain core category first, then every pack's variant of it
 * (`${pack}-${category}`) — each of those further expanded to also search
 * its `buildings-level1` counterpart first (see `withBuildingLevel1`). A
 * category with no pack variant at all (e.g. `showcase`, which isn't split
 * by pack) simply never matches those extra entries — harmless, not an
 * error.
 */
// Exported (only) so atlas.test.ts can check the search order directly.
export function categorySearchOrder(category: string, index: AtlasPageIndex = REAL_INDEX): readonly string[] {
  if (index !== REAL_INDEX) return searchOrderIn(index, category);
  const { searchOrder } = liveIndexCache();
  let order = searchOrder.get(category);
  if (!order) searchOrder.set(category, (order = searchOrderIn(index, category)));
  return order;
}

function searchOrderIn(index: AtlasPageIndex, category: string): readonly string[] {
  const order = [category, ...ATLAS_PACKS.map((pack) => `${pack}-${category}`)];
  if (category === 'showcase') {
    // The showcase atlas is split into `showcase` plus one `<group>-showcase`
    // category per group (wasted, frozen, camps, bog, ...) — and new groups
    // appear without ATLAS_PACKS knowing them (they are not map packs), so
    // search whatever showcase categories exist, in sorted order.
    const groups = new Set(order.slice(1));
    for (const path of Object.keys(index.json)) {
      const cat = PAGE_NAME_RE.exec(path)?.[1];
      if (cat?.endsWith('-showcase')) groups.add(cat);
    }
    return ['showcase', ...[...groups].sort()];
  }
  return order.flatMap(withBuildingLevel1);
}

export interface LoadedAtlas {
  /** Every frame's live texture, keyed by frame name (e.g. `storagebuilding_E_level002`). */
  textures: Record<string, Texture>;
  /** Every frame's `family`/`layer`, keyed the same way — lost by `Spritesheet.parse()`, so kept alongside it. */
  frameMeta: Record<string, AtlasFrameMeta>;
  /** Every animated clip this category's pages carry, keyed by clip name. Empty outside `buildings-anim`. */
  clips: Record<string, AtlasClip>;
}

/**
 * One frame's pixel rect on its atlas page, for CSS-sprite rendering
 * outside Pixi (HTML overlays: docs, tooltips, build previews).
 * `spriteSourceSize`/`sourceSize` are the same trim-offset fields Pixi's
 * `Spritesheet` uses to place a trimmed texture back onto its full canvas —
 * carried here too so a caller compositing two separately-trimmed layers
 * (e.g. a building's static base plus an animated top layer — see
 * `AnimatedBuildingSprite.vue`) can position each within a shared
 * `sourceSize`-sized box instead of assuming every frame fills its own box.
 * Sizes and offsets are page px divided by the page's `meta.scale`, the
 * units Pixi gives the same frame (see `frameRectOf`): a split tile's
 * canvas is 200x300 at any pack scale, while a showcase render's is
 * 400x600 on a 1x pack and 200x300 on a 2x one, so showcase art is placed
 * relative to its own `sourceSize`.
 */
export interface AtlasFrameRect {
  webpUrl: string;
  frame: { x: number; y: number; w: number; h: number };
  pageSize: { w: number; h: number };
  /** The untrimmed source canvas this frame was cut from (e.g. 200x300 for a split tile, 400x600 for a showcase render on a 1x pack) — see `spriteSourceSize`. */
  sourceSize: { w: number; h: number };
  /** Where the (trimmed) `frame` rect sits inside `sourceSize` — a trimmed frame's opaque pixels don't start at the source's own origin. */
  spriteSourceSize: { x: number; y: number; w: number; h: number };
}

/**
 * A page's frame as an `AtlasFrameRect`. A page packed from a higher-resolution render tree (3D_assets README
 * "Higher-resolution trees": `meta.scale` "2", a 400x600 tile canvas) keeps its rects in page px; like Pixi's
 * `Spritesheet`, this divides them by `meta.scale`, so an HTML consumer places split art in the same 1x px at any pack
 * scale. A 2x tree's showcase renders stay 400x600 px on `meta.scale` 2 pages, so they come out 200x300.
 */
function frameRectOf(webpUrl: string, manifest: AtlasManifest, frame: AtlasManifest['frames'][string]): AtlasFrameRect {
  const scale = Number(manifest.meta.scale);
  const size = ({ w, h }: { w: number; h: number }) => ({ w: w / scale, h: h / scale });
  const rect = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({ x: x / scale, y: y / scale, ...size({ w, h }) });
  return {
    webpUrl,
    frame: rect(frame.frame),
    pageSize: size(manifest.meta.size),
    spriteSourceSize: rect(frame.spriteSourceSize),
    sourceSize: size(frame.sourceSize),
  };
}

// Manifests are fetched lazily (see atlasManifests.ts) and webp URLs are
// resolved at import time, so once a category's manifests are in, an HTML consumer that only needs a
// frame's pixel rect for CSS sprite rendering — not a live Pixi Texture —
// can look it up synchronously, with no Assets.load/Spritesheet.parse cost.
// Exported (only) so atlas.test.ts can verify the core-then-pack fallback
// against synthetic manifests without needing real pack pages vendored.
export function findFrameIn(index: AtlasPageIndex, category: string, name: string): AtlasFrameRect | undefined {
  // Manifests are fetched lazily: reading the version makes a computed/
  // template that calls this re-run once more manifests have arrived.
  void atlasManifestVersion.value;
  for (const cat of categorySearchOrder(category, index)) {
    for (const { manifest, webpUrl } of pagesForIndex(index, cat)) {
      const frame = manifest.frames[name];
      if (frame) return frameRectOf(webpUrl, manifest, frame);
      // Not a real frame on this page — but this page's own manifest may
      // declare it as an alias of a frame packed elsewhere (see
      // `AtlasAliasEntry`). Resolved by a fresh `findFrameIn` against the
      // alias's own category (never `cat` again — an alias always points at
      // a *different*, already-loaded category, terrain today), so a target
      // category with its own pack fallback still works. A target that
      // doesn't resolve either (a bad/missing alias) simply falls through to
      // "not found", same as any other unresolved frame.
      const alias = manifest.meta.bjarnoy?.aliases?.[name];
      if (alias) {
        const resolved = findFrameIn(index, alias.category, alias.frame);
        if (resolved) return resolved;
      }
    }
  }
  return undefined;
}

/** A frame found by name prefix: its pixel rect plus its `bjarnoy` per-frame meta (when the page carries one). */
export interface AtlasFrameWithMeta {
  name: string;
  rect: AtlasFrameRect;
  meta?: AtlasFrameMeta;
}

/**
 * Every frame of `category` (searched like `findFrameIn`: core first, then each pack) whose name starts with `prefix`, in page order.
 * A name already found on an earlier page of the search is not listed again, so a pack cannot shadow the core.
 */
export function findFramesByPrefixIn(index: AtlasPageIndex, category: string, prefix: string): AtlasFrameWithMeta[] {
  // See findFrameIn: re-runs a computed once more manifests have arrived.
  void atlasManifestVersion.value;
  const out: AtlasFrameWithMeta[] = [];
  const seen = new Set<string>();
  for (const cat of categorySearchOrder(category, index)) {
    for (const { manifest, webpUrl } of pagesForIndex(index, cat)) {
      for (const [name, frame] of Object.entries(manifest.frames)) {
        if (!name.startsWith(prefix) || seen.has(name)) continue;
        seen.add(name);
        out.push({ name, meta: frame.bjarnoy, rect: frameRectOf(webpUrl, manifest, frame) });
      }
    }
  }
  return out;
}

/** `findFramesByPrefixIn` over the real atlas. */
export function findAtlasFramesByPrefix(category: string, prefix: string): AtlasFrameWithMeta[] {
  return findFramesByPrefixIn(REAL_INDEX, category, prefix);
}

/** Searches the core `category` first, then `${pack}-${category}` for every `AtlasPack` (see `categorySearchOrder`) — so a caller (docs pages, tooltips, HTML overlays) keeps working unchanged once wasted/frozen art moves into pack pages. */
export function findAtlasFrame(category: string, name: string): AtlasFrameRect | undefined {
  return findFrameIn(REAL_INDEX, category, name);
}

/**
 * A `buildings-anim` clip's metadata plus its frames already resolved to
 * `AtlasFrameRect`s (via `findAtlasFrame` on the same category), for a
 * caller that wants to cycle through them without re-looking-up each name.
 * Synchronous for the same reason `findAtlasFrame` is — manifests are
 * already fetched, so no `Assets.load`/`Spritesheet.parse` is needed just
 * to read pixel geometry.
 */
// Exported (only) so atlas.test.ts can verify the same fallback for clips.
export function findClipIn(
  index: AtlasPageIndex,
  category: string,
  name: string,
  // Only meaningful for a (not yet vendored) billboard clip's
  // `rest_by_camera` — every clip in the currently vendored atlas resolves
  // its rest through the plain `rest` field regardless of this.
  orientation?: string,
): (AtlasClip & { frameRects: AtlasFrameRect[]; restRect?: AtlasFrameRect }) | undefined {
  void atlasManifestVersion.value; // See findFrameIn.
  for (const cat of categorySearchOrder(category, index)) {
    for (const { manifest } of pagesForIndex(index, cat)) {
      const clip = manifest.clips?.[name];
      if (!clip) continue;
      // Resolved against the same category the clip's own page was found in
      // (`cat`, not the original `category`) — a pack clip's frames live on
      // pack pages too, and findFrameIn would otherwise search from the core
      // category's own order (itself, then every pack) rather than from
      // where this clip actually was.
      const frameRects = clip.frames
        .map((frameName) => findFrameIn(index, cat, frameName))
        .filter((f): f is AtlasFrameRect => f !== undefined);
      const restName = (orientation && clip.rest_by_camera?.[orientation]) ?? clip.rest;
      const restRect = restName ? findFrameIn(index, cat, restName) : undefined;
      return { ...clip, frameRects, restRect };
    }
  }
  return undefined;
}

/** Searches the core `category` first, then `${pack}-${category}` for every `AtlasPack` (see `categorySearchOrder`) — same fallback as `findAtlasFrame`. `orientation` only matters for a billboard clip's `rest_by_camera` (see `findClipIn`). */
export function findAtlasClip(
  category: string,
  name: string,
  orientation?: string,
): (AtlasClip & { frameRects: AtlasFrameRect[]; restRect?: AtlasFrameRect }) | undefined {
  return findClipIn(REAL_INDEX, category, name, orientation);
}

/** The CSS `background-*` properties that render one `AtlasFrameRect` as a same-aspect-ratio element — shared by `AtlasSprite.vue` and anything laying out raw frames itself (e.g. the wasted-lands island), so the sprite math exists in exactly one place. */
export interface AtlasBackgroundStyle {
  aspectRatio: string;
  backgroundImage: string;
  backgroundRepeat: string;
  backgroundSize: string;
  backgroundPosition: string;
  // Vue's `CSSProperties` requires an index signature for custom properties
  // (`--foo`) — this object is never given any, but the type has to admit
  // the possibility to satisfy `StyleValue` at both call sites (`:style`
  // bindings in AtlasSprite.vue and the wasted-lands island).
  [key: `--${string}`]: string | undefined;
}

export function atlasBackgroundStyle(rect: AtlasFrameRect): AtlasBackgroundStyle {
  const { webpUrl, frame, pageSize } = rect;
  const bgWidthPct = (pageSize.w / frame.w) * 100;
  const bgHeightPct = (pageSize.h / frame.h) * 100;
  const posXPct = pageSize.w === frame.w ? 0 : (frame.x / (pageSize.w - frame.w)) * 100;
  const posYPct = pageSize.h === frame.h ? 0 : (frame.y / (pageSize.h - frame.h)) * 100;
  return {
    aspectRatio: `${frame.w} / ${frame.h}`,
    backgroundImage: `url(${webpUrl})`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${bgWidthPct}% ${bgHeightPct}%`,
    backgroundPosition: `${posXPct}% ${posYPct}%`,
  };
}

const cache = new Map<string, Promise<LoadedAtlas>>();

// A rejected load must not stay cached: the map's "Retry" would otherwise
// replay the same failed promise instead of fetching again. Only evicts if
// the slot still holds *this* promise (an unload + reload may have replaced it).
function evictOnReject(key: string, promise: Promise<LoadedAtlas>): void {
  promise.catch(() => {
    if (cache.get(key) === promise) cache.delete(key);
  });
}

/**
 * Called after each page of a category finishes loading — `loaded` counts
 * from 1, `total` is the category's page count known up front (`pages.length`,
 * fixed before the loop starts) — a best-effort progress signal for
 * HexMapRenderer's loading state (see `MapLoadState.progress`/`pages`).
 * `loaded` never decreases and reaches `total` exactly once per page. When
 * the pages are fetched in parallel (no `onPartial`, see `loadPages`) a page
 * counts as soon as its download finished, in completion order; otherwise
 * pages are counted in page order.
 */
export type AtlasPageProgress = (loaded: number, total: number) => void;

type PageInput = { page: number; manifest: AtlasManifest; webpUrl: string };

/** One page, loaded and parsed: what `parsePage` caches. */
interface ParsedPage {
  textures: Record<string, Texture>;
  frameMeta: Record<string, AtlasFrameMeta>;
  clips: Record<string, AtlasClip>;
  aliases: Record<string, AtlasAliasEntry>;
}

/**
 * Every page loaded so far, by its webp URL, so a page requested on its own (`loadAtlasPages`) and later as part of its whole category
 * (`loadAtlasCategory`) is downloaded, decoded and parsed once. Dropped by `unloadAtlasCategory`.
 */
const pageCache = new Map<string, Promise<ParsedPage>>();

function parsePage({ manifest, webpUrl }: PageInput): Promise<ParsedPage> {
  const cached = pageCache.get(webpUrl);
  if (cached) return cached;
  const promise = (async (): Promise<ParsedPage> => {
    const pageTexture = await Assets.load<Texture>(webpUrl);
    enableAtlasMipmaps(pageTexture.source);
    const sheet = new Spritesheet(pageTexture, manifest);
    await sheet.parse();
    const frameMeta: Record<string, AtlasFrameMeta> = {};
    for (const [name, frame] of Object.entries(manifest.frames)) {
      if (frame.bjarnoy) frameMeta[name] = frame.bjarnoy;
    }
    return {
      textures: sheet.textures,
      frameMeta,
      clips: manifest.clips ?? {},
      aliases: manifest.meta.bjarnoy?.aliases ?? {},
    };
  })();
  pageCache.set(webpUrl, promise);
  promise.catch(() => {
    if (pageCache.get(webpUrl) === promise) pageCache.delete(webpUrl);
  });
  return promise;
}

/**
 * Copies each alias's target texture (from its own category, loading it if
 * need be) into `textures`/`frameMeta`. See `loadPages`.
 */
export async function resolveAliases(
  aliases: Record<string, AtlasAliasEntry>,
  textures: Record<string, Texture>,
  frameMeta: Record<string, AtlasFrameMeta>,
): Promise<void> {
  for (const [name, alias] of Object.entries(aliases)) {
    try {
      const target = await loadAtlasCategory(alias.category);
      const texture = target.textures[alias.frame];
      if (!texture) {
        console.warn(`atlas.ts: alias "${name}" points at unknown frame "${alias.frame}" in category "${alias.category}"`);
        continue;
      }
      textures[name] = texture;
      frameMeta[name] = { family: alias.family, layer: alias.layer };
    } catch (err) {
      console.warn(`atlas.ts: alias "${name}" points at unavailable category "${alias.category}"`, err);
    }
  }
}

/**
 * Loads and parses every page already discovered for one category (see
 * `pagesFor`), merging them into a single frame/clip lookup. Shared by
 * `loadAtlasCategory`/`loadAtlasPackCategory`/`loadOptionalAtlasCategory` —
 * the only difference between them is what happens when `pages` is empty.
 *
 * A page's own `meta.bjarnoy.aliases` (see `AtlasAliasEntry`) each just copy
 * an already-loaded frame's live `Texture` across from its target category
 * (loading that category too, via `loadAtlasCategory`, if it somehow isn't
 * resident yet; terrain — the only target today — always is by the time a
 * building category's aliases are read). A target that doesn't resolve
 * (missing category or frame — a bad/stale alias) just warns and drops that
 * one alias, same graceful-degradation contract as every other lookup here.
 *
 * `onPartial`, when given, is called after every page except the last with
 * a snapshot of everything loaded so far (aliases of the loaded pages
 * resolved, same as the final result) — pages arrive in priority order, so a
 * consumer can start drawing the early art before the rest has downloaded.
 * Each snapshot has its own record objects (later pages never mutate it).
 */
async function loadPages(
  pages: readonly PageInput[],
  onPage?: AtlasPageProgress,
  onPartial?: (partial: LoadedAtlas) => void,
): Promise<LoadedAtlas> {
  const textures: Record<string, Texture> = {};
  const frameMeta: Record<string, AtlasFrameMeta> = {};
  const clips: Record<string, AtlasClip> = {};
  const aliases: Record<string, AtlasAliasEntry> = {};

  // Without `onPartial` nothing is drawn until every page is in, so the
  // pages are fetched and decoded all at once rather than one after another:
  // one at a time, the category costs the sum of every page's round trip and
  // decode (the terrain atlas's six pages took 7-10 s on a busy 4-core
  // machine, with the landing page's "Loading map" overlay and the guided
  // pointer waiting on all of it), where at once it costs about the slowest
  // page. With `onPartial` the pages stay one at a time, so the first page's
  // bytes are not shared with the rest and its art shows as early as it can.
  // Each early start gets a no-op catch so a page that fails while an earlier
  // one is still awaited is not reported as an unhandled rejection; the
  // failure still surfaces when the loop reaches that page.
  // In the parallel case progress is counted as each page finishes loading
  // (completion order), so a page that finished early is not held back by an
  // earlier, slower one; in the sequential case it is counted per parsed page.
  let loaded = 0;
  const prefetched = onPartial
    ? null
    : pages.map((page) => {
        const load = parsePage(page);
        load.then(
          () => onPage?.(++loaded, pages.length),
          () => {},
        );
        return load;
      });

  for (const [i, page] of pages.entries()) {
    const parsed = await (prefetched ? prefetched[i] : parsePage(page));
    Object.assign(textures, parsed.textures);
    Object.assign(frameMeta, parsed.frameMeta);
    Object.assign(clips, parsed.clips);
    Object.assign(aliases, parsed.aliases);
    if (!prefetched) onPage?.(++loaded, pages.length);

    if (onPartial && loaded < pages.length) {
      const snapshot: LoadedAtlas = { textures: { ...textures }, frameMeta: { ...frameMeta }, clips: { ...clips } };
      await resolveAliases(aliases, snapshot.textures, snapshot.frameMeta);
      try {
        onPartial(snapshot);
      } catch (err) {
        console.warn('atlas.ts: onPartial callback threw', err);
      }
    }
  }

  await resolveAliases(aliases, textures, frameMeta);
  return { textures, frameMeta, clips };
}

/**
 * Turns on GPU mipmaps for an atlas page, before its first upload. Zoomed out, a tile is drawn at a third of its art size
 * or less: without mipmaps every screen pixel samples a sparse grid of texels (aliasing, and a fill cost of reading the
 * full-size page — 20 ms against 8.5 ms GPU per frame at zoom 0.38 on the 2026-12-12 test machine). The atlas build leaves
 * an 8 px gutter between cells and grows base cells by 4 px, so mip levels down to 2–3 neither leak a neighbour cell
 * nor open seams between tiles (`3D_assets` `build_atlas.py`). Costs a third more GPU memory per page.
 */
export function enableAtlasMipmaps(source: Pick<TextureSource, 'autoGenerateMipmaps' | 'mipmapFilter'>): void {
  source.autoGenerateMipmaps = true;
  source.mipmapFilter = 'linear';
}

/**
 * The category's loaded pages. Only meaningful once its manifests are in (`loadAtlasManifests`). Exported (only) so
 * atlas.test.ts can check that the live index's scan is reused (`liveIndexMemo`).
 */
export function pagesFor(category: string): readonly PageInput[] {
  return pagesForIndex(REAL_INDEX, category);
}

function loadCategoryOrEmpty(
  key: string,
  onPage?: AtlasPageProgress,
  onPartial?: (partial: LoadedAtlas) => void,
): Promise<LoadedAtlas> {
  const cached = cache.get(key);
  if (cached) return cached;

  const promise = (async () => {
    await loadAtlasManifests(key);
    const pages = pagesFor(key);
    if (pages.length === 0) {
      return { textures: {}, frameMeta: {}, clips: {} };
    }
    return loadPages(pages, onPage, onPartial);
  })();

  cache.set(key, promise);
  evictOnReject(key, promise);
  return promise;
}

let resolveBuildingStaticLoaded: () => void = () => {};
/**
 * Resolves once the map's own building art is in: the first static family request of the map has loaded (`notifyBuildingArtLoaded`), or
 * `buildings-static` has been loaded whole via `loadAtlasCategory` (the docs pages) — what `startBackgroundAtlasLoad` waits for.
 */
const buildingStaticLoaded = new Promise<void>((resolve) => {
  resolveBuildingStaticLoaded = resolve;
});

/** The map's first static family request (`textures.ts`' `requestStaticFamilies`) has all its pages: the background warm-up may start. */
export function notifyBuildingArtLoaded(): void {
  resolveBuildingStaticLoaded();
}

/**
 * Loads and parses every page of one atlas category, merging them into a
 * single frame/clip lookup. Throws if the category has no vendored pages at
 * all — for a core category (`terrain`, `buildings-static`, ...) that's a
 * real error, unlike a pack category (see `loadAtlasPackCategory`).
 *
 * `onPage`/`onPartial` (see `loadPages`), when given, are only actually
 * invoked the first time this category is loaded — a later call while the
 * category is already cached (in flight or resolved) returns the same
 * `Promise` without replaying progress, same as it returns the same
 * `LoadedAtlas` without replaying the page loads themselves.
 */
export function loadAtlasCategory(
  category: string,
  onPage?: AtlasPageProgress,
  onPartial?: (partial: LoadedAtlas) => void,
): Promise<LoadedAtlas> {
  const cached = cache.get(category);
  if (cached) return cached;

  const promise = (async () => {
    await loadAtlasManifests(category);
    const pages = pagesFor(category);
    if (pages.length === 0) {
      throw new Error(`atlas.ts: no vendored pages found for atlas category "${category}"`);
    }
    return loadPages(pages, onPage, onPartial);
  })();

  cache.set(category, promise);
  evictOnReject(category, promise);
  if (category === 'buildings-static') void promise.then(resolveBuildingStaticLoaded, () => {});
  return promise;
}

/**
 * Loads just the given pages (by number) of one category, for the animation atlases that load page by page as the map needs their
 * clips (`animUnitPages`). Not cached as a category: a page is cached on its own (`pageCache`), so a later `loadAtlasCategory`
 * reuses it and `unloadAtlasCategory` releases it. Pages the category doesn't have are skipped.
 */
export async function loadAtlasPages(category: string, pages: readonly number[]): Promise<LoadedAtlas> {
  await loadAtlasManifestPages(category, pages);
  const wanted = new Set(pages);
  return loadPages(pagesFor(category).filter((p) => wanted.has(p.page)));
}

/**
 * Frees the decoded GPU textures of the given pages of `category` (loaded via `loadAtlasPages`) and forgets them, so a later
 * `loadAtlasPages` loads them again. The caller drops its own references (and every sprite showing them) first. Pages that are not
 * loaded are skipped; never throws.
 */
export async function unloadAtlasPages(category: string, pages: readonly number[]): Promise<void> {
  const wanted = new Set(pages);
  await unloadPages(pagesFor(category).filter((p) => wanted.has(p.page)).map((p) => p.webpUrl));
}

/** Frees the decoded GPU textures of the pages at `urls` that are loaded (waiting for one still loading) and forgets them. Never throws. */
async function unloadPages(urls: readonly string[]): Promise<void> {
  const loaded = urls.filter((url) => pageCache.has(url));
  if (loaded.length === 0) return;
  await Promise.allSettled(loaded.map((url) => pageCache.get(url)));
  for (const url of loaded) pageCache.delete(url);
  try {
    await Assets.unload(loaded);
  } catch (err) {
    console.warn('atlas.ts: failed to unload atlas pages', err);
  }
}

/**
 * Loads `${pack}-${category}` (e.g. `wasted-terrain`), for a category that
 * is only needed once its pack is revealed (see `ATLAS_PACKS`'s own doc
 * comment). Unlike `loadAtlasCategory`, no pages at all is not an error: the
 * currently vendored atlas ships no pack pages yet, and a pack whose art
 * simply hasn't been split out (or has none for this particular category,
 * e.g. a pack with no buildings of its own) should degrade to "nothing to
 * draw" rather than fail the whole load.
 */
export function loadAtlasPackCategory(
  pack: AtlasPack,
  category: string,
  onPartial?: (partial: LoadedAtlas) => void,
): Promise<LoadedAtlas> {
  return loadCategoryOrEmpty(`${pack}-${category}`, undefined, onPartial);
}

/**
 * Loads a *core* (non-pack) category that may not exist at all yet — same
 * empty-if-missing degradation as `loadAtlasPackCategory`, but for a plain
 * category name rather than a `${pack}-${category}` one. `onPage` is only
 * invoked on the first (uncached) load, as in `loadAtlasCategory`. Used for
 * `buildings-level1` (see `textures.ts`'s `loadLevel1Atlases`): the older
 * atlas has no such category at all (every building frame still lives in
 * `buildings-static`), which must degrade to "nothing to draw yet" rather
 * than the hard failure `loadAtlasCategory` gives a genuinely-missing core
 * category.
 */
export function loadOptionalAtlasCategory(category: string, onPage?: AtlasPageProgress): Promise<LoadedAtlas> {
  return loadCategoryOrEmpty(category, onPage);
}

/**
 * Frees a loaded category's decoded GPU textures and drops it from the
 * internal `cache`, so a later `loadAtlasCategory`/`loadAtlasPackCategory`
 * call reloads and re-decodes it from scratch instead of replaying the same
 * (now-destroyed) `Promise`. Used by `textures.ts`'s anim-atlas loaders when
 * animations are turned off: dropping JS references to a `LoadedAtlas`
 * alone would still leave its pages' decoded pixels resident on the GPU —
 * only `Assets.unload` on the page's own URL actually releases that.
 *
 * Never throws, and a caller never needs to track which categories are
 * actually resident to safely call this: a category that was never loaded,
 * never resolved, or has no vendored pages at all (see
 * `loadAtlasPackCategory`'s "no pages" case) is simply a no-op.
 */
export async function unloadAtlasCategory(category: string): Promise<void> {
  const cached = cache.get(category);
  cache.delete(category);
  if (cached) {
    try {
      await cached;
    } catch {
      // Never resolved - nothing of the category's own load is on the GPU.
    }
  }

  // Only what is actually loaded: a category loaded page by page (`loadAtlasPages`) holds just some of its pages.
  await unloadPages(pagesFor(category).map((p) => p.webpUrl));
}

/**
 * Forgets every loaded category, so the next load of each builds it from the pages the active asset pack has for it (assetPack.ts). The
 * pages themselves stay loaded: art drawn from them keeps its textures until `unloadInactiveAtlasPages`, and a page both packs use
 * (a category the new pack does not have) is not loaded twice.
 */
export function forgetLoadedAtlases(): void {
  cache.clear();
  animUnitPagesCache.clear();
}

/** Frees the GPU textures of every loaded page the active asset pack does not draw from. The caller has stopped drawing them. */
export async function unloadInactiveAtlasPages(): Promise<void> {
  const inactive = () => {
    const active = new Set(discoveredCategories().flatMap((category) => discoveredPages(category).map((p) => webpUrlOf(p.path))));
    return [...pageCache.keys()].filter((url) => !active.has(url));
  };
  // Asked again once the pages still loading are in: the player may have switched back meanwhile.
  await Promise.allSettled(inactive().map((url) => pageCache.get(url)));
  await unloadPages(inactive());
}

// ---------------------------------------------------------------------------
// Background warm-up: manifests first, then page bytes, once the art the map
// needs to draw is in.
// ---------------------------------------------------------------------------

const CORE_PRELOAD_ORDER = ['terrain', 'buildings-level1', 'buildings-static'];

function isShowcaseCategory(category: string): boolean {
  return category === 'showcase' || category.endsWith('-showcase');
}

/**
 * Manifest order: the map's own art (terrain, buildings-level1,
 * buildings-static), then the showcase categories — small, and what the ring
 * menu and building modal read their art from (`buildingArt.ts`) — then
 * buildings-anim, then everything else (packs...).
 */
function manifestPriority(category: string): number {
  const core = CORE_PRELOAD_ORDER.indexOf(category);
  if (core >= 0) return core;
  if (isShowcaseCategory(category)) return CORE_PRELOAD_ORDER.length;
  if (category === 'buildings-anim') return CORE_PRELOAD_ORDER.length + 1;
  return CORE_PRELOAD_ORDER.length + 2;
}

/** Page-byte order: the packs, then the showcase pages (docs art, CSS-loaded on demand anyway). */
/**
 * Packs only some worlds ever draw, so the background warm-up leaves them alone: the `peak` pack belongs to worlds whose
 * `mountainStyle` is `peak` and is fetched by `HexMapRenderer.maybeLoadPeakPack` there, never on another world.
 */
const WORLD_STYLE_PACKS: readonly AtlasPack[] = ['peak'];

// Exported (only) so atlas.test.ts can check it.
export function isPrefetchedCategory(category: string): boolean {
  if (isAnimCategory(category)) return false;
  return !WORLD_STYLE_PACKS.some((pack) => category.startsWith(`${pack}-`));
}

/** `buildings-anim` and every `<pack>-buildings-anim`: loaded page by page for the clips the map draws (`loadAtlasPages`), never prefetched. */
function isAnimCategory(category: string): boolean {
  return category === 'buildings-anim' || category.endsWith('-buildings-anim');
}

function prefetchPriority(category: string): number {
  return isShowcaseCategory(category) ? 2 : 1;
}

function byPriority(categories: readonly string[], priority: (category: string) => number): string[] {
  return [...categories].sort((a, b) => {
    const pa = priority(a);
    const pb = priority(b);
    return pa !== pb ? pa - pb : a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * Fetches the manifests of `categories` (default: every discovered one) one
 * category after the other, in priority order (`manifestPriority`) — each is awaited before the
 * next starts so the bandwidth goes to the important ones first. A failing
 * category doesn't stop the rest; the first error is rethrown at the end.
 */
export async function preloadAtlasManifests(categories?: string[]): Promise<void> {
  let firstError: unknown;
  let failed = false;
  for (const category of byPriority(categories ?? discoveredCategories(), manifestPriority)) {
    try {
      await loadAtlasManifests(category);
    } catch (err) {
      if (!failed) firstError = err;
      failed = true;
    }
  }
  if (failed) throw firstError;
}

/**
 * Just the showcase manifests (`showcase` and every `<group>-showcase`) —
 * what the docs pages that build their initial state from the showcase art
 * at setup (the wildlife camps and bog lands pages) wait for before they
 * render; see `router/atlasGuard.ts`. Small next to the rest: the animation
 * manifests alone are about six times their size.
 */
export function preloadShowcaseManifests(): Promise<void> {
  return preloadAtlasManifests(discoveredCategories().filter(isShowcaseCategory));
}

/** The image URL of the page whose manifest is at the glob path `path`. */
function webpUrlOf(path: string): string | undefined {
  return ATLAS_WEBP[path.slice(0, -'.json'.length) + '.webp'];
}

const prefetchedPages = new Set<string>();

/**
 * Background warm-up of the page *bytes* (HTTP cache only — nothing is
 * decoded or uploaded to the GPU): sequentially fetches every webp page, in
 * ascending page number, of each given category that isn't being loaded via
 * `loadAtlasCategory` already. Low priority, skipped entirely on a
 * data-saver connection, errors are swallowed (a later real load just
 * fetches normally), and a page is never fetched twice — calling this again
 * only fetches what the earlier calls didn't. `signal` cancels the rest.
 */
export async function prefetchAtlasPages(categories: readonly string[], signal?: AbortSignal): Promise<void> {
  const connection = typeof navigator !== 'undefined' ? (navigator as { connection?: { saveData?: boolean } }).connection : undefined;
  if (connection?.saveData) return;

  for (const category of categories) {
    for (const { path } of discoveredPages(category)) {
      if (signal?.aborted) return;
      // Re-checked per page: the category may have been loaded for real meanwhile.
      if (cache.has(category)) break;
      const webpUrl = webpUrlOf(path);
      if (!webpUrl || prefetchedPages.has(webpUrl)) continue;
      prefetchedPages.add(webpUrl);
      try {
        const res = await fetch(webpUrl, { priority: 'low', signal } as RequestInit);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await res.blob();
      } catch (err) {
        prefetchedPages.delete(webpUrl);
        console.debug(`atlas.ts: prefetch of "${webpUrl}" failed`, err);
        if (signal?.aborted) return;
      }
    }
  }
}

let backgroundLoad: Promise<void> | null = null;

/**
 * Once the map's own art is in (the first view's building families loaded, `notifyBuildingArtLoaded`; terrain comes before it), warms the network
 * for everything else so no later load has to wait on it: all manifests
 * first (priority order), then the page bytes of the pack categories and the
 * showcase categories. The animation pages are left out: they are loaded on
 * demand, for the clips the map draws (`loadAtlasPages`). Called once from main.ts;
 * repeated calls return the same promise. Decoding is deliberately not part
 * of this — animations can be switched off to save GPU memory, packs load on
 * reveal — it only removes the network wait.
 */
export function startBackgroundAtlasLoad(): Promise<void> {
  backgroundLoad ??= buildingStaticLoaded.then(warmUpAtlas);
  return backgroundLoad;
}

/** The warm-up itself, for the active asset pack: what is fetched already is skipped, so after a switch it fetches the new pack's part. */
export async function warmUpAtlas(): Promise<void> {
  try {
    await preloadAtlasManifests();
  } catch (err) {
    console.warn('atlas.ts: background manifest preload failed', err);
  }
  await prefetchAtlasPages(byPriority(discoveredCategories().filter(isPrefetchedCategory), prefetchPriority));
}
