// `atlas/atlas-index.json`: which pages of the core building categories hold which building family.
//
// The art packer (3D_assets `scripts/build_atlas.py`) packs `buildings-level1`, `buildings-static` and `buildings-anim` per
// building family ("bundles"): no page holds two families' art. This index says, per category, which pages a family is on (and
// which pages carry its levels), which pages a unit's clips are on, and the aliases (cells that are a copy of another category's
// frame, e.g. a family's grass ground). The map reads it to load only the families it draws, a page at a time.
//
// Kept in its own module, free of any Pixi import, like atlasManifests.ts. The file is fetched once (a cached promise, evicted when
// it fails); the lookups below are pure functions over an `AtlasIndex`, so tests hand them a synthetic one.
import type { AtlasAliasEntry } from './atlas';
import { activeAssetPack, type AssetPack } from './assetPack';
import { isInAssetPack } from './atlasManifests';

export interface AtlasIndexFamily {
  /** Every page of the category that holds this family's art, ascending. */
  pages: number[];
  /** Art level -> the pages that hold that level (`buildings-level1`/`buildings-static`; `buildings-anim` has none). */
  levels?: Record<string, number[]>;
}

export interface AtlasIndexClip {
  family: string;
  /** A camera rotation, or `"*"`/null for a billboard clip that serves every rotation. */
  orientation: string | null;
  /** The art level the clip animates, or null for a clip without one. */
  level: number | null;
  pages: number[];
}

export interface AtlasIndexCategory {
  families: Record<string, AtlasIndexFamily>;
  clips?: Record<string, AtlasIndexClip>;
}

/** An index alias: the alias cell's name, the category it sits in and what it points at. */
export interface AtlasIndexAlias {
  /** The index category whose pages carry the alias cell (the key it sits under in `aliases`). */
  source: string;
  name: string;
  alias: AtlasAliasEntry;
}

export interface AtlasIndex {
  version: number;
  categories: Record<string, AtlasIndexCategory>;
  /** Index category -> alias cell name -> its target. */
  aliases?: Record<string, Record<string, AtlasAliasEntry>>;
}

/** The categories whose pages are bundled per family and loaded for the families the map draws. */
export const STATIC_FAMILY_CATEGORIES = ['buildings-level1', 'buildings-static'] as const;
export type StaticFamilyCategory = (typeof STATIC_FAMILY_CATEGORIES)[number];
export const ANIM_BUNDLE_CATEGORY = 'buildings-anim';

const INDEX_URLS = import.meta.glob(
  [
    '../../../vendor/bg_assets_hextile/atlas/atlas-index.json',
    '../../../vendor/bg_assets_hextile/atlas-snow/atlas-index.json',
  ],
  { eager: true, query: '?url', import: 'default' },
) as Record<string, string>;

/**
 * The index of an asset pack over the default pack's: a category the pack has replaces the default's block and aliases whole, like its
 * pages do (`assetPackPages`).
 */
export function mergeAssetPackIndex(base: AtlasIndex, pack: AtlasIndex): AtlasIndex {
  const baseAliases = Object.entries(base.aliases ?? {}).filter(([category]) => !(category in pack.categories));
  return {
    version: base.version,
    categories: { ...base.categories, ...pack.categories },
    aliases: { ...Object.fromEntries(baseAliases), ...pack.aliases },
  };
}

const loading = new Map<AssetPack, Promise<AtlasIndex>>();

async function fetchIndex(url: string): Promise<AtlasIndex> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`atlasIndex.ts: failed to fetch "${url}" (${res.status})`);
  return (await res.json()) as AtlasIndex;
}

function indexUrl(pack: AssetPack): string | undefined {
  return Object.entries(INDEX_URLS).find(([path]) => isInAssetPack(path, pack))?.[1];
}

/** The active asset pack's index, fetched on first use and kept. A failed fetch is not kept: the next call fetches again. */
export function loadAtlasIndex(): Promise<AtlasIndex> {
  const pack = activeAssetPack();
  const cached = loading.get(pack);
  if (cached) return cached;
  const promise = (async () => {
    const baseUrl = indexUrl('default');
    if (!baseUrl) throw new Error('atlasIndex.ts: no atlas-index.json vendored in the atlas folder');
    const packUrl = pack === 'default' ? undefined : indexUrl(pack);
    const [base, own] = await Promise.all([fetchIndex(baseUrl), packUrl ? fetchIndex(packUrl) : undefined]);
    return own ? mergeAssetPackIndex(base, own) : base;
  })();
  loading.set(pack, promise);
  promise.catch(() => {
    if (loading.get(pack) === promise) loading.delete(pack);
  });
  return promise;
}

/** Test hook: stores `index` as if it had been fetched for the active asset pack (`null` forgets it, so the next load fetches). */
export function registerAtlasIndexForTests(index: AtlasIndex | null): void {
  if (index) loading.set(activeAssetPack(), Promise.resolve(index));
  else loading.delete(activeAssetPack());
}

function sortedUnique(pages: Iterable<number>): number[] {
  return [...new Set(pages)].sort((a, b) => a - b);
}

/** The pages of `category` (`buildings-level1` or `buildings-static`) that carry `families`; a family the category does not have adds none. */
export function familyPagesIn(index: AtlasIndex, category: StaticFamilyCategory, families: Iterable<string>): number[] {
  const known = index.categories[category]?.families ?? {};
  const pages: number[] = [];
  for (const family of families) pages.push(...(known[family]?.pages ?? []));
  return sortedUnique(pages);
}

/** The families of `families` that have art in any of the bundled static categories. */
export function bundledFamiliesIn(index: AtlasIndex, families: Iterable<string>): string[] {
  return [...new Set(families)].filter((family) => STATIC_FAMILY_CATEGORIES.some((c) => index.categories[c]?.families[family]));
}

/**
 * Whether a clip serves a unit (`animUnit`): same family, the clip's orientation is the unit's or `"*"`/null (a billboard), and the
 * clip's level is the unit's or null. A unit without a level matches a clip of any level.
 */
function clipServes(clip: AtlasIndexClip, unit: { family: string; orientation: string; level?: number }): boolean {
  if (clip.family !== unit.family) return false;
  if (clip.orientation !== null && clip.orientation !== '*' && clip.orientation !== unit.orientation) return false;
  return unit.level === undefined || clip.level === null || clip.level === unit.level;
}

/** The `buildings-anim` pages of the clips that serve any of `units` (`animUnit` strings). */
export function animPagesIn(index: AtlasIndex, units: Iterable<{ family: string; orientation: string; level?: number }>): number[] {
  const clips = Object.values(index.categories[ANIM_BUNDLE_CATEGORY]?.clips ?? {});
  const pages: number[] = [];
  for (const unit of units) for (const clip of clips) if (clipServes(clip, unit)) pages.push(...clip.pages);
  return sortedUnique(pages);
}

/** The index aliases of `families`, over every category (the cells they stand for are on the families' own pages when the packer put them there). */
export function aliasesIn(index: AtlasIndex, families: Iterable<string>): AtlasIndexAlias[] {
  const wanted = new Set(families);
  const found: AtlasIndexAlias[] = [];
  for (const [source, byName] of Object.entries(index.aliases ?? {})) {
    for (const [name, alias] of Object.entries(byName)) if (wanted.has(alias.family)) found.push({ source, name, alias });
  }
  return found;
}
