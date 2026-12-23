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
// Kept in its own module, free of any Pixi import, so the vitest setup file
// can register the on-disk manifests before a test file's `vi.mock('pixi.js')`
// gets a say about how atlas.ts itself loads.
import { shallowRef } from 'vue';
import type { AtlasManifest } from './atlas';
import { pickAtlasSet } from './atlasSet';

// `atlas-index.json` (atlasIndex.ts) sits in the same folder but is not a page: it never enters this glob.
const ATLAS_JSON_URLS = pickAtlasSet(
  import.meta.glob(['../../../vendor/bg_assets_hextile/atlas/*.json', '!../../../vendor/bg_assets_hextile/atlas/atlas-index.json'], {
    eager: true,
    query: '?url',
    import: 'default',
  }),
  import.meta.glob(['../../../vendor/bg_assets_hextile/atlas@2x/*.json', '!../../../vendor/bg_assets_hextile/atlas@2x/atlas-index.json'], {
    eager: true,
    query: '?url',
    import: 'default',
  }),
) as Record<string, string>;

export const PAGE_NAME_RE = /\/([a-z0-9-]+)-(\d+)\.json$/;

/** Every manifest fetched so far, keyed by its glob path (same keys as `ATLAS_JSON_URLS`). */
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

const discovered: DiscoveredPage[] = [];
for (const [path, jsonUrl] of Object.entries(ATLAS_JSON_URLS)) {
  const match = PAGE_NAME_RE.exec(path);
  if (match) discovered.push({ category: match[1], page: Number(match[2]), path, jsonUrl });
}
discovered.sort((a, b) => (a.category === b.category ? a.page - b.page : a.category < b.category ? -1 : 1));

/** Every page of `category` known from the glob (loaded or not), ascending page number. */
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

/** One fetch per manifest, shared by every caller that asks for its page (a whole category, or just some of its pages). */
const pathLoads = new Map<string, Promise<void>>();

function loadManifestOf(page: DiscoveredPage): Promise<void> {
  if (page.path in MANIFESTS) return Promise.resolve();
  const cached = pathLoads.get(page.path);
  if (cached) return cached;
  const promise = (async () => {
    const res = await fetch(page.jsonUrl);
    if (!res.ok) throw new Error(`atlas: failed to fetch manifest "${page.jsonUrl}" (${res.status})`);
    MANIFESTS[page.path] = (await res.json()) as AtlasManifest;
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
  const missing = pages.filter((p) => !(p.path in MANIFESTS));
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
    if (path) MANIFESTS[path] = manifest;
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
  }
  for (const p of discoveredPages(category)) pathLoads.delete(p.path);
  atlasManifestVersion.value++;
  return removed;
}
