// The lazily fetched half of atlas.ts: the atlas pages' JSON manifests.
//
// The manifests are ~10 MB of raw JSON, so they are NOT bundled any more —
// the glob below only resolves each file to an emitted asset URL. A manifest
// is fetched (`loadAtlasManifests`, or `loadAtlasManifestPages` for some pages of a
// category) the first time something needs it and then lives in `MANIFESTS` for good; `atlasManifestVersion` is
// bumped after every batch lands so Vue computeds/templates that did a
// synchronous lookup (`findAtlasFrame`/`findAtlasClip` — see atlas.ts) while
// the category was still missing re-run once it is there.
//
// A category's pages come from the active asset pack (assetPack.ts): the pack's own folder when it has pages of that
// category, else the default pack's. `MANIFESTS` holds the fetched manifests of those pages only, so every lookup over
// it sees one pack; the manifests of the pack that is not in use stay in `fetched`.
//
// Kept in its own module, free of any Pixi import, so the vitest setup file
// can register the on-disk manifests before a test file's `vi.mock('pixi.js')`
// gets a say about how atlas.ts itself loads.
import { shallowRef } from 'vue';
import type { AtlasManifest } from './atlas';
import { activeAssetPack, setActiveAssetPack, type AssetPack } from './assetPack';

// `atlas-index.json` (atlasIndex.ts) sits in the same folders but is not a page: it never enters this glob.
const ATLAS_JSON_URLS = import.meta.glob(
  [
    '../../../vendor/bg_assets_hextile/atlas/*.json',
    '../../../vendor/bg_assets_hextile/atlas-snow/*.json',
    '!../../../vendor/bg_assets_hextile/*/atlas-index.json',
  ],
  { eager: true, query: '?url', import: 'default' },
) as Record<string, string>;

export const PAGE_NAME_RE = /\/([a-z0-9-]+)-(\d+)\.json$/;

/** Every manifest fetched so far, of any asset pack, keyed by its glob path (same keys as `ATLAS_JSON_URLS`). */
const fetched: Record<string, AtlasManifest> = {};

/** The fetched manifests of the active asset pack's pages (`discoveredPages`), keyed like `fetched`. Always the same object. */
export const MANIFESTS: Record<string, AtlasManifest> = {};

/** Bumped after every batch of manifests is stored — read it inside a computed to depend on "more atlas data arrived". */
export const atlasManifestVersion = shallowRef(0);

export interface DiscoveredPage {
  category: string;
  page: number;
  /** The manifest's glob path — the key into `MANIFESTS` and `ATLAS_WEBP`'s sibling (`.webp`) key. */
  path: string;
  jsonUrl: string;
}

/** The folder an asset pack's pages are in, inside `bg_assets_hextile`. */
export function assetPackFolder(pack: AssetPack): string {
  return pack === 'default' ? 'atlas' : `atlas-${pack}`;
}

/** Whether a glob path of `bg_assets_hextile` is in `pack`'s folder. */
export function isInAssetPack(path: string, pack: AssetPack): boolean {
  return path.includes(`/${assetPackFolder(pack)}/`);
}

/**
 * The pages `pack` draws from, by category and ascending page number: a category comes whole from `pack` when it has any page of it,
 * else whole from the default pack. Never a mix, since the page numbers of the two have nothing to do with each other.
 */
export function assetPackPages(urls: Readonly<Record<string, string>>, pack: AssetPack): DiscoveredPage[] {
  const pagesIn = (folderOf: AssetPack): DiscoveredPage[] => {
    const pages: DiscoveredPage[] = [];
    for (const [path, jsonUrl] of Object.entries(urls)) {
      const match = isInAssetPack(path, folderOf) ? PAGE_NAME_RE.exec(path) : null;
      if (match) pages.push({ category: match[1], page: Number(match[2]), path, jsonUrl });
    }
    return pages;
  };
  const own = pack === 'default' ? [] : pagesIn(pack);
  const ownCategories = new Set(own.map((p) => p.category));
  const pages = [...own, ...pagesIn('default').filter((p) => !ownCategories.has(p.category))];
  return pages.sort((a, b) => (a.category === b.category ? a.page - b.page : a.category < b.category ? -1 : 1));
}

let discovered = assetPackPages(ATLAS_JSON_URLS, activeAssetPack());

/** Every page of `category` in the active asset pack known from the glob (loaded or not), ascending page number. */
export function discoveredPages(category: string): DiscoveredPage[] {
  return discovered.filter((p) => p.category === category);
}

/** How many pages `category` has (exact category match: `terrain` does not count `wasted-terrain`), known from the glob without fetching anything. */
export function atlasPageCount(category: string): number {
  return discoveredPages(category).length;
}

/** Every category that has at least one page, sorted by name. */
export function discoveredCategories(): string[] {
  return [...new Set(discovered.map((p) => p.category))];
}

