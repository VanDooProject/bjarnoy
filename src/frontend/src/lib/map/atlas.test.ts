import { describe, expect, it } from 'vitest';
import {
  ATLAS_PACKS,
  animUnitPagesIn,
  pagesOfAnimUnit,
  parseAnimUnit,
  animUnit,
  categorySearchOrder,
  isPrefetchedCategory,
  findAtlasFrame,
  findClipIn,
  findFrameIn,
  findFramesByPrefixIn,
  loadAtlasCategory,
  loadAtlasPackCategory,
  loadOptionalAtlasCategory,
  pagesFor,
  pagesForIndex,
  unloadAtlasCategory,
  type AtlasClip,
  type AtlasManifest,
  type AtlasPageIndex,
} from './atlas';
import { registerAtlasManifestsForTests, unregisterAtlasManifestsForTests } from './atlasManifests';

// Building a real LoadedAtlas needs Pixi's Assets.load/Spritesheet.parse,
// which need a browser `document` this repo's node-environment vitest config
// doesn't provide (same reason textures.test.ts exercises its pure functions
// directly rather than through loadTileTextures — see its own comment). The
// pack-fallback logic (categorySearchOrder/pagesForIndex/findFrameIn/
// findClipIn) has no Pixi dependency of its own, so it's exercised here
// against synthetic manifests instead of the real (not-yet-pack-split)
// vendored atlas.
function manifest(frames: Record<string, Partial<AtlasManifest['frames'][string]>> = {}, clips: AtlasManifest['clips'] = {}): AtlasManifest {
  const fullFrames: AtlasManifest['frames'] = {};
  for (const [name, frame] of Object.entries(frames)) {
    fullFrames[name] = {
      frame: { x: 0, y: 0, w: 10, h: 10 },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: 10, h: 10 },
      sourceSize: { w: 10, h: 10 },
      ...frame,
    };
  }
  return {
    frames: fullFrames,
    meta: { image: 'page.webp', size: { w: 100, h: 100 }, scale: '1' },
    clips,
  };
}

function indexOf(pages: Record<string, AtlasManifest>): AtlasPageIndex {
  const webp: Record<string, string> = {};
  for (const path of Object.keys(pages)) {
    webp[path.replace(/\.json$/, '.webp')] = `url:${path}`;
  }
  return { json: pages, webp };
}

describe('ATLAS_PACKS / categorySearchOrder', () => {
  it('lists wasted, frozen and peak', () => {
    expect(ATLAS_PACKS).toEqual(['wasted', 'frozen', 'peak']);
  });

  it('searches the core category first, then each pack variant', () => {
    expect(categorySearchOrder('terrain')).toEqual(['terrain', 'wasted-terrain', 'frozen-terrain', 'peak-terrain']);
  });

  it('searches buildings-level1 immediately before buildings-static, for the core category and every pack', () => {
    expect(categorySearchOrder('buildings-static')).toEqual([
      'buildings-level1',
      'buildings-static',
      'wasted-buildings-level1',
      'wasted-buildings-static',
      'frozen-buildings-level1',
      'frozen-buildings-static',
      'peak-buildings-level1',
      'peak-buildings-static',
    ]);
  });

  it('keeps the peak pack out of the background prefetch, which only peak-style worlds load', () => {
    expect(['terrain', 'wasted-terrain', 'peak-terrain', 'peak-buildings-anim', 'showcase'].filter(isPrefetchedCategory)).toEqual([
      'terrain',
      'wasted-terrain',
      'showcase',
    ]);
  });

  it('keeps the animation categories out of the background prefetch, they load page by page for the clips the map draws', () => {
    expect(['buildings-anim', 'wasted-buildings-anim', 'frozen-buildings-anim', 'units-anim', 'wasted-terrain'].filter(isPrefetchedCategory)).toEqual([
      'wasted-terrain',
    ]);
  });

  it('leaves a non-buildings-static category (e.g. buildings-anim) unaffected by the level1 split', () => {
    expect(categorySearchOrder('buildings-anim')).toEqual(['buildings-anim', 'wasted-buildings-anim', 'frozen-buildings-anim', 'peak-buildings-anim']);
  });
});

