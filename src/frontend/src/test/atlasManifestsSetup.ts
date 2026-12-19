/// <reference types="node" />
// Vitest setup: the atlas manifests are fetched lazily in the app, but node
// tests that look art up against the real vendored atlas (textures.test.ts,
// wastedIsland.test.ts, ...) expect it to be there synchronously — so read
// every vendored manifest from disk and register it in the store, the same
// state the app is in once `loadAtlasManifests` has run for every category.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerAtlasManifestsForTests } from '../lib/map/atlasManifests';
import { registerAtlasIndexForTests } from '../lib/map/atlasIndex';
import type { AtlasManifest } from '../lib/map/atlas';
import type { AtlasIndex } from '../lib/map/atlasIndex';

// vitest runs from the frontend root (see vitest.config.ts).
const dir = join(process.cwd(), 'vendor/bg_assets_hextile/atlas/');
const manifests: Record<string, AtlasManifest> = {};
let index: AtlasIndex | undefined;
try {
  for (const file of readdirSync(dir)) {
    // Page manifests are `<category>-<N>.json`; `atlas-index.json` is the packer's index of them.
    if (/-\d+\.json$/.test(file)) manifests[file] = JSON.parse(readFileSync(join(dir, file), 'utf8')) as AtlasManifest;
    else if (file === 'atlas-index.json') index = JSON.parse(readFileSync(join(dir, file), 'utf8')) as AtlasIndex;
  }
} catch {
  // Vendored art not checked out: nothing to register, tests that need it fail on their own.
}
registerAtlasManifestsForTests(manifests);
if (index) registerAtlasIndexForTests(index);
