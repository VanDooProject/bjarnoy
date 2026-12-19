// Test stand-in for `atlas/atlas-index.json`: the vendored atlas may still be the old layout without one, so tests that run the map's
// loaders against it derive the index from the page manifests (registered by `atlasManifestsSetup.ts`). A family's pages are every
// page that holds a frame of it; a clip's level is the `_levelNNN` of its name, null when it has none.
import { MANIFESTS, PAGE_NAME_RE } from '../lib/map/atlasManifests';
import type { AtlasIndex, AtlasIndexCategory } from '../lib/map/atlasIndex';

const LEVEL_IN_NAME = /_level(\d{3})/;

export function atlasIndexFromManifests(): AtlasIndex {
  const categories: Record<string, AtlasIndexCategory> = {};
  for (const [path, manifest] of Object.entries(MANIFESTS)) {
    const match = PAGE_NAME_RE.exec(path);
    if (!match) continue;
    const [, category, pageText] = match;
    if (category !== 'buildings-level1' && category !== 'buildings-static' && category !== 'buildings-anim') continue;
    const page = Number(pageText);
    const entry = (categories[category] ??= { families: {}, clips: category === 'buildings-anim' ? {} : undefined });
    const addFamily = (family: string) => {
      const pages = (entry.families[family] ??= { pages: [] }).pages;
      if (!pages.includes(page)) pages.push(page);
    };
    for (const frame of Object.values(manifest.frames)) if (frame.bjarnoy?.family) addFamily(frame.bjarnoy.family);
    for (const [name, clip] of Object.entries(manifest.clips ?? {})) {
      addFamily(clip.family);
      const level = LEVEL_IN_NAME.exec(name);
      const key = `${clip.name}`;
      const known = entry.clips![key];
      if (known) known.pages.push(page);
      else entry.clips![key] = { family: clip.family, orientation: clip.orientation, level: level ? Number(level[1]) : null, pages: [page] };
    }
  }
  for (const category of Object.values(categories)) for (const family of Object.values(category.families)) family.pages.sort((a, b) => a - b);
  return { version: 1, categories };
}