describe('pagesForIndex', () => {
  it('does not pick up a pack category page for the core category of the same base name', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_E: {} }),
      '/atlas/wasted-terrain-0.json': manifest({ wasteland_E: {} }),
    });

    const terrainPages = pagesForIndex(index, 'terrain');
    const wastedPages = pagesForIndex(index, 'wasted-terrain');

    expect(terrainPages).toHaveLength(1);
    expect(terrainPages[0].manifest.frames.grasstile_E).toBeDefined();
    expect(terrainPages[0].manifest.frames.wasteland_E).toBeUndefined();

    expect(wastedPages).toHaveLength(1);
    expect(wastedPages[0].manifest.frames.wasteland_E).toBeDefined();
  });

  it('sorts multiple pages of the same category by page number', () => {
    const index = indexOf({
      '/atlas/terrain-1.json': manifest({ b: {} }),
      '/atlas/terrain-0.json': manifest({ a: {} }),
    });

    const pages = pagesForIndex(index, 'terrain');

    expect(pages.map((p) => Object.keys(p.manifest.frames)[0])).toEqual(['a', 'b']);
  });

  it('throws if a manifest has no matching webp page', () => {
    const index: AtlasPageIndex = { json: { '/atlas/terrain-0.json': manifest() }, webp: {} };

    expect(() => pagesForIndex(index, 'terrain')).toThrow(/no matching \.webp page/);
  });
});

// The live index (the vendored manifests, registered by the vitest setup) is scanned once per manifest version rather than
// once per lookup: a docs page looks up every frame of every clip it shows on each render.
describe('lookups on the live atlas', () => {
  it('reuses the page scan until another batch of manifests lands', () => {
    const first = pagesFor('terrain');
    expect(first.length).toBeGreaterThan(0);
    expect(pagesFor('terrain')).toBe(first);

    registerAtlasManifestsForTests({});

    expect(pagesFor('terrain')).not.toBe(first);
    expect(pagesFor('terrain')).toEqual(first);
  });

  it('reuses the showcase search order until another batch lands, and follows the showcase groups that are in', () => {
    const first = categorySearchOrder('showcase');
    expect(first).toContain('bog-showcase');
    expect(categorySearchOrder('showcase')).toBe(first);

    const removed = unregisterAtlasManifestsForTests('bog-showcase');
    let withoutBog;
    try {
      withoutBog = categorySearchOrder('showcase');
    } finally {
      registerAtlasManifestsForTests(removed);
    }

    expect(withoutBog).not.toContain('bog-showcase');
    expect(categorySearchOrder('showcase')).toEqual(first);
  });

  it('finds a frame whose manifest arrived after a lookup missed it', () => {
    const removed = unregisterAtlasManifestsForTests('terrain');
    const name = Object.keys(Object.values(removed)[0]!.frames)[0]!;
    let beforeArrival;
    try {
      beforeArrival = findAtlasFrame('terrain', name);
    } finally {
      registerAtlasManifestsForTests(removed);
    }

    expect(beforeArrival).toBeUndefined();
    expect(findAtlasFrame('terrain', name)).toBeDefined();
  });
});

describe('animUnitPagesIn', () => {
  function clip(family: string, orientation: string): AtlasClip {
    return { family, orientation } as AtlasClip;
  }
  const index = indexOf({
    '/atlas/buildings-anim-0.json': manifest({}, { a: clip('mill', 'SE'), b: clip('mill', 'E') }),
    '/atlas/buildings-anim-1.json': manifest({}, { c: clip('mill', 'SE'), d: clip('tree', '*') }),
    '/atlas/buildings-anim-2.json': manifest({}, { e: clip('tree', 'E'), f: clip('reindeerherder', 'NW') }),
    '/atlas/wasted-buildings-anim-0.json': manifest({}, { g: clip('mill', 'SE') }),
  });

  it('maps a family in one orientation to the pages that carry its clips', () => {
    const units = animUnitPagesIn(index, 'buildings-anim');
    expect(units.get('mill/SE')).toEqual([0, 1]);
    expect(units.get('mill/E')).toEqual([0]);
    expect(units.get('reindeerherder/NW')).toEqual([2]);
    expect(units.has('mill/NW')).toBe(false);
  });

  it('adds the pages of a family\'s billboard (*) clips to each of its orientations', () => {
    const units = animUnitPagesIn(index, 'buildings-anim');
    expect(units.get('tree/*')).toEqual([1]);
    expect(units.get('tree/E')).toEqual([1, 2]);
    // A unit with no clip of its own still finds the family's billboard pages.
    expect(pagesOfAnimUnit(units, 'tree/SW')).toEqual([1]);
    expect(pagesOfAnimUnit(units, 'unknown/SE')).toEqual([]);
  });

  it('ignores the level of a unit: a manifest scan knows none', () => {
    const units = animUnitPagesIn(index, 'buildings-anim');
    expect(pagesOfAnimUnit(units, 'mill/SE/3')).toEqual([0, 1]);
    expect(pagesOfAnimUnit(units, 'tree/SW/0')).toEqual([1]);
    expect(pagesOfAnimUnit(units, 'unknown/SE/2')).toEqual([]);
  });

  it('writes and reads a unit with and without a level', () => {
    expect(animUnit('mill', 'SE')).toBe('mill/SE');
    expect(animUnit('mill', 'SE', 0)).toBe('mill/SE/0');
    expect(parseAnimUnit('mill/SE')).toEqual({ family: 'mill', orientation: 'SE' });
    expect(parseAnimUnit('mill/SE/0')).toEqual({ family: 'mill', orientation: 'SE', level: 0 });
  });

  it('never mixes in another category\'s pages', () => {
    expect(animUnitPagesIn(index, 'wasted-buildings-anim').get('mill/SE')).toEqual([0]);
  });
});

