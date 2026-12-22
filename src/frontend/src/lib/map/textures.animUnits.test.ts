import { describe, expect, it, vi } from 'vitest';

// Same Pixi stand-in as texturesProgressive.test.ts: opaque textures per frame name.
vi.mock('pixi.js', () => {
  class Spritesheet {
    textures: Record<string, { frameName: string }> = {};
    manifest: { frames: Record<string, unknown> };
    constructor(_page: unknown, manifest: { frames: Record<string, unknown> }) {
      this.manifest = manifest;
    }
    async parse() {
      for (const name of Object.keys(this.manifest.frames)) this.textures[name] = { frameName: name };
    }
  }
  return { Assets: { load: vi.fn(async (url: string) => ({ url, source: {} })), unload: vi.fn(async () => {}) }, Spritesheet, Texture: { EMPTY: {} } };
});

import { animUnit, animUnitPages, loadAtlasManifests, pagesOfAnimUnit, type AtlasManifest } from './atlas';
import { MANIFESTS, PAGE_NAME_RE, discoveredPages } from './atlasManifests';
import { KEY_FAMILY, animUnitFor, loadTileTextures, topAnimFor, type TextureKey } from './textures';
import { TILE_ORIENTATIONS, type Tile } from './types';

// The vendored atlas is a gitignored submodule: absent where it was not checked out, then the checks are skipped.
const vendored = discoveredPages('buildings-anim').length > 0;

/** The page number of every frame of `category`, from the loaded manifests. */
function pageOfFrames(category: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [path, manifest] of Object.entries(MANIFESTS) as [string, AtlasManifest][]) {
    const match = PAGE_NAME_RE.exec(path);
    if (!match || match[1] !== category) continue;
    for (const name of Object.keys(manifest.frames)) out.set(name, Number(match[2]));
  }
  return out;
}

describe.skipIf(!vendored)('animation units on the vendored atlas', () => {
  for (const category of ['buildings-anim', 'wasted-buildings-anim']) {
    it(`${category}: a clip's frames and its rest image are on one page; an action clip's shared rest is in its unit`, async () => {
      await loadAtlasManifests(category);
      const pageOf = pageOfFrames(category);
      const units = await animUnitPages(category);
      for (const [path, manifest] of Object.entries(MANIFESTS) as [string, AtlasManifest][]) {
        const match = PAGE_NAME_RE.exec(path);
        if (!match || match[1] !== category) continue;
        for (const clip of Object.values(manifest.clips ?? {})) {
          // An action clip shares its ambient clip's rest image (3D_assets README "Two loops"), which the packer keeps with the
          // ambient clip: it only has to be on a page its unit loads.
          const action = clip.loop === 'action' && clip.ambient;
          const names = [...clip.frames, ...(clip.rest && !action ? [clip.rest] : []), ...Object.values(clip.rest_by_camera ?? {})];
          for (const name of names) expect(pageOf.get(name), `${clip.name}: ${name}`).toBe(Number(match[2]));
          if (action && clip.rest) {
            expect(pagesOfAnimUnit(units, animUnit(clip.family, clip.orientation)), `${clip.name}: ${clip.rest}`).toContain(pageOf.get(clip.rest));
          }
        }
      }
    });
  }

  it('the pages of a clip\'s unit hold its frames, for every clip the textures play', async () => {
    const textures = await loadTileTextures();
    await loadAtlasManifests('buildings-anim');
    const units = await animUnitPages('buildings-anim');
    const pageOf = pageOfFrames('buildings-anim');
    let checked = 0;
    for (const [key, byOrientation] of Object.entries(textures.animTop) as [TextureKey, Record<string, unknown[]>][]) {
      for (const orientation of TILE_ORIENTATIONS) {
        const unitPages = pagesOfAnimUnit(units, animUnit(KEY_FAMILY[key]!, orientation));
        for (const clip of byOrientation[orientation] ?? []) {
          if (!clip) continue;
          const frames = (clip as { textures: { frameName: string }[] }).textures;
          for (const frame of frames) {
            expect(unitPages, `${key}/${orientation}: ${frame.frameName}`).toContain(pageOf.get(frame.frameName));
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("a Lumberjack in a birch forest plays its sway and, at level 4, its felling on the same rest image", async () => {
    const textures = await loadTileTextures();
    const lumberjack = (level: number): Tile => ({ q: 0, r: 0, terrain: 'forest', forestKind: 'birch', orientation: 'W', buildingType: 'lumberjack', buildingLevel: level }) as Tile;
    expect(animUnitFor(textures, lumberjack(4))).toBe('lumberjack_birch/E/4');
    const felling = topAnimFor(textures, lumberjack(4));
    expect(felling?.textures.length).toBe(16);
    expect(felling?.action?.textures.length).toBe(64);
    expect(felling?.action?.pause).toBe(4);
    expect(topAnimFor(textures, lumberjack(3))?.action).toBeUndefined();
  });

  it('animUnitFor names the unit a forest tile draws', async () => {
    const textures = await loadTileTextures();
    const tile: Tile = { q: 0, r: 0, terrain: 'forest', orientation: 'SE', forestKind: 'taiga' } as Tile;
    expect(animUnitFor(textures, tile)).toBe('forest_taiga/SE/0');
  });
});
