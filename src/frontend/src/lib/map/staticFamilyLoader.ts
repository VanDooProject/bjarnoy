// Loads the static building art per family: `buildings-level1` pages first, then `buildings-static` pages, only for the families the
// map draws, one page at a time. The art packer bundles both categories per family (no page holds two families), and
// `atlas-index.json` (atlasIndex.ts) says which pages a family is on, so a view costs the pages of its own buildings instead of
// the two whole categories.
//
// Free of Pixi: everything that touches the atlas (the index, page loads, alias resolution, building the result) is injected, so
// the page order, the "no page twice" rule and the release are tested against fakes (textures.ts wires the real ones, modelled on
// `createAnimLoader`). What a result is (`T`) is the caller's business; textures.ts builds a `TileTextures` from it.
import type { AtlasAliasEntry, AtlasFrameMeta, AtlasPageProgress, LoadedAtlas } from './atlas';
import { STATIC_FAMILY_CATEGORIES, aliasesIn, familyPagesIn, type AtlasIndex, type StaticFamilyCategory } from './atlasIndex';
import type { Texture } from 'pixi.js';

export interface StaticFamilyLoaderDeps<T> {
  index: () => Promise<AtlasIndex>;
  loadPages: (category: string, pages: readonly number[]) => Promise<LoadedAtlas>;
  /** Frees the decoded textures of loaded pages. */
  unloadPages: (category: string, pages: readonly number[]) => Promise<void>;
  /** Copies each alias's target texture into `textures`/`frameMeta` (atlas.ts `resolveAliases`). */
  resolveAliases: (aliases: Record<string, AtlasAliasEntry>, textures: Record<string, Texture>, frameMeta: Record<string, AtlasFrameMeta>) => Promise<void>;
  /** The result handed out: built from every `buildings-level1` frame loaded so far and every `buildings-static` frame. */
  build: (level1: LoadedAtlas, statics: LoadedAtlas) => T;
}

export interface StaticFamilyLoader<T> {
  /**
   * Loads what no earlier request asked for of `families`: their `buildings-level1` pages, then their `buildings-static` pages, one
   * page at a time, then the index aliases that sit on none of the loaded pages. Waits for the pages an earlier request is still
   * loading. After each page, and after the aliases, hands `onResult` a result built from everything loaded so far (each a superset
   * of the one before); when everything is loaded already, hands out the current result once. Resolves once all of it is handed out.
   * Families the index does not know are ignored. `onPage` counts the pages this request needs (loaded, total). Without `onResult`
   * nothing is built or handed out: the call only makes sure the families are loaded (what the animation loader waits for).
   */
  request(families: Iterable<string>, onResult?: (result: T) => void, onPage?: AtlasPageProgress): Promise<void>;
  /** The result for everything loaded so far, and a version that changes whenever it does. */
  current(): { version: number; result: T };
  /**
   * Forgets every family not in `keep` (and its requests) and frees the pages only those families used. Returns the families
   * released; the caller drops them from what it hands to drawing in the same synchronous step, before the pages are destroyed.
   */
  release(keep: ReadonlySet<string>): string[];
  /** Forgets every request and frees every page. A request still in flight stops handing out results. */
  reset(): void;
}

interface LoadedPage {
  category: StaticFamilyCategory;
  page: number;
  atlas: LoadedAtlas;
}

const pageKey = (category: string, page: number) => `${category}:${page}`;