/** Keeps a fetched manifest, and shows it to the lookups when its page belongs to the active asset pack. */
function store(path: string, manifest: AtlasManifest): void {
  fetched[path] = manifest;
  if (discovered.some((p) => p.path === path)) MANIFESTS[path] = manifest;
}

/** One fetch per manifest, shared by every caller that asks for its page (a whole category, or just some of its pages). */
const pathLoads = new Map<string, Promise<void>>();

function loadManifestOf(page: DiscoveredPage): Promise<void> {
  if (page.path in fetched) return Promise.resolve();
  const cached = pathLoads.get(page.path);
  if (cached) return cached;
  const promise = (async () => {
    const res = await fetch(page.jsonUrl);
    if (!res.ok) throw new Error(`atlas: failed to fetch manifest "${page.jsonUrl}" (${res.status})`);
    store(page.path, (await res.json()) as AtlasManifest);
  })();
  pathLoads.set(page.path, promise);
  // A rejected fetch is evicted so a retry fetches again.
  promise.then(
    () => pathLoads.delete(page.path),
    () => {
      if (pathLoads.get(page.path) === promise) pathLoads.delete(page.path);
    },
  );
  return promise;
}

/** Fetches the manifests of `pages` in parallel; bumps `atlasManifestVersion` once the batch is in. Nothing left to fetch resolves immediately without a bump. */
function loadManifestsOf(pages: readonly DiscoveredPage[]): Promise<void> {
  const missing = pages.filter((p) => !(p.path in fetched));
  if (missing.length === 0) return Promise.resolve();
  return Promise.all(missing.map(loadManifestOf)).then(() => {
    atlasManifestVersion.value++;
  });
}

/**
 * Fetches every page manifest of `category` in parallel and stores them,
 * bumping `atlasManifestVersion` once the whole batch is in. Each manifest is
 * fetched once (a rejected fetch is evicted so a retry fetches again); a
 * category with nothing left to fetch resolves immediately.
 */
export function loadAtlasManifests(category: string): Promise<void> {
  return loadManifestsOf(discoveredPages(category));
}

/**
 * `loadAtlasManifests` for just the given pages of `category` (page numbers the glob does not know are skipped): the building
 * categories are loaded per family, and a family's pages are a few of the category's dozens.
 */
export function loadAtlasManifestPages(category: string, pages: readonly number[]): Promise<void> {
  const wanted = new Set(pages);
  return loadManifestsOf(discoveredPages(category).filter((p) => wanted.has(p.page)));
}

/**
 * Fetches the manifests `pack` needs to stand in for what is loaded now: those of every category the active pack has a manifest of.
 * Done before `activateAssetPack`, so no lookup comes up empty after the switch.
 */
export function loadAssetPackManifests(pack: AssetPack): Promise<void> {
  const inUse = new Set(discovered.filter((p) => p.path in MANIFESTS).map((p) => p.category));
  return loadManifestsOf(assetPackPages(ATLAS_JSON_URLS, pack).filter((p) => inUse.has(p.category)));
}

/** Makes `pack` the active asset pack: `discoveredPages` and `MANIFESTS` are its pages from here on, and what looked art up runs again. */
export function activateAssetPack(pack: AssetPack): void {
  setActiveAssetPack(pack);
  discovered = assetPackPages(ATLAS_JSON_URLS, pack);
  for (const path of Object.keys(MANIFESTS)) delete MANIFESTS[path];
  for (const { path } of discovered) if (path in fetched) MANIFESTS[path] = fetched[path];
  atlasManifestVersion.value++;
}

function pathForFile(fileName: string): string | undefined {
  return discovered.find((p) => p.path.endsWith(`/${fileName}`))?.path;
}

/**
 * Test hook (vitest setup + tests): stores manifests keyed by file name
 * (`terrain-0.json`) as if they had been fetched. Unknown file names are
 * ignored — they would have no URL to be discovered from.
 */
export function registerAtlasManifestsForTests(byFileName: Record<string, AtlasManifest>): void {
  for (const [fileName, manifest] of Object.entries(byFileName)) {
    const path = pathForFile(fileName);
    if (path) store(path, manifest);
  }
  atlasManifestVersion.value++;
}

/** Test hook: drops a category's stored manifests (and its fetch memo) and returns them, keyed by file name, so a test can restore them afterwards. */
export function unregisterAtlasManifestsForTests(category: string): Record<string, AtlasManifest> {
  const removed: Record<string, AtlasManifest> = {};
  for (const p of discoveredPages(category)) {
    const manifest = MANIFESTS[p.path];
    if (!manifest) continue;
    removed[p.path.slice(p.path.lastIndexOf('/') + 1)] = manifest;
    delete MANIFESTS[p.path];
    delete fetched[p.path];
  }
  for (const p of discoveredPages(category)) pathLoads.delete(p.path);
  atlasManifestVersion.value++;
  return removed;
}