describe('findFramesByPrefixIn', () => {
  const giant = { part: 'q1_r-1', axial: [1, -1] as [number, number], hex: [1, 0] as [number, number], offset: [150, 46] as [number, number] };

  it('lists the frames of a name prefix across the core and the peak pack, with their meta, each name once', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_SE_base: {}, peaks_pair_SE_level000_part_q0_r0: {} }),
      '/atlas/peak-terrain-0.json': manifest({
        peaks_pair_SE_level000_part_q0_r0: { frame: { x: 99, y: 99, w: 1, h: 1 } },
        'peaks_pair_SE_level000_part_q1_r-1': { bjarnoy: { family: 'peaks_pair', layer: 'top', giant } },
        peaks_pair_NW_level000_part_q0_r0: {},
      }),
    });

    const found = findFramesByPrefixIn(index, 'terrain', 'peaks_pair_SE_level000_part_q');

    expect(found.map((f) => f.name)).toEqual(['peaks_pair_SE_level000_part_q0_r0', 'peaks_pair_SE_level000_part_q1_r-1']);
    expect(found[0]!.rect.frame).toEqual({ x: 0, y: 0, w: 10, h: 10 });
    expect(found[0]!.meta).toBeUndefined();
    expect(found[1]!.meta?.giant).toEqual(giant);
    expect(found[1]!.rect.webpUrl).toBe('url:/atlas/peak-terrain-0.json');
  });

  it('returns nothing when no frame has the prefix', () => {
    const index = indexOf({ '/atlas/terrain-0.json': manifest({ grasstile_SE_base: {} }) });

    expect(findFramesByPrefixIn(index, 'terrain', 'peaks_pair_')).toEqual([]);
  });
});

describe('pages packed at 2x', () => {
  // A tile top as the 3D_assets packer writes it from a 1x tree and from a 2x (`_r100`) tree of the same render.
  const top1x = {
    frame: { x: 12, y: 30, w: 101, h: 87 },
    spriteSourceSize: { x: 47, y: 91, w: 101, h: 87 },
    sourceSize: { w: 200, h: 300 },
  };
  const top2x = {
    frame: { x: 24, y: 60, w: 202, h: 174 },
    spriteSourceSize: { x: 94, y: 182, w: 202, h: 174 },
    sourceSize: { w: 400, h: 600 },
  };
  const page2x = (frames: Parameters<typeof manifest>[0]): AtlasManifest => {
    const m = manifest(frames);
    return { ...m, meta: { ...m.meta, size: { w: 200, h: 200 }, scale: '2' } };
  };

  it('gives a frame on a 2x page in the same 1x px as its 1x twin, page size included', () => {
    const at1x = findFrameIn(indexOf({ '/atlas/terrain-0.json': manifest({ hut_SE: top1x }) }), 'terrain', 'hut_SE');
    const at2x = findFrameIn(indexOf({ '/atlas/terrain-0.json': page2x({ hut_SE: top2x }) }), 'terrain', 'hut_SE');

    expect(at2x).toEqual({ ...at1x, pageSize: { w: 100, h: 100 } });
  });

  it('lists frames by prefix on a 2x page in 1x px too', () => {
    const index = indexOf({ '/atlas/terrain-0.json': page2x({ hut_SE: top2x }) });

    const [found] = findFramesByPrefixIn(index, 'terrain', 'hut_');

    expect(found!.rect.spriteSourceSize).toEqual(top1x.spriteSourceSize);
    expect(found!.rect.sourceSize).toEqual(top1x.sourceSize);
  });
});