export function createStaticFamilyLoader<T>(deps: StaticFamilyLoaderDeps<T>): StaticFamilyLoader<T> {
  let epoch = 0;
  /** Families asked for (bundled ones only) and a promise that settles once all their pages and aliases are loaded (or failed). */
  let requested = new Map<string, Promise<void>>();
  /** Every page asked for, with the families that need it, and (once loaded) its atlas. */
  let pageOwners = new Map<string, Set<string>>();
  let pageLoads = new Map<string, Promise<void>>();
  let loadedPages = new Map<string, LoadedPage>();
  /** Per family and index category, what its aliases resolved to. */
  let aliasAtlases = new Map<string, Map<string, LoadedAtlas>>();
  let version = 0;
  let memo: { version: number; result: T } | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const union = (category: StaticFamilyCategory): LoadedAtlas => {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    const add = (a: LoadedAtlas) => {
      Object.assign(atlas.textures, a.textures);
      Object.assign(atlas.frameMeta, a.frameMeta);
      Object.assign(atlas.clips, a.clips);
    };
    for (const page of loadedPages.values()) if (page.category === category) add(page.atlas);
    for (const bySource of aliasAtlases.values()) {
      const resolved = bySource.get(category);
      if (resolved) add(resolved);
    }
    return atlas;
  };

  const current = () => {
    if (!memo || memo.version !== version) memo = { version, result: deps.build(union('buildings-level1'), union('buildings-static')) };
    return memo;
  };

  const discard = (keys: Iterable<string>) => {
    const byCategory = new Map<string, number[]>();
    for (const key of keys) {
      const page = loadedPages.get(key);
      pageOwners.delete(key);
      pageLoads.delete(key);
      if (!page) continue;
      loadedPages.delete(key);
      byCategory.set(page.category, [...(byCategory.get(page.category) ?? []), page.page]);
    }
    for (const [category, pages] of byCategory) void deps.unloadPages(category, pages);
  };

  return {
    async request(families, onResult, onPage) {
      const myEpoch = epoch;
      const index = await deps.index();
      if (epoch !== myEpoch) return;

      const asked = [...new Set(families)];
      const bundled = asked.filter((f) => STATIC_FAMILY_CATEGORIES.some((c) => index.categories[c]?.families[f]));
      const fresh = bundled.filter((f) => !requested.has(f));
      const waiting = bundled.filter((f) => requested.has(f)).map((f) => requested.get(f)!);

      const handOut = () => {
        chain = chain
          .then(() => {
            if (epoch === myEpoch) onResult?.(current().result);
          })
          .catch(() => {}); // The request's own rejection is what callers handle.
      };

      // The pages this request has to load itself: level 1 first, then static, ascending within each.
      const order: { category: StaticFamilyCategory; page: number }[] = [];
      for (const category of STATIC_FAMILY_CATEGORIES) {
        for (const page of familyPagesIn(index, category, fresh)) order.push({ category, page });
      }
      for (const family of fresh) {
        for (const category of STATIC_FAMILY_CATEGORIES) {
          for (const page of familyPagesIn(index, category, [family])) {
            const key = pageKey(category, page);
            const owners = pageOwners.get(key) ?? new Set<string>();
            owners.add(family);
            pageOwners.set(key, owners);
          }
        }
      }

      let settle!: { resolve: () => void; reject: (err: unknown) => void };
      const done = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
      done.catch(() => {}); // Rejected for whoever waits on it; nobody may.
      for (const family of fresh) requested.set(family, done);

      let loaded = 0;
      const total = order.length;
      const loadFresh = async () => {
        for (const { category, page } of order) {
          const key = pageKey(category, page);
          let load = pageLoads.get(key);
          if (!load) {
            load = deps.loadPages(category, [page]).then((atlas) => {
              if (epoch === myEpoch) loadedPages.set(key, { category, page, atlas });
              else void deps.unloadPages(category, [page]); // Reset while it loaded: nobody will use it.
            });
            pageLoads.set(key, load);
            load.catch(() => {
              if (pageLoads.get(key) === load) pageLoads.delete(key);
            });
          }
          await load;
          if (epoch !== myEpoch) return;
          const owners = pageOwners.get(key);
          if (!owners || ![...owners].some((f) => requested.has(f))) {
            // Every family that needed this page was released meanwhile.
            discard([key]);
            continue;
          }
          version++;
          onPage?.(++loaded, total);
          if (onResult) handOut();
        }
        // Aliases the index lists for these families that no loaded page carries: the page manifests' own aliases arrive with their pages.
        const have: Record<StaticFamilyCategory, Record<string, Texture>> = {
          'buildings-level1': union('buildings-level1').textures,
          'buildings-static': union('buildings-static').textures,
        };
        let resolvedAny = false;
        for (const family of fresh) {
          if (!requested.has(family)) continue;
          const bySource = new Map<string, LoadedAtlas>();
          for (const { source, name, alias } of aliasesIn(index, [family])) {
            const category = STATIC_FAMILY_CATEGORIES.find((c) => c === source);
            if (!category || name in have[category]) continue;
            const atlas = bySource.get(source) ?? { textures: {}, frameMeta: {}, clips: {} };
            await deps.resolveAliases({ [name]: alias }, atlas.textures, atlas.frameMeta);
            if (epoch !== myEpoch) return;
            bySource.set(source, atlas);
          }
          if (bySource.size > 0 && requested.has(family)) {
            aliasAtlases.set(family, bySource);
            resolvedAny = true;
          }
        }
        if (resolvedAny) {
          version++;
          if (onResult) handOut();
        }
      };

      if (fresh.length === 0 && waiting.length === 0) {
        // Everything asked for is loaded already: hand out what there is, once.
        if (onResult) handOut();
        await chain;
        return;
      }

      const results = await Promise.allSettled([
        loadFresh().then(settle.resolve, (err) => {
          settle.reject(err);
          throw err;
        }),
        ...waiting.map((wait) => wait.then(() => onResult && handOut())),
      ]);
      const failure = results.find((r) => r.status === 'rejected');
      if (failure) {
        // What this request did not get is asked for again by the next one.
        if (epoch === myEpoch) for (const family of fresh) if (requested.get(family) === done) requested.delete(family);
        throw (failure as PromiseRejectedResult).reason;
      }
      await chain;
    },
    current,
    release(keep) {
      const released = [...requested.keys()].filter((family) => !keep.has(family));
      for (const family of released) {
        requested.delete(family);
        aliasAtlases.delete(family);
      }
      // A page goes with its last family (pages belong to one family in the bundled layout, but a page two families share stays for the one left).
      const orphaned: string[] = [];
      for (const [key, owners] of pageOwners) {
        for (const family of released) owners.delete(family);
        if (![...owners].some((f) => requested.has(f))) orphaned.push(key);
      }
      discard(orphaned);
      if (released.length > 0 || orphaned.length > 0) version++;
      return released;
    },
    reset() {
      epoch += 1;
      const keys = [...pageOwners.keys()];
      requested = new Map();
      aliasAtlases = new Map();
      discard(keys);
      pageOwners = new Map();
      pageLoads = new Map();
      loadedPages = new Map();
      version++;
      memo = null;
      chain = Promise.resolve();
    },
  };
}