describe('findFrameIn', () => {
  it('resolves a frame from the core category without touching any pack', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_E: {} }),
      '/atlas/wasted-terrain-0.json': manifest({ grasstile_E: { frame: { x: 99, y: 99, w: 1, h: 1 } } }),
    });

    const found = findFrameIn(index, 'terrain', 'grasstile_E');

    expect(found?.frame).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });

  it('falls back to the wasted pack when the core category has no such frame', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_E: {} }),
      '/atlas/wasted-terrain-0.json': manifest({ wasteland_E: {} }),
    });

    const found = findFrameIn(index, 'terrain', 'wasteland_E');

    expect(found).toBeDefined();
  });

  it('returns undefined when neither the core category nor any pack has the frame', () => {
    const index = indexOf({ '/atlas/terrain-0.json': manifest({ grasstile_E: {} }) });

    expect(findFrameIn(index, 'terrain', 'nope')).toBeUndefined();
  });

  it('never crashes searching a category with no pack variant at all (e.g. showcase)', () => {
    const index = indexOf({ '/atlas/showcase-0.json': manifest({ hut_SE_level000: {} }) });

    expect(findFrameIn(index, 'showcase', 'hut_SE_level000')).toBeDefined();
    expect(findFrameIn(index, 'showcase', 'missing')).toBeUndefined();
  });

  it('also finds a frame parked in buildings-level1 when searching buildings-static (old atlas has no such page at all)', () => {
    const index = indexOf({
      '/atlas/buildings-level1-0.json': manifest({ archerybuilding_SE_level001: { frame: { x: 1, y: 1, w: 1, h: 1 } } }),
      '/atlas/buildings-static-0.json': manifest({ archerybuilding_SE_level000: {} }),
    });

    expect(findFrameIn(index, 'buildings-static', 'archerybuilding_SE_level001')?.frame).toEqual({ x: 1, y: 1, w: 1, h: 1 });
    expect(findFrameIn(index, 'buildings-static', 'archerybuilding_SE_level000')?.frame).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });

  it('resolves a bjarnoy.aliases entry to the target frame in the target category', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_E_base: { frame: { x: 7, y: 7, w: 2, h: 2 } } }),
      '/atlas/buildings-level1-0.json': {
        ...manifest({ archerybuilding_SE_base: {} }),
        meta: {
          image: 'page.webp',
          size: { w: 100, h: 100 },
          scale: '1',
          bjarnoy: {
            atlasVersion: 1,
            category: 'buildings-level1',
            sourceHash: 'x',
            tile: { w: 200, h: 300, topFaceY: 140, topFaceH: 92 },
            aliases: {
              archerybuilding_SE_ground_alias: { category: 'terrain', frame: 'grasstile_E_base', family: 'grasstile', layer: 'base' },
            },
          },
        },
      },
    });

    const found = findFrameIn(index, 'buildings-static', 'archerybuilding_SE_ground_alias');

    expect(found?.frame).toEqual({ x: 7, y: 7, w: 2, h: 2 });
  });

  it('returns undefined for an alias whose target frame does not exist', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({ grasstile_E_base: {} }),
      '/atlas/buildings-level1-0.json': {
        ...manifest({}),
        meta: {
          image: 'page.webp',
          size: { w: 100, h: 100 },
          scale: '1',
          bjarnoy: {
            atlasVersion: 1,
            category: 'buildings-level1',
            sourceHash: 'x',
            tile: { w: 200, h: 300, topFaceY: 140, topFaceH: 92 },
            aliases: {
              broken_alias: { category: 'terrain', frame: 'no_such_frame', family: 'grasstile', layer: 'base' },
            },
          },
        },
      },
    });

    expect(findFrameIn(index, 'buildings-static', 'broken_alias')).toBeUndefined();
  });
});

describe('findClipIn', () => {
  const clip = {
    name: 'wasteland_E_level000',
    family: 'wasteland',
    orientation: 'E',
    camera: 'E',
    layer: 'top',
    source_level: null,
    variant: null,
    pass_suffix: '',
    anim_type: 'loop' as const,
    playback: 'loop' as const,
    fps: 6,
    pause: 0,
    frame_count: 1,
    frame_padding: 2,
    frames: ['wasteland_E_level000_f00'],
    parts: [],
  };

  it('falls back to a pack category for a clip, resolving its frames from that same pack page', () => {
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({}),
      '/atlas/wasted-terrain-0.json': manifest(
        { wasteland_E_level000_f00: {} },
        { [clip.name]: clip },
      ),
    });

    const found = findClipIn(index, 'terrain', clip.name);

    expect(found).toBeDefined();
    expect(found?.frameRects).toHaveLength(1);
  });

  it('returns undefined when no category (core or pack) has the clip', () => {
    const index = indexOf({ '/atlas/terrain-0.json': manifest({}) });

    expect(findClipIn(index, 'terrain', clip.name)).toBeUndefined();
  });

  it('resolves an overlay clip\'s rest frame through the same category the clip was found in', () => {
    const overlayClip = {
      ...clip,
      name: 'sawmillriver_SE_level003',
      family: 'sawmillriver',
      frames: ['sawmillriver_SE_level003_f00'],
      overlay: true,
      rest: 'sawmillriver_SE_level003_rest',
    };
    const index = indexOf({
      '/atlas/terrain-0.json': manifest({}),
      '/atlas/wasted-terrain-0.json': manifest(
        {
          sawmillriver_SE_level003_f00: {},
          sawmillriver_SE_level003_rest: { frame: { x: 5, y: 5, w: 1, h: 1 } },
        },
        { [overlayClip.name]: overlayClip },
      ),
    });

    const found = findClipIn(index, 'terrain', overlayClip.name);

    expect(found?.restRect?.frame).toEqual({ x: 5, y: 5, w: 1, h: 1 });
  });

  it('leaves restRect undefined for a clip with no rest field (legacy, non-overlay clip)', () => {
    const index = indexOf({
      '/atlas/wasted-terrain-0.json': manifest({ wasteland_E_level000_f00: {} }, { [clip.name]: clip }),
    });

    const found = findClipIn(index, 'terrain', clip.name);

    expect(found).toBeDefined();
    expect(found?.restRect).toBeUndefined();
  });

  it('leaves restRect undefined when the named rest frame does not itself resolve', () => {
    const overlayClip = {
      ...clip,
      overlay: true,
      rest: 'missing_rest_frame',
    };
    const index = indexOf({
      '/atlas/wasted-terrain-0.json': manifest({ wasteland_E_level000_f00: {} }, { [clip.name]: overlayClip }),
    });

    const found = findClipIn(index, 'terrain', clip.name);

    expect(found?.restRect).toBeUndefined();
  });
});

describe('loadAtlasPackCategory', () => {
  it('resolves to an empty LoadedAtlas, without throwing, when the pack has no vendored pages', async () => {
    // A category no atlas ever ships, so this stays the real "zero pages"
    // code path whatever art is vendored (a real pack page would reach
    // Pixi's Assets.load, which needs a browser) — loadAtlasCategory throws
    // for the same case; loadAtlasPackCategory must not.
    const result = await loadAtlasPackCategory('wasted', 'no-such-category');

    expect(result).toEqual({ textures: {}, frameMeta: {}, clips: {} });
  });
});

describe('loadOptionalAtlasCategory', () => {
  it('resolves to an empty LoadedAtlas, without throwing, for a core category with no vendored pages (e.g. buildings-level1 on the older atlas)', async () => {
    const result = await loadOptionalAtlasCategory('no-such-core-category');

    expect(result).toEqual({ textures: {}, frameMeta: {}, clips: {} });
  });
});

describe('unloadAtlasCategory', () => {
  it('is a no-op for a category that was never loaded', async () => {
    await expect(unloadAtlasCategory('never-loaded-category')).resolves.toBeUndefined();
  });

  it('is a no-op for a loaded-but-empty pack category (no vendored pages, so no real Assets.unload call)', async () => {
    await loadAtlasPackCategory('wasted', 'no-such-category-2');
    await expect(unloadAtlasCategory('wasted-no-such-category-2')).resolves.toBeUndefined();
    // Dropped from the cache regardless — a later load re-resolves rather
    // than replaying a stale reference (verified indirectly: loading again
    // still resolves cleanly rather than throwing on a torn-down promise).
    await expect(loadAtlasPackCategory('wasted', 'no-such-category-2')).resolves.toEqual({
      textures: {},
      frameMeta: {},
      clips: {},
    });
  });
});

describe('loadAtlasCategory failure caching', () => {
  it('does not cache a rejected load, so a retry re-runs it instead of replaying the failure', async () => {
    // A core category with no vendored pages rejects (see loadAtlasCategory).
    const first = loadAtlasCategory('no-such-core-category-reject');
    await expect(first).rejects.toThrow(/no vendored pages/);
    // Let the eviction handler (attached to the same promise) run.
    await Promise.resolve();

    const second = loadAtlasCategory('no-such-core-category-reject');
    expect(second).not.toBe(first);
    await expect(second).rejects.toThrow(/no vendored pages/);
  });

  it('still shares one in-flight promise between concurrent callers', async () => {
    const a = loadAtlasCategory('no-such-core-category-inflight');
    const b = loadAtlasCategory('no-such-core-category-inflight');
    expect(b).toBe(a);
    await expect(a).rejects.toThrow();
  });
});
