import { describe, expect, it } from 'vitest';
import { Texture } from 'pixi.js';
import {
  baseTextureFor,
  buildTileTextures,
  clipVariantSlot,
  BOG_TEXTURE_KEYS,
  bogOrientationFor,
  bogVariantIn,
  bogTextureKey,
  campArtFor,
  drawnCampOf,
  classifyFamilyClips,
  classifyFamilyFrames,
  collapseLetteredLevels,
  giantArtFamilyFor,
  renumberTopVariants,
  riverArtFor,
  riverBuildingArtFor,
  riverTexturesFor,
  mergeTileTextures,
  normalizeBogFrames,
  textureKeyFor,
  topAnimFor,
  topAnimTextures,
  topTextureFor,
  RIVER_FAMILY,
  KEY_FAMILY,
  LAKE_PROP_VARIANT,
  MOUNTAIN_SHAPE_KEY,
  PALISADE_TEXTURE_KEY,
  UTGARD_WALL_TEXTURE_KEY,
  endgameDrawTile,
  palisadeArtFor,
  selectVariantFrames,
  type FamilyFrame,
  type TileTextures,
  keptOrientation,
  giantOrientationFor,
  giantTopTextureFor,
  peakBaseTextureFor,
  peakTopTextureFor,
  removeFamiliesFromTextures,
  staticFamilyFor,
} from './textures';
import { peakCoverage, type PeakPlacement } from './peakPieces';
import { PALISADE_FAMILY } from './palisadeTiles';
import { bend60OrientationOf, bendOrientationOf, TILE_ORIENTATIONS } from './types';
import type { BogTile, RiverTile, Tile, TileOrientation } from './types';
import { findAtlasClip, findAtlasFrame, swayFramesPerColumn, swayPeriodFrames, type AtlasClip, type LoadedAtlas } from './atlas';
import { clipFrameIndex, clipTimingOf, sharedClockPlayback } from './clipPlayback';

/** A plain-string-keyed stand-in for `OrientationMap<T[]>` (`wastedCoastalBase`'s shape), for tests that don't otherwise need real Textures. */
function emptyOrientationArrayMap(): Record<string, unknown[]> {
  return Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, []]));
}

// classifyFamilyFrames turns one family's raw atlas frame names into the
// base/baseIndexed/top shape TileTextures needs. Exercised here with plain
// strings as the "texture" value (rather than real Pixi Textures) since the
// function is deliberately generic over that value and has no Pixi
// dependency of its own — see its doc comment in textures.ts.
function frame(name: string, layer: FamilyFrame<string>['layer']): FamilyFrame<string> {
  return { name, layer, value: name };
}

// riverArtFor picks which art family (and rotation) a river tile renders
// with. Exercised directly here (rather than through loadTileTextures/
// riverTexturesFor) because Pixi's Assets.load needs a browser `document`
// this repo's node-environment vitest config doesn't provide — see
// riverArtFor's own export comment.
function riverTile(shape: RiverTile['shape'], inDirection: RiverTile['inDirections'][number] | null, outDirection: RiverTile['outDirection']): RiverTile {
  return { q: 0, r: 0, shape, inDirections: inDirection ? [inDirection] : [], outDirection };
}

// classifyFamilyClips turns one family's buildings-anim clips into a
// per-orientation, per-level lookup. Exercised with plain strings as the
// resolved frame value (via `resolveFrame`) for the same reason
// classifyFamilyFrames is above — no Pixi dependency of its own.
function clip(overrides: Partial<AtlasClip> & Pick<AtlasClip, 'name' | 'orientation' | 'frames'>): AtlasClip {
  return {
    family: 'sawmillriver',
    camera: overrides.orientation,
    layer: 'top',
    source_level: null,
    variant: null,
    pass_suffix: '',
    anim_type: 'loop',
    playback: 'loop',
    fps: 6,
    pause: 0,
    frame_count: overrides.frames.length,
    frame_padding: 2,
    parts: [],
    ...overrides,
  };
}

function resolveAll(name: string): string | undefined {
  return name;
}

describe('riverArtFor', () => {
  it('resolves a Bend60 tile (adjacent edges) to the bend60 family through bend60OrientationOf, the same file for either flow direction', () => {
    const forward = riverArtFor(riverTile('bend60', 'NE', 'NW'), null);
    const backward = riverArtFor(riverTile('bend60', 'NW', 'NE'), null);

    expect(forward).toEqual({ shape: 'bend60', orientation: bend60OrientationOf('NE', 'NW') });
    expect(backward.orientation).toBe(forward.orientation);
  });

  it('does not resolve a Bend60 tile to the plain bend family', () => {
    const result = riverArtFor(riverTile('bend60', 'NE', 'NW'), null);

    expect(result.shape).not.toBe('bend');
  });

  it('still resolves an ordinary Bend tile to the bend family, unaffected by bend60 existing', () => {
    const result = riverArtFor(riverTile('bend', 'NW', 'SW'), null);

    expect(result.shape).toBe('bend');
    expect(result.orientation).toBe(bendOrientationOf('NW', 'SW'));
  });

  it('resolves a representable Confluence tile through confluenceOrientationOf (y_narrow), not the untransformed fallback', () => {
    const tile: RiverTile = { q: 0, r: 0, shape: 'confluence', inDirections: ['SE', 'SW'], outDirection: 'NW' };
    const result = riverArtFor(tile, null);

    expect(result.shape).toBe('confluencenarrow');
    expect(result.orientation).toBe('E');
    // The untransformed fallback this used to always return.
    expect(result.orientation).not.toBe('NW');
  });

  it('draws two streams joining as the smallwide Y (narrow or wide) with the same rotation as the river Y', () => {
    const narrow: RiverTile = { q: 0, r: 0, shape: 'confluence', inDirections: ['SE', 'SW'], outDirection: 'NW', width: 'widen' };
    expect(riverArtFor(narrow, null)).toEqual({ shape: 'widen_yn', orientation: 'E' });
    const wide: RiverTile = { q: 0, r: 0, shape: 'confluence', inDirections: ['NW', 'SW'], outDirection: 'E', width: 'widen' };
    expect(riverArtFor(wide, null).shape).toBe('widen_yw');
  });

  it('picks the stream families for stream tiles, with the river tile rotation', () => {
    const straight = riverTile('straight', 'E', 'W');
    expect(riverArtFor({ ...straight, width: 'stream' }, null)).toEqual({
      shape: 'small_straight',
      orientation: riverArtFor(straight, null).orientation,
    });
    const bend = riverTile('bend', 'NW', 'SW');
    expect(riverArtFor({ ...bend, width: 'stream' }, null).shape).toBe('small_bend');
    const bend60 = riverTile('bend60', 'NE', 'NW');
    expect(riverArtFor({ ...bend60, width: 'stream' }, null).shape).toBe('small_bend60');
  });

  it('draws a widening straight from its stream (inflow) end and a widening mouth toward the sea', () => {
    const widen = { ...riverTile('straight', 'E', 'W'), width: 'widen' as const };
    expect(riverArtFor(widen, null)).toEqual({ shape: 'widen_straight', orientation: 'NW' });
    const mouth: RiverTile = { q: 0, r: 0, shape: 'mouth', inDirections: ['E'], outDirection: null, width: 'widen' };
    expect(riverArtFor(mouth, 'W')).toEqual({ shape: 'widen_straight', orientation: 'NW' });
  });

  it('draws a river meeting the sea head-on as a delta, but a bent mouth and a lava mouth as before', () => {
    const mouth: RiverTile = { q: 0, r: 0, shape: 'mouth', inDirections: ['E'], outDirection: null };
    expect(riverArtFor(mouth, 'W')).toEqual({ shape: 'delta', orientation: 'NW' });
    expect(riverArtFor(mouth, 'NW').shape).toBe('bend');
    expect(riverArtFor({ ...mouth, wasted: true }, 'W').shape).toBe('straight');
  });

  it('resolves a Confluence tile matching the wide junction (ywide), not the narrow one', () => {
    // E, NW, SW are mutually 120° apart — unrepresentable by y_narrow's
    // opposite-pair-plus-branch shape, but exactly ywide's own pattern.
    const tile: RiverTile = { q: 0, r: 0, shape: 'confluence', inDirections: ['NW', 'SW'], outDirection: 'E' };
    const result = riverArtFor(tile, null);

    expect(result.shape).toBe('confluencewide');
    expect(result.orientation).toBe('NW');
  });

  it('falls back to the untransformed outDirection for a Confluence angle neither asset can represent', () => {
    const tile: RiverTile = { q: 0, r: 0, shape: 'confluence', inDirections: ['E', 'NE'], outDirection: 'SW' };
    const result = riverArtFor(tile, null);

    expect(result.shape).toBe('confluencenarrow');
    expect(result.orientation).toBe('SW');
  });

  it('points Spring at a mountain-spring family, not the old flat rivertile_spring placeholder', () => {
    // Regression coverage for a bug where the live map rendered every
    // Spring river tile with a flat, undecorated pond-on-grass composite —
    // a placeholder from before the pack had proper mountain-spring art
    // (a spring bursting from a corrie/saddleback rock formation, matching
    // the lore: a spring rises on a mountain cluster). See buildingArt.ts's
    // matching docs-page fix for the same family swap.
    expect(RIVER_FAMILY.springcorrie).toBe('mountaintile_corrie_spring');
    expect(RIVER_FAMILY.springsaddleback).toBe('mountaintile_saddleback_spring');
    expect(Object.values(RIVER_FAMILY)).not.toContain('rivertile_spring');
  });

  it('resolves a Spring tile to whichever of the two spring-capable mountain shapes the caller asks for', () => {
    // Both art families actually get used, keyed on the caller's own
    // per-coordinate lookup (WorldModel.springShapeAt) — not one hardcoded
    // shape for every spring on the map.
    const tile = riverTile('spring', null, 'SW');

    expect(riverArtFor(tile, null, 'corrie').shape).toBe('springcorrie');
    expect(riverArtFor(tile, null, 'saddleback').shape).toBe('springsaddleback');
    // Defaults to corrie when the caller doesn't pass one.
    expect(riverArtFor(tile, null).shape).toBe('springcorrie');
  });
});

describe('KEY_FAMILY dedicated shrine, archery range and lumberjack art', () => {
  it('maps each building to its own dedicated family rather than a placeholder or legacy one', () => {
    expect(KEY_FAMILY.shrineofthor).toBe('torshrine');
    expect(KEY_FAMILY.shrineofullr).toBe('ullrshrine');
    expect(KEY_FAMILY.shrineofnjord).toBe('njordshrine');
    expect(KEY_FAMILY.archeryrange).toBe('archeryrange');
    // The plain lumberjack family is retired: its art is no longer packed, every lumberjack draws a biome family.
    expect(KEY_FAMILY.lumberjack).toBeUndefined();
  });
});

describe('KEY_FAMILY new building families (map fix #1)', () => {
  // These families' art already existed in the vendored pack and were
  // already wired into buildingArt.ts's docs-page previews — only the
  // world-map renderer's own lookup table was missing them, which drew
  // every one of these buildings as bare terrain on the settlement map.
  it('maps every land building added by this fix to its own art family', () => {
    expect(KEY_FAMILY.meadery).toBe('meadery');
    expect(KEY_FAMILY.townsquare).toBe('townsquare');
    expect(KEY_FAMILY.cropmill).toBe('cropmill');
    expect(KEY_FAMILY.smithy).toBe('smithy');
    expect(KEY_FAMILY.druidhut).toBe('druidhut');
    expect(KEY_FAMILY.cartworkshop).toBe('cartworkshop');
    expect(KEY_FAMILY.claybrickworks).toBe('claybrickworks');
  });

  it('maps the Siege Workshop to its own art family (3D_assets hextile147)', () => {
    expect(KEY_FAMILY.siegeworkshop).toBe('siegeworkshop');
  });

  it('quarry is deliberately left unmapped — its art depends on the mountain shape it is carved into', () => {
    expect(KEY_FAMILY.quarry).toBeUndefined();
  });

  it('maps the new Bend60 sawmill composite to its own family', () => {
    expect(KEY_FAMILY.sawmillbend60).toBe('sawmillbend60');
    expect(KEY_FAMILY.cropmillbend).toBe('cropmillbend');
  });

  it('never maps the grass/inland sawmill family — see textureKeyFor/riverBuildingArtFor\'s "never grass" guard', () => {
    expect(KEY_FAMILY.sawmill).toBeUndefined();
    expect(Object.values(KEY_FAMILY)).not.toContain('sawmill');
  });
});

describe('textureKeyFor: a Sawmill never resolves to the grass family', () => {
  it('falls back to sawmillriver when no riverArt override is given at all', () => {
    const tile: Tile = { q: 0, r: 0, terrain: 'grass', buildingType: 'sawmill' };
    expect(textureKeyFor(tile)).toBe('sawmillriver');
  });

  it('uses whatever key a riverArt override supplies', () => {
    const tile: Tile = { q: 0, r: 0, terrain: 'grass', buildingType: 'sawmill' };
    expect(textureKeyFor(tile, { key: 'sawmillbend60', orientation: 'NE' })).toBe('sawmillbend60');
  });
});

describe('riverBuildingArtFor on streams', () => {
  it('has no building art on a stream or widening tile', () => {
    const straight = { ...riverTile('straight', 'E', 'W') };
    expect(riverBuildingArtFor('sawmill', straight)).toBeDefined();
    expect(riverBuildingArtFor('sawmill', { ...straight, width: 'stream' })).toBeUndefined();
    expect(riverBuildingArtFor('cropmill', { ...straight, width: 'widen' })).toBeUndefined();
  });
});

describe('riverBuildingArtFor', () => {
  it('resolves a Sawmill on a straight river tile to sawmillriver, at the river art\'s own orientation', () => {
    const river = riverTile('straight', 'W', null);
    const result = riverBuildingArtFor('sawmill', river);
    const expected = riverArtFor(river, null);

    expect(result).toEqual({ key: 'sawmillriver', orientation: expected.orientation });
  });

  it('resolves a Sawmill on a (gentle) bend river tile to sawmillbend', () => {
    const river = riverTile('bend', 'NW', 'SW');
    const result = riverBuildingArtFor('sawmill', river);
    const expected = riverArtFor(river, null);

    expect(result).toEqual({ key: 'sawmillbend', orientation: expected.orientation });
  });

  it('resolves a Sawmill on a tight (bend60) river tile to sawmillbend60', () => {
    const river = riverTile('bend60', 'NE', 'NW');
    const result = riverBuildingArtFor('sawmill', river);
    const expected = riverArtFor(river, null);

    expect(result).toEqual({ key: 'sawmillbend60', orientation: expected.orientation });
  });

  it('is independent of the tile\'s own random orientation hash — it never takes a Tile at all, only the RiverTile', () => {
    // The whole point of this fix: a river building's channel is decided by
    // the river tile it stands on (in/out directions), not
    // worldGenerator.ts's per-hex orientationAt hash — riverBuildingArtFor's
    // signature enforces that structurally (no Tile parameter to read
    // .orientation off in the first place).
    const river = riverTile('straight', 'W', null);
    const result = riverBuildingArtFor('sawmill', river);
    expect(result?.orientation).toBe(riverArtFor(river, null).orientation);
  });

  it('resolves a Crop Mill on a straight river tile to cropmill', () => {
    const river = riverTile('straight', 'E', null);
    const result = riverBuildingArtFor('cropmill', river);
    const expected = riverArtFor(river, null);

    expect(result).toEqual({ key: 'cropmill', orientation: expected.orientation });
  });

  it('resolves a Crop Mill on a (gentle) bend river tile to cropmillbend, at the river art\'s own orientation', () => {
    const river = riverTile('bend', 'NW', 'SW');
    const expected = riverArtFor(river, null);
    expect(riverBuildingArtFor('cropmill', river)).toEqual({ key: 'cropmillbend', orientation: expected.orientation });
  });

  it('refuses a Crop Mill on a tight (bend60) river tile — its art has no composite for it', () => {
    const river = riverTile('bend60', 'NW', 'SW');
    expect(riverBuildingArtFor('cropmill', river)).toBeUndefined();
  });

  it('refuses a Sawmill on a shape with no matching art (spring/confluence/mouth)', () => {
    for (const shape of ['spring', 'confluence', 'mouth'] as const) {
      const river = riverTile(shape, 'E', 'W');
      expect(riverBuildingArtFor('sawmill', river)).toBeUndefined();
    }
  });

  it('is a no-op for every other building type', () => {
    const river = riverTile('straight', 'E', null);
    expect(riverBuildingArtFor('reindeerherder', river)).toBeUndefined();
  });
});

describe('classifyFamilyFrames', () => {
  it('splits a base/top family with a single, level-invariant base into plain base + indexed top', () => {
    const result = classifyFamilyFrames([
      frame('storagebuilding_SE_base', 'base'),
      frame('storagebuilding_SE_level000', 'top'),
      frame('storagebuilding_SE_level001', 'top'),
      frame('storagebuilding_NE_base', 'base'),
      frame('storagebuilding_NE_level000', 'top'),
      frame('storagebuilding_NE_level001', 'top'),
    ]);

    expect(result.base?.SE).toBe('storagebuilding_SE_base');
    expect(result.baseIndexed).toBeUndefined();
    expect(result.top?.SE).toEqual(['storagebuilding_SE_level000', 'storagebuilding_SE_level001']);
    expect(result.top?.NE).toEqual(['storagebuilding_NE_level000', 'storagebuilding_NE_level001']);
  });

  it('infers an indexed base (no per-family rule needed) once more than one level shows up for an orientation', () => {
    const result = classifyFamilyFrames([
      frame('fisherhut_SE_level000_base', 'base'),
      frame('fisherhut_SE_level001_base', 'base'),
      frame('fisherhut_SE_level000', 'top'),
      frame('fisherhut_SE_level001', 'top'),
    ]);

    expect(result.base).toBeUndefined();
    expect(result.baseIndexed?.SE).toEqual(['fisherhut_SE_level000_base', 'fisherhut_SE_level001_base']);
    expect(result.top?.SE).toEqual(['fisherhut_SE_level000', 'fisherhut_SE_level001']);
  });

  it('treats a "composite" (un-split) family as its base, with no top', () => {
    const result = classifyFamilyFrames([
      frame('sandtile_SE', 'composite'),
      frame('sandtile_NE', 'composite'),
    ]);

    expect(result.base?.SE).toBe('sandtile_SE');
    expect(result.top).toBeUndefined();
  });

  it('orders a terrain variant family as [plain-or-000, variant000, variant001, ...]', () => {
    const result = classifyFamilyFrames([
      frame('grasstile_SE', 'top'),
      frame('grasstile_SE_variant000', 'top'),
      frame('grasstile_SE_variant001', 'top'),
      frame('grasstile_SE_base', 'base'),
    ]);

    expect(result.top?.SE).toEqual(['grasstile_SE', 'grasstile_SE_variant000', 'grasstile_SE_variant001']);
    expect(result.base?.SE).toBe('grasstile_SE_base');
  });

  it('coastal water variants (indexed, composite/base only, no top) become baseIndexed', () => {
    const result = classifyFamilyFrames([
      frame('coastalwatertile_SE', 'composite'),
      frame('coastalwatertile_SE_variant000', 'composite'),
      frame('coastalwatertile_SE_variant001', 'composite'),
    ]);

    expect(result.baseIndexed?.SE).toEqual([
      'coastalwatertile_SE',
      'coastalwatertile_SE_variant000',
      'coastalwatertile_SE_variant001',
    ]);
    expect(result.top).toBeUndefined();
  });

  it('returns an empty result for a family with no frames at all (no art in the pack)', () => {
    const result = classifyFamilyFrames([]);

    expect(result.base).toBeUndefined();
    expect(result.baseIndexed).toBeUndefined();
    expect(result.top).toBeUndefined();
  });

  it('throws if an indexed sequence has a gap (e.g. level000 and level002 but no level001)', () => {
    expect(() =>
      classifyFamilyFrames([
        frame('storagebuilding_SE_level000', 'top'),
        frame('storagebuilding_SE_level002', 'top'),
      ]),
    ).toThrow(/missing index 1/);
  });

  // `sparse: true` is the buildings-level1/buildings-static split's own
  // opt-in — a family's frames are genuinely incomplete while only one of
  // the two atlases has loaded (see buildTileTextures's own `sparse`
  // parameter), which is not the same thing as a broken render pass.
  describe('sparse mode', () => {
    it('does not throw when only a single, non-zero index is present (the buildings-level1-only case)', () => {
      const result = classifyFamilyFrames([frame('storagebuilding_SE_level001', 'top')], { sparse: true });

      expect(result.top?.SE).toEqual([undefined, 'storagebuilding_SE_level001']);
    });

    it('does not throw for a genuine middle gap either, leaving a hole instead (the buildings-static-only case, missing level1)', () => {
      const result = classifyFamilyFrames(
        [
          frame('storagebuilding_SE_level000', 'top'),
          frame('storagebuilding_SE_level002', 'top'),
          frame('storagebuilding_SE_level003', 'top'),
        ],
        { sparse: true },
      );

      expect(result.top?.SE).toEqual(['storagebuilding_SE_level000', undefined, 'storagebuilding_SE_level002', 'storagebuilding_SE_level003']);
    });

    it('defaults to strict (throwing) when the option is omitted, unchanged from before sparse mode existed', () => {
      expect(() => classifyFamilyFrames([frame('storagebuilding_SE_level001', 'top')])).toThrow(/missing index 0/);
    });

    it('still returns a fully dense array unchanged when the input has no gap at all', () => {
      const result = classifyFamilyFrames(
        [frame('storagebuilding_SE_level000', 'top'), frame('storagebuilding_SE_level001', 'top')],
        { sparse: true },
      );

      expect(result.top?.SE).toEqual(['storagebuilding_SE_level000', 'storagebuilding_SE_level001']);
    });
  });

  // The packer also emits the family's shared, unsuffixed `<family>_<O>_base`. Where leveled bases exist (the dockyard's differ per
  // level), it must not take index 0: that is level 0's slot (the construction site), and the level1 atlas's copy would stay there
  // once the static atlas brings the real `level000_base` (mergeKeyedArrays keeps the earlier load's entry).
  describe('shared base next to leveled bases', () => {
    it('leaves index 0 for level000_base instead of filling it with the unsuffixed base', () => {
      const level1Only = classifyFamilyFrames(
        [frame('dockyard_SE_base', 'base'), frame('dockyard_SE_level001_base', 'base'), frame('dockyard_SE_level001', 'top')],
        { sparse: true },
      );

      expect(level1Only.baseIndexed?.SE).toEqual([undefined, 'dockyard_SE_level001_base']);
    });

    it('keeps level000_base at index 0 in one strict frame pool where the shared base is listed after it', () => {
      const result = classifyFamilyFrames([
        frame('dockyard_SE_level000_base', 'base'),
        frame('dockyard_SE_level001_base', 'base'),
        frame('dockyard_SE_base', 'base'),
      ]);

      expect(result.baseIndexed?.SE).toEqual(['dockyard_SE_level000_base', 'dockyard_SE_level001_base']);
    });

    it('still reads the unsuffixed base as the family base when no leveled base exists', () => {
      const result = classifyFamilyFrames([frame('farm_SE_base', 'base'), frame('farm_SE_level001', 'top')], { sparse: true });

      expect(result.base?.SE).toBe('farm_SE_base');
      expect(result.baseIndexed).toBeUndefined();
    });

    it('keeps a terrain\'s plain base at index 0 beside its variants', () => {
      const result = classifyFamilyFrames([frame('grasstile_SE_base', 'base'), frame('grasstile_SE_variant000_base', 'base')]);

      expect(result.baseIndexed?.SE).toEqual(['grasstile_SE_base', 'grasstile_SE_variant000_base']);
    });

    it('draws the construction base for a level 0 dockyard once buildings-level1 and buildings-static are merged', () => {
      const level1 = classifyFamilyFrames(
        [frame('dockyard_SE_base', 'base'), frame('dockyard_SE_level001_base', 'base'), frame('dockyard_SE_level001', 'top')],
        { sparse: true },
      );
      const statics = classifyFamilyFrames(
        [
          frame('dockyard_SE_level000_base', 'base'),
          frame('dockyard_SE_level002_base', 'base'),
          frame('dockyard_SE_level000', 'top'),
          frame('dockyard_SE_level002', 'top'),
        ],
        { sparse: true },
      );
      const wrap = (c: typeof level1) =>
        ({ base: {}, baseIndexed: { harbour: c.baseIndexed }, top: { harbour: c.top }, animTop: {}, wastedCoastalBase: emptyOrientationArrayMap(), wastedCoastalTop: emptyOrientationArrayMap(), lavaRiverBase: {}, lavaRiverTop: {}, giants: {}, giantAnims: {} }) as unknown as TileTextures;

      const merged = mergeTileTextures(wrap(level1), wrap(statics));

      expect(merged.baseIndexed.harbour?.SE).toEqual(['dockyard_SE_level000_base', 'dockyard_SE_level001_base', 'dockyard_SE_level002_base']);
    });
  });
});

describe('classifyFamilyClips', () => {
  it('keys a clip by its exact level and orientation', () => {
    const result = classifyFamilyClips(
      [clip({ name: 'sawmillriver_SE_level003', orientation: 'SE', frames: ['f00', 'f01'] })],
      resolveAll,
    );

    expect(result.SE.get(3)).toEqual({ textures: ['f00', 'f01'], fps: 6, playback: 'loop', pause: 0 });
    expect(result.SE.get(4)).toBeUndefined();
    expect(result.NE.size).toBe(0);
  });

  it('sparse — only the levels/orientations a clip exists for get an entry, everything else stays absent', () => {
    const result = classifyFamilyClips(
      [
        clip({ name: 'sawmillriver_SE_level003', orientation: 'SE', frames: ['f00'] }),
        clip({ name: 'sawmillriver_SE_level004', orientation: 'SE', frames: ['f00'] }),
      ],
      resolveAll,
    );

    expect(result.SE.get(0)).toBeUndefined();
    expect(result.SE.get(1)).toBeUndefined();
    expect(result.SE.get(2)).toBeUndefined();
    expect(result.SE.get(3)).toBeDefined();
    expect(result.SE.get(4)).toBeDefined();
  });

  it('drops a lettered alternate pass (e.g. level004a) rather than colliding it with the plain level004', () => {
    const result = classifyFamilyClips(
      [
        clip({ name: 'cropmill_E_level004', orientation: 'E', frames: ['plain'] }),
        clip({ name: 'cropmill_E_level004a', orientation: 'E', frames: ['alt'] }),
      ],
      resolveAll,
    );

    expect(result.E.get(4)?.textures).toEqual(['plain']);
  });

  it('drops a clip whose frames do not all resolve (e.g. a page that failed to parse)', () => {
    const result = classifyFamilyClips(
      [clip({ name: 'sawmillriver_SE_level003', orientation: 'SE', frames: ['f00', 'missing'] })],
      (name) => (name === 'missing' ? undefined : name),
    );

    expect(result.SE.get(3)).toBeUndefined();
  });

  describe('two loops (ambient + action)', () => {
    const ambient = clip({
      name: 'lumberjack_SE_level004',
      orientation: 'SE',
      frames: ['amb_f00', 'amb_f01'],
      overlay: true,
      rest: 'lumberjack_SE_level004_rest',
      loop: 'ambient',
      action: 'lumberjack_SE_level004_action',
    });
    const action = clip({
      name: 'lumberjack_SE_level004_action',
      orientation: 'SE',
      frames: ['act_f00', 'act_f01', 'act_f02'],
      fps: 8,
      pause: 6,
      overlay: true,
      rest: 'lumberjack_SE_level004_rest',
      loop: 'action',
      ambient: 'lumberjack_SE_level004',
    });

    it("attaches an action clip to its level's ambient entry instead of dropping it, whichever comes first", () => {
      for (const clips of [
        [ambient, action],
        [action, ambient],
      ]) {
        const entry = classifyFamilyClips(clips, resolveAll).SE.get(4);
        expect(entry?.textures).toEqual(['amb_f00', 'amb_f01']);
        expect(entry?.rest).toBe('lumberjack_SE_level004_rest');
        expect(entry?.action).toEqual({ textures: ['act_f00', 'act_f01', 'act_f02'], fps: 8, playback: 'loop', pause: 6 });
      }
    });

    it('gives an action-only level an entry with no ambient frames, its rest image and its action', () => {
      const entry = classifyFamilyClips([{ ...action, ambient: null }], resolveAll).SE.get(4);
      expect(entry?.textures).toEqual([]);
      expect(entry?.rest).toBe('lumberjack_SE_level004_rest');
      expect(entry?.action?.textures).toEqual(['act_f00', 'act_f01', 'act_f02']);
    });

    it('keeps the ambient loop playing when the action clip does not resolve', () => {
      const entry = classifyFamilyClips([ambient, action], (name) => (name === 'act_f01' ? undefined : name)).SE.get(4);
      expect(entry?.textures).toEqual(['amb_f00', 'amb_f01']);
      expect(entry?.action).toBeUndefined();
    });
  });

  it('returns an all-empty result for no clips at all (no animation for this family)', () => {
    const result = classifyFamilyClips([], resolveAll);

    for (const orientation of ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const) {
      expect(result[orientation].size).toBe(0);
    }
  });

  it('never matches a giant clip name (its own classifyGiantClips path handles those, not this one)', () => {
    // A giant clip's name always ends in `_part<DIR>` after the level
    // digits (e.g. `giantshrine_E_level000_partC`), so ANIM_LEVEL_RE's
    // end-anchored `_level(\d{3})$` never matches it — this is the actual
    // mechanism (checked directly, not just asserted) that keeps giant
    // clips from leaking into the regular per-TextureKey animTop map built
    // in buildTileTextures (see TileTextures.giantAnims's own doc comment).
    const result = classifyFamilyClips(
      [clip({ name: 'giantshrine_E_level000_partC', orientation: 'E', frames: ['f00'], family: 'giantshrine' })],
      resolveAll,
    );

    expect(result.E.get(0)).toBeUndefined();
    for (const orientation of ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const) {
      expect(result[orientation].size).toBe(0);
    }
  });

  // 3D_assets PR #92: an overlay clip's frames carry only the moving parts —
  // it must resolve its own `rest` image alongside its frames, or the whole
  // clip is dropped (same "unresolved frame" degrade the plain-frame case
  // already had), never drawn parts-only with no rest underneath it.
  it('attaches the resolved rest texture for an overlay clip', () => {
    const result = classifyFamilyClips(
      [
        clip({
          name: 'sawmillriver_SE_level003',
          orientation: 'SE',
          frames: ['f00', 'f01'],
          overlay: true,
          rest: 'sawmillriver_SE_level003_rest',
        }),
      ],
      resolveAll,
    );

    expect(result.SE.get(3)).toEqual({
      textures: ['f00', 'f01'],
      fps: 6,
      playback: 'loop',
      pause: 0,
      rest: 'sawmillriver_SE_level003_rest',
    });
  });

  it("carries the clip's pause through to the map clip, so the map can hold its last frame", () => {
    const result = classifyFamilyClips(
      [clip({ name: 'torshrine_SE_level003', orientation: 'SE', frames: ['f00', 'f01'], fps: 12, pause: 8 })],
      resolveAll,
    );

    expect(result.SE.get(3)?.pause).toBe(8);
  });

  it('drops an overlay clip whose rest frame does not resolve', () => {
    const result = classifyFamilyClips(
      [
        clip({
          name: 'sawmillriver_SE_level003',
          orientation: 'SE',
          frames: ['f00'],
          overlay: true,
          rest: 'missing_rest',
        }),
      ],
      (name) => (name === 'missing_rest' ? undefined : name),
    );

    expect(result.SE.get(3)).toBeUndefined();
  });

  it('drops an overlay clip that names no rest frame at all', () => {
    const result = classifyFamilyClips(
      [clip({ name: 'sawmillriver_SE_level003', orientation: 'SE', frames: ['f00'], overlay: true })],
      resolveAll,
    );

    expect(result.SE.get(3)).toBeUndefined();
  });

  it('leaves a non-overlay clip unchanged — no rest field, unaffected by overlay support existing', () => {
    const result = classifyFamilyClips(
      [clip({ name: 'sawmillriver_SE_level003', orientation: 'SE', frames: ['f00', 'f01'] })],
      resolveAll,
    );

    expect(result.SE.get(3)).toEqual({ textures: ['f00', 'f01'], fps: 6, playback: 'loop', pause: 0 });
    expect(result.SE.get(3)?.rest).toBeUndefined();
  });
});

// topAnimTextures is the pure decision HexMapRenderer.ts's pooled
// base/overlay-sprite bookkeeping is built on (see its own doc comment) —
// exercised directly here with plain strings, no Pixi/sprite pool involved.
describe('topAnimTextures', () => {
  it('puts the rest image on base and the current frame on overlay for an overlay clip', () => {
    expect(topAnimTextures({ textures: ['f0', 'f1', 'f2'], rest: 'rest' }, 1)).toEqual({
      base: 'rest',
      overlay: 'f1',
    });
  });

  it('puts the current frame straight on base, with no overlay, for a legacy clip (no rest)', () => {
    expect(topAnimTextures({ textures: ['f0', 'f1', 'f2'] }, 1)).toEqual({ base: 'f1' });
    expect(topAnimTextures({ textures: ['f0', 'f1', 'f2'] }, 1).overlay).toBeUndefined();
  });

  it("base never changes across frames for an overlay clip — only overlay does", () => {
    const clipWithRest = { textures: ['f0', 'f1', 'f2'], rest: 'rest' };
    expect(topAnimTextures(clipWithRest, 0).base).toBe('rest');
    expect(topAnimTextures(clipWithRest, 2).base).toBe('rest');
    expect(topAnimTextures(clipWithRest, 0).overlay).toBe('f0');
    expect(topAnimTextures(clipWithRest, 2).overlay).toBe('f2');
  });
});

// renumberTopVariants fixes a genuine gap in the vendored art pack: wasteland/
// deadforest/blacksand's top variants are numbered starting at _variant001
// with no _variant000 at all, which classifyFamilyFrames would otherwise
// reject outright (see GAPPY_VARIANT_FAMILIES' own doc comment, and the
// "throws on a real gap" test above that this deliberately doesn't disturb).
describe('renumberTopVariants', () => {
  it('closes a plain+variant001 gap into contiguous 0/1 indices', () => {
    const frames = [frame('wasteland_E', 'top'), frame('wasteland_E_variant001', 'top')];

    const classified = classifyFamilyFrames(renumberTopVariants(frames));

    expect(classified.top?.E).toEqual(['wasteland_E', 'wasteland_E_variant001']);
  });

  it('closes a wider gap (plain + variant001..005) into 0..5', () => {
    const frames = [
      frame('wasteland_E', 'top'),
      frame('wasteland_E_variant001', 'top'),
      frame('wasteland_E_variant002', 'top'),
      frame('wasteland_E_variant003', 'top'),
      frame('wasteland_E_variant004', 'top'),
      frame('wasteland_E_variant005', 'top'),
    ];

    const classified = classifyFamilyFrames(renumberTopVariants(frames));

    expect(classified.top?.E.length).toBe(6);
  });

  it('leaves base/composite frames untouched, only renumbering top', () => {
    const frames = [frame('wasteland_E_base', 'base'), frame('wasteland_E', 'top'), frame('wasteland_E_variant001', 'top')];

    const classified = classifyFamilyFrames(renumberTopVariants(frames));

    expect(classified.base?.E).toBe('wasteland_E_base');
    expect(classified.top?.E).toEqual(['wasteland_E', 'wasteland_E_variant001']);
  });

  it('is a no-op for an already-contiguous family (does not disturb the real-gap-detection test above)', () => {
    const frames = [frame('grasstile_E', 'top'), frame('grasstile_E_variant000', 'top'), frame('grasstile_E_variant001', 'top')];

    const classified = classifyFamilyFrames(renumberTopVariants(frames));

    expect(classified.top?.E).toEqual(['grasstile_E', 'grasstile_E_variant000', 'grasstile_E_variant001']);
  });
});

describe('collapseLetteredLevels', () => {
  it('drops a lettered alternate pass when the level also has a plain frame (cropmill_E_level004/level004a)', () => {
    const frames = [
      frame('cropmill_E_level004', 'top'),
      frame('cropmill_E_level004a', 'top'),
      frame('cropmill_E_level004_base', 'base'),
      frame('cropmill_E_level004a_base', 'base'),
    ];

    const collapsed = collapseLetteredLevels(frames);

    expect(collapsed.map((f) => f.name).sort()).toEqual(['cropmill_E_level004', 'cropmill_E_level004_base'].sort());
  });

  it('stands the last lettered pass in for a level with no plain frame at all (townsquare_E_level000a/000b)', () => {
    const frames = [frame('townsquare_E_level000a', 'top'), frame('townsquare_E_level000b', 'top'), frame('townsquare_E_level001', 'top')];

    const collapsed = collapseLetteredLevels(frames);
    const classified = classifyFamilyFrames(collapsed);

    // townsquare_E_level000b (the later, more-finished construction stage)
    // wins over 000a, standing in for the level's plain frame.
    expect(collapsed.find((f) => f.name === 'townsquare_E_level000')?.value).toBe('townsquare_E_level000b');
    expect(classified.top?.E.length).toBe(2); // levels 000, 001 — contiguous, no missing-index throw
  });

  it('leaves ordinary frames (no level suffix at all) untouched', () => {
    const frames = [frame('grasstile_E', 'top'), frame('grasstile_E_variant000', 'top')];

    expect(collapseLetteredLevels(frames)).toEqual(frames);
  });
});

describe('textureKeyFor wasted-island mapping', () => {
  function wastedTile(terrain: Tile['terrain'], wasted = true): Tile {
    return { q: 0, r: 0, terrain, wasted };
  }

  it('maps grass/forest/sand to their wasted art families', () => {
    expect(textureKeyFor(wastedTile('grass'))).toBe('wasteland');
    expect(textureKeyFor(wastedTile('forest'))).toBe('deadforest');
    expect(textureKeyFor(wastedTile('sand'))).toBe('blacksand');
  });

  it('maps a wasted mountain to the jagged ash mountain and wasted open sea to taintedwater', () => {
    expect(textureKeyFor(wastedTile('mountain'))).toBe('wastedmountain');
    // WorldModel.getTile never actually produces this combination (it only
    // ever sets Tile.wasted on wasted land, or on coastal water bordering
    // it — see WASTED_TEXTURE_KEY's own doc comment); the docs page's
    // StaticWorldModel (buildIslandTiles) is the one real caller that does.
    expect(textureKeyFor(wastedTile('sea'))).toBe('taintedwater');
  });

  it('does not remap an unwasted tile', () => {
    expect(textureKeyFor(wastedTile('grass', false))).toBe('grass');
  });

  it('a building on a tile still takes priority over the wasted mapping', () => {
    const tile: Tile = { q: 0, r: 0, terrain: 'grass', wasted: true, buildingType: 'reindeerherder' };
    expect(textureKeyFor(tile)).toBe('reindeerherder');
  });
});

describe('textureKeyFor inland lakes', () => {
  it('draws an inland lake with the sea art, wasted or not', () => {
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'inlandlake' })).toBe('sea');
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'inlandlake', isCoastalWater: true })).toBe('sea');
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'inlandlake', wasted: true })).toBe('taintedwater');
  });

  it('keeps a Fishing Hut on an inland lake on the coastal fishing hut art', () => {
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'inlandlake', isCoastalWater: true, buildingType: 'fishinghut' })).toBe('fishinghut');
  });

  it('draws the coastal-water base art for an inland-lake hex beside land, like the sea there', () => {
    const base = (name: string) => Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, [name]]));
    const textures = {
      base: {},
      baseIndexed: {},
      top: {},
      animTop: {},
      coastalBase: base('coastal-base'),
      coastalTop: base('coastal-top'),
      wastedCoastalBase: base('wasted-coastal-base'),
      wastedCoastalTop: base('wasted-coastal-top'),
    } as unknown as TileTextures;
    const lake: Tile = { q: 0, r: 0, terrain: 'inlandlake', isCoastalWater: true, variant: 0, orientation: 'E' };
    const sea: Tile = { ...lake, terrain: 'sea' };

    expect(baseTextureFor(textures, lake)).toBe(baseTextureFor(textures, sea));
    expect(baseTextureFor(textures, lake)).toBe('coastal-base');
  });
});

describe('a building whose own atlas family is not loaded yet', () => {
  const perRotation = <T>(value: T) => Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, value]));
  const textures = {
    base: { sea: perRotation('sea-base'), wasteland: perRotation('wasteland-base'), grass: perRotation('grass-base') },
    baseIndexed: { bog: perRotation(['bog-base']) },
    top: {},
    animTop: {},
    coastalBase: perRotation(['coastal-base']),
    coastalTop: perRotation(['coastal-top']),
    wastedCoastalBase: perRotation(['wasted-coastal-base']),
    wastedCoastalTop: perRotation(['wasted-coastal-top']),
  } as unknown as TileTextures;
  const tile = (extra: Partial<Tile>): Tile => ({ q: 0, r: 0, terrain: 'grass', variant: 0, orientation: 'NW', ...extra });

  it('draws a Fishing Hut on a coastal inland lake hex with the coastal water base', () => {
    const hut = tile({ terrain: 'inlandlake', isCoastalWater: true, buildingType: 'fishinghut' });
    expect(baseTextureFor(textures, hut)).toBe('coastal-base');
  });

  it('draws a Fishing Hut on an open inland lake hex with the sea base', () => {
    const hut = tile({ terrain: 'inlandlake', buildingType: 'fishinghut' });
    expect(baseTextureFor(textures, hut)).toBe('sea-base');
  });

  it('draws a bog building on the bog moss base, not a missing terrain base', () => {
    const tower = tile({ buildingType: 'tower', bog: { kind: 'bog' } as Tile['bog'] });
    expect(baseTextureFor(textures, tower)).toBe('bog-base');
  });

  it('draws a building on wasted ground with the wasted base', () => {
    expect(baseTextureFor(textures, tile({ wasted: true, buildingType: 'lumberjack' }))).toBe('wasteland-base');
  });
});

describe('living mountain shapes', () => {
  const FAMILIES = ['mountaintile', 'mountaintile_table', 'mountaintile_saddleback', 'mountaintile_corrie'];
  const mountain = (variant: number, extra: Partial<Tile> = {}): Tile => ({ q: 0, r: 0, terrain: 'mountain', orientation: 'E', variant, ...extra });

  // A one-frame-per-rotation family, as the atlas ships each shape: tagged with its key so a test sees which family drew.
  function fixture(): TileTextures {
    const perRotation = (tag: string) => Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, [`${tag}-top`]]));
    const baseOf = (tag: string) => Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, `${tag}-base`]));
    const keys = MOUNTAIN_SHAPE_KEY;
    return {
      base: Object.fromEntries(keys.map((k) => [k, baseOf(k)])),
      baseIndexed: {},
      top: Object.fromEntries(keys.map((k) => [k, perRotation(k)])),
      animTop: {},
    } as unknown as TileTextures;
  }

  it('maps the four shapes to the four atlas families, in the backend MountainShape order', () => {
    expect(MOUNTAIN_SHAPE_KEY.map((k) => KEY_FAMILY[k])).toEqual(FAMILIES);
  });

  it('picks the shape key by the tile variant', () => {
    expect([0, 1, 2, 3].map((v) => textureKeyFor(mountain(v)))).toEqual([...MOUNTAIN_SHAPE_KEY]);
  });

  it('draws the shape family on both layers, not the cone, for variants 1-3', () => {
    const textures = fixture();
    for (const key of MOUNTAIN_SHAPE_KEY) {
      const tile = mountain(MOUNTAIN_SHAPE_KEY.indexOf(key));
      expect(baseTextureFor(textures, tile)).toBe(`${key}-base`);
      expect(topTextureFor(textures, tile)).toBe(`${key}-top`);
    }
  });

  it('keeps a wasted mountain, a building on a mountain and a river art override on their own art', () => {
    expect(textureKeyFor(mountain(2, { wasted: true }))).toBe('wastedmountain');
    expect(textureKeyFor(mountain(2, { buildingType: 'quarry' }))).toBe('quarry');
    expect(textureKeyFor(mountain(2), { key: 'sawmillbend60', orientation: 'E' })).toBe('sawmillbend60');
  });
});

// baseTextureFor's wasted-mountain/giant base swap — a minimal, hand-rolled
// TileTextures fixture (plain strings standing in for real Pixi Textures,
// same reasoning riverTexturesFor's own fixture above uses).
describe('baseTextureFor wasted mountain/giant base', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }

  function fixture(): TileTextures {
    return {
      base: {
        mountain: orientationMap('green-mountain-base' as unknown as never),
        grass: orientationMap('green-grass-base' as unknown as never),
        wasteland: orientationMap('wasteland-base' as unknown as never),
        wastedmountain: orientationMap('jagged-mountain-base' as unknown as never),
        sea: orientationMap('green-sea-base' as unknown as never),
        taintedwater: orientationMap('taintedwater-base' as unknown as never),
      },
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      baseIndexed: {},
      top: {},
      animTop: {},
      riverBase: {
        straight: orientationMap('r' as unknown as never),
        straight_meander: orientationMap('r' as unknown as never),
        straight_island: orientationMap('r' as unknown as never),
        bend: orientationMap('r' as unknown as never),
        bend_meander: orientationMap('r' as unknown as never),
        bend_island: orientationMap('r' as unknown as never),
        bend60: orientationMap('r' as unknown as never),
        bend60_loop: orientationMap('r' as unknown as never),
        springcorrie: orientationMap('r' as unknown as never),
        springsaddleback: orientationMap('r' as unknown as never),
        confluencenarrow: orientationMap('r' as unknown as never),
        confluencewide: orientationMap('r' as unknown as never),
        small_straight: orientationMap('r' as unknown as never),
        small_straight_meander: orientationMap('r' as unknown as never),
        small_bend: orientationMap('r' as unknown as never),
        small_bend_meander: orientationMap('r' as unknown as never),
        small_bend60: orientationMap('r' as unknown as never),
        small_bend60_loop: orientationMap('r' as unknown as never),
        widen_straight: orientationMap('r' as unknown as never),
        widen_yn: orientationMap('r' as unknown as never),
        widen_yw: orientationMap('r' as unknown as never),
        riverstream: orientationMap('r' as unknown as never),
        delta: orientationMap('r' as unknown as never),
      },
      riverTop: {
        straight: orientationMap('r' as unknown as never),
        straight_meander: orientationMap('r' as unknown as never),
        straight_island: orientationMap('r' as unknown as never),
        bend: orientationMap('r' as unknown as never),
        bend_meander: orientationMap('r' as unknown as never),
        bend_island: orientationMap('r' as unknown as never),
        bend60: orientationMap('r' as unknown as never),
        bend60_loop: orientationMap('r' as unknown as never),
        springcorrie: orientationMap('r' as unknown as never),
        springsaddleback: orientationMap('r' as unknown as never),
        confluencenarrow: orientationMap('r' as unknown as never),
        confluencewide: orientationMap('r' as unknown as never),
        small_straight: orientationMap('r' as unknown as never),
        small_straight_meander: orientationMap('r' as unknown as never),
        small_bend: orientationMap('r' as unknown as never),
        small_bend_meander: orientationMap('r' as unknown as never),
        small_bend60: orientationMap('r' as unknown as never),
        small_bend60_loop: orientationMap('r' as unknown as never),
        widen_straight: orientationMap('r' as unknown as never),
        widen_yn: orientationMap('r' as unknown as never),
        widen_yw: orientationMap('r' as unknown as never),
        riverstream: orientationMap('r' as unknown as never),
        delta: orientationMap('r' as unknown as never),
      },
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    };
  }

  it('uses the jagged ash mountain base for a wasted mountain tile', () => {
    const textures = fixture();
    const tile: Tile = { q: 0, r: 0, terrain: 'mountain', wasted: true, orientation: 'NE' };

    expect(baseTextureFor(textures, tile)).toBe('jagged-mountain-base');
  });

  it('keeps the plain green mountain base for an unwasted mountain tile', () => {
    const textures = fixture();
    const tile: Tile = { q: 0, r: 0, terrain: 'mountain', wasted: false, orientation: 'NE' };

    expect(baseTextureFor(textures, tile)).toBe('green-mountain-base');
  });

  it('uses the wasteland base for any wasted tile carrying a giant, mountain or not', () => {
    const textures = fixture();
    const giant = { family: 'giantvolcano' as const, anchor: { q: 0, r: 0 }, part: 'C' as const, orientation: 'E' as const };
    const mountainWithGiant: Tile = { q: 0, r: 0, terrain: 'mountain', wasted: true, orientation: 'E', giant };
    const grassWithGiant: Tile = { q: 1, r: 0, terrain: 'grass', wasted: true, orientation: 'E', giant };

    expect(baseTextureFor(textures, mountainWithGiant)).toBe('wasteland-base');
    expect(baseTextureFor(textures, grassWithGiant)).toBe('wasteland-base');
  });

  it('keeps the plain green base for a giant on an unwasted island', () => {
    const textures = fixture();
    const giant = { family: 'giantmountain' as const, anchor: { q: 0, r: 0 }, part: 'C' as const, orientation: 'E' as const };
    const tile: Tile = { q: 0, r: 0, terrain: 'mountain', wasted: false, orientation: 'E', giant };

    expect(baseTextureFor(textures, tile)).toBe('green-mountain-base');
  });

  it('falls back to the plain mountain base when the wasteland family has no frames loaded', () => {
    const textures = fixture();
    textures.base = { mountain: textures.base.mountain };
    const tile: Tile = { q: 0, r: 0, terrain: 'mountain', wasted: true, orientation: 'E' };

    expect(baseTextureFor(textures, tile)).toBe('green-mountain-base');
  });

  // WASTED_TEXTURE_KEY.sea's own doc comment: WorldModel.getTile never
  // actually produces a wasted, non-coastal sea tile — this exercises the
  // one real caller that does, the docs page's StaticWorldModel
  // (wastedIsland.ts's buildIslandTiles).
  it('uses the taintedwater base for a wasted, non-coastal open sea tile', () => {
    const textures = fixture();
    const tile: Tile = { q: 0, r: 0, terrain: 'sea', wasted: true, orientation: 'NE' };

    expect(baseTextureFor(textures, tile)).toBe('taintedwater-base');
  });

  it('keeps the plain sea base for an unwasted open sea tile', () => {
    const textures = fixture();
    const tile: Tile = { q: 0, r: 0, terrain: 'sea', wasted: false, orientation: 'NE' };

    expect(baseTextureFor(textures, tile)).toBe('green-sea-base');
  });
});

describe('giantArtFamilyFor', () => {
  it('swaps giantvolcano for its wasted art variant on a wasted tile', () => {
    expect(giantArtFamilyFor('giantvolcano', true)).toBe('giantvolcano_wasted');
  });

  it('keeps giantvolcano plain on an unwasted tile', () => {
    expect(giantArtFamilyFor('giantvolcano', false)).toBe('giantvolcano');
  });

  it('leaves a family with no dedicated wasted variant unchanged even when wasted', () => {
    expect(giantArtFamilyFor('giantmountain', true)).toBe('giantmountain');
    expect(giantArtFamilyFor('giantutgard', true)).toBe('giantutgard');
    expect(giantArtFamilyFor('giantshrine', true)).toBe('giantshrine');
  });
});

// riverTexturesFor's lava-shape swap — built against a minimal, hand-rolled
// TileTextures fixture (plain strings standing in for real Pixi Textures,
// same reasoning classifyFamilyFrames's own tests use) rather than the real
// asset pipeline, which needs a browser `document` this repo's vitest
// config doesn't provide.
describe('riverTexturesFor lava-island shapes', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }

  function fixture(): TileTextures {
    return {
      base: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      baseIndexed: {},
      top: {},
      animTop: {},
      riverBase: {
        straight: orientationMap('plain-river-base' as unknown as never),
        straight_meander: orientationMap('plain-river-base' as unknown as never),
        straight_island: orientationMap('plain-river-base' as unknown as never),
        bend: orientationMap('plain-river-base' as unknown as never),
        bend_meander: orientationMap('plain-river-base' as unknown as never),
        bend_island: orientationMap('plain-river-base' as unknown as never),
        bend60: orientationMap('plain-river-base' as unknown as never),
        bend60_loop: orientationMap('plain-river-base' as unknown as never),
        springcorrie: orientationMap('plain-spring-base' as unknown as never),
        springsaddleback: orientationMap('plain-spring-base' as unknown as never),
        confluencenarrow: orientationMap('plain-river-base' as unknown as never),
        confluencewide: orientationMap('plain-river-base' as unknown as never),
        small_straight: orientationMap('plain-river-base' as unknown as never),
        small_straight_meander: orientationMap('plain-river-base' as unknown as never),
        small_bend: orientationMap('plain-river-base' as unknown as never),
        small_bend_meander: orientationMap('plain-river-base' as unknown as never),
        small_bend60: orientationMap('plain-river-base' as unknown as never),
        small_bend60_loop: orientationMap('plain-river-base' as unknown as never),
        widen_straight: orientationMap('plain-river-base' as unknown as never),
        widen_yn: orientationMap('plain-river-base' as unknown as never),
        widen_yw: orientationMap('plain-river-base' as unknown as never),
        riverstream: orientationMap('plain-river-base' as unknown as never),
        delta: orientationMap('plain-river-base' as unknown as never),
      },
      riverTop: {
        straight: orientationMap('plain-river-top' as unknown as never),
        straight_meander: orientationMap('plain-river-top' as unknown as never),
        straight_island: orientationMap('plain-river-top' as unknown as never),
        bend: orientationMap('plain-river-top' as unknown as never),
        bend_meander: orientationMap('plain-river-top' as unknown as never),
        bend_island: orientationMap('plain-river-top' as unknown as never),
        bend60: orientationMap('plain-river-top' as unknown as never),
        bend60_loop: orientationMap('plain-river-top' as unknown as never),
        springcorrie: orientationMap('plain-spring-top' as unknown as never),
        springsaddleback: orientationMap('plain-spring-top' as unknown as never),
        confluencenarrow: orientationMap('plain-river-top' as unknown as never),
        confluencewide: orientationMap('plain-river-top' as unknown as never),
        small_straight: orientationMap('plain-river-top' as unknown as never),
        small_straight_meander: orientationMap('plain-river-top' as unknown as never),
        small_bend: orientationMap('plain-river-top' as unknown as never),
        small_bend_meander: orientationMap('plain-river-top' as unknown as never),
        small_bend60: orientationMap('plain-river-top' as unknown as never),
        small_bend60_loop: orientationMap('plain-river-top' as unknown as never),
        widen_straight: orientationMap('plain-river-top' as unknown as never),
        widen_yn: orientationMap('plain-river-top' as unknown as never),
        widen_yw: orientationMap('plain-river-top' as unknown as never),
        riverstream: orientationMap('plain-river-top' as unknown as never),
        delta: orientationMap('plain-river-top' as unknown as never),
      },
      lavaRiverBase: {
        straight: orientationMap('lava-base' as unknown as never),
        springcorrie: orientationMap('lava-spring-base' as unknown as never),
      },
      lavaRiverTop: {
        straight: orientationMap('lava-top' as unknown as never),
        springcorrie: orientationMap('lava-spring-top' as unknown as never),
      },
      giants: {},
      giantAnims: {},
    };
  }

  it('uses the lava family for a wasted straight tile', () => {
    const textures = fixture();
    const river = { q: 0, r: 0, shape: 'straight' as const, inDirections: ['W' as const], outDirection: 'E' as const, wasted: true };

    const result = riverTexturesFor(textures, river);

    expect(result.base).toBe('lava-base');
    expect(result.top).toBe('lava-top');
  });

  it('uses the plain river family for an unwasted straight tile', () => {
    const textures = fixture();
    const river = { q: 0, r: 0, shape: 'straight' as const, inDirections: ['W' as const], outDirection: 'E' as const, wasted: false };

    const result = riverTexturesFor(textures, river);

    expect(result.base).toBe('plain-river-base');
    expect(result.top).toBe('plain-river-top');
  });

  it('uses the lava-spring family (mountaintile_volcano_lavaspring_flows) for a wasted spring tile', () => {
    const textures = fixture();
    const river = { q: 0, r: 0, shape: 'spring' as const, inDirections: [], outDirection: 'E' as const, wasted: true };

    const result = riverTexturesFor(textures, river);

    expect(result.base).toBe('lava-spring-base');
    expect(result.top).toBe('lava-spring-top');
  });

  it('falls back to the plain family when the lava variant has no frames loaded for that shape', () => {
    const textures = fixture();
    // 'bend' has no lavaRiverBase/Top entry in this fixture.
    const river = { q: 0, r: 0, shape: 'bend' as const, inDirections: ['W' as const], outDirection: 'NE' as const, wasted: true };

    const result = riverTexturesFor(textures, river);

    expect(result.base).toBe('plain-river-base');
    expect(result.top).toBe('plain-river-top');
  });

  it('confluence never checks the lava family even when wasted (lava never confluences)', () => {
    const textures = fixture();
    const river = {
      q: 0,
      r: 0,
      shape: 'confluence' as const,
      inDirections: ['W' as const, 'E' as const],
      outDirection: null,
      wasted: true,
    };

    const result = riverTexturesFor(textures, river);

    expect(result.base).toBe('plain-river-base');
  });
});

// riverTexturesFor's river-art variant dressing (meander/island/loop) —
// same hand-rolled TileTextures fixture pattern as the lava-island describe
// above, but real Texture.EMPTY sentinels so the "no frames loaded" fallback
// path can be exercised for real (a plain placeholder string would never
// compare equal to it).
describe('riverTexturesFor river-art variants', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }

  function fixture(): TileTextures {
    return {
      base: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      baseIndexed: {},
      top: {},
      animTop: {},
      riverBase: {
        straight: orientationMap('plain-base' as unknown as never),
        straight_meander: orientationMap('meander-base' as unknown as never),
        straight_island: orientationMap('island-base' as unknown as never),
        bend: orientationMap('plain-bend-base' as unknown as never),
        bend_meander: orientationMap('bend-meander-base' as unknown as never),
        bend_island: orientationMap(Texture.EMPTY as unknown as never), // never loaded — falls back
        bend60: orientationMap('plain-bend60-base' as unknown as never),
        bend60_loop: orientationMap('loop-base' as unknown as never),
        springcorrie: orientationMap('r' as unknown as never),
        springsaddleback: orientationMap('r' as unknown as never),
        confluencenarrow: orientationMap('r' as unknown as never),
        confluencewide: orientationMap('r' as unknown as never),
        small_straight: orientationMap('r' as unknown as never),
        small_straight_meander: orientationMap('r' as unknown as never),
        small_bend: orientationMap('r' as unknown as never),
        small_bend_meander: orientationMap('r' as unknown as never),
        small_bend60: orientationMap('r' as unknown as never),
        small_bend60_loop: orientationMap('r' as unknown as never),
        widen_straight: orientationMap('r' as unknown as never),
        widen_yn: orientationMap('r' as unknown as never),
        widen_yw: orientationMap('r' as unknown as never),
        riverstream: orientationMap('r' as unknown as never),
        delta: orientationMap('r' as unknown as never),
      },
      riverTop: {
        straight: orientationMap('plain-top' as unknown as never),
        straight_meander: orientationMap('meander-top' as unknown as never),
        straight_island: orientationMap('island-top' as unknown as never),
        bend: orientationMap('plain-bend-top' as unknown as never),
        bend_meander: orientationMap('bend-meander-top' as unknown as never),
        bend_island: orientationMap(Texture.EMPTY as unknown as never),
        bend60: orientationMap('plain-bend60-top' as unknown as never),
        bend60_loop: orientationMap('loop-top' as unknown as never),
        springcorrie: orientationMap('r' as unknown as never),
        springsaddleback: orientationMap('r' as unknown as never),
        confluencenarrow: orientationMap('r' as unknown as never),
        confluencewide: orientationMap('r' as unknown as never),
        small_straight: orientationMap('r' as unknown as never),
        small_straight_meander: orientationMap('r' as unknown as never),
        small_bend: orientationMap('r' as unknown as never),
        small_bend_meander: orientationMap('r' as unknown as never),
        small_bend60: orientationMap('r' as unknown as never),
        small_bend60_loop: orientationMap('r' as unknown as never),
        widen_straight: orientationMap('r' as unknown as never),
        widen_yn: orientationMap('r' as unknown as never),
        widen_yw: orientationMap('r' as unknown as never),
        riverstream: orientationMap('r' as unknown as never),
        delta: orientationMap('r' as unknown as never),
      },
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    };
  }

  const straight = { q: 0, r: 0, shape: 'straight' as const, inDirections: ['W' as const], outDirection: 'E' as const };
  const bend = { q: 0, r: 0, shape: 'bend' as const, inDirections: ['W' as const], outDirection: 'NE' as const };
  const bend60 = { q: 0, r: 0, shape: 'bend60' as const, inDirections: ['W' as const], outDirection: 'SW' as const };

  it('draws the plain family when the variant is plain', () => {
    const result = riverTexturesFor(fixture(), straight, null, 'corrie', 'plain');
    expect(result.base).toBe('plain-base');
    expect(result.top).toBe('plain-top');
  });

  it('draws the meander family for a straight tile', () => {
    const result = riverTexturesFor(fixture(), straight, null, 'corrie', 'meander');
    expect(result.base).toBe('meander-base');
    expect(result.top).toBe('meander-top');
  });

  it('draws the island family for a straight tile', () => {
    const result = riverTexturesFor(fixture(), straight, null, 'corrie', 'island');
    expect(result.base).toBe('island-base');
    expect(result.top).toBe('island-top');
  });

  it('draws the meander family for a bend tile', () => {
    const result = riverTexturesFor(fixture(), bend, null, 'corrie', 'meander');
    expect(result.base).toBe('bend-meander-base');
    expect(result.top).toBe('bend-meander-top');
  });

  it('falls back to the plain bend family when the island variant has no frames loaded', () => {
    const result = riverTexturesFor(fixture(), bend, null, 'corrie', 'island');
    expect(result.base).toBe('plain-bend-base');
    expect(result.top).toBe('plain-bend-top');
  });

  it('draws the loop family for a bend60 tile', () => {
    const result = riverTexturesFor(fixture(), bend60, null, 'corrie', 'loop');
    expect(result.base).toBe('loop-base');
    expect(result.top).toBe('loop-top');
  });

  it('bend60 has no meander/island variant, so an unexpected variant value falls back to plain', () => {
    const result = riverTexturesFor(fixture(), bend60, null, 'corrie', 'meander');
    expect(result.base).toBe('plain-bend60-base');
    expect(result.top).toBe('plain-bend60-top');
  });

  it('never applies a variant to a wasted river tile, even when one is passed', () => {
    const result = riverTexturesFor(fixture(), { ...straight, wasted: true }, null, 'corrie', 'meander');
    expect(result.base).toBe('plain-base');
    expect(result.top).toBe('plain-top');
  });
});

describe('mergeTileTextures terrain ownership', () => {
  // bg_assets_hextile 24f0644 left a few stale wasteland frames in
  // buildings-static; merged over the terrain load they used to replace the
  // whole family, so every wasteland tile of one orientation drew the same
  // single frame.
  it('keeps the terrain load\'s terrain families when a later load carries a partial copy', () => {
    const full = { E: ['plain', 'rocks', 'spikes'] } as unknown as never;
    const stale = { E: ['rocks'] } as unknown as never;
    const emptyWastedCoastalBase = emptyOrientationArrayMap();
    const a = {
      base: {},
      baseIndexed: {},
      top: { wasteland: full },
      animTop: {},
      wastedCoastalBase: emptyWastedCoastalBase,
      wastedCoastalTop: emptyWastedCoastalBase,
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;
    const b = {
      base: {},
      baseIndexed: {},
      top: { wasteland: stale, reindeerherder: stale },
      animTop: {},
      wastedCoastalBase: emptyWastedCoastalBase,
      wastedCoastalTop: emptyWastedCoastalBase,
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;

    const merged = mergeTileTextures(a, b);

    expect(merged.top.wasteland).toBe(full);
    expect(merged.top.reindeerherder).toBe(stale);
  });

  // With atlas packs, the wasted-only fields (wastedCoastalBase,
  // lavaRiverBase/lavaRiverTop) no longer always resolve as part of `a` (the
  // core terrain load) the way they did before packs existed — the wasted
  // pack loads separately, later, once the world reveals it (see
  // loadPackAtlases). mergeTileTextures has to keep `a`'s copy where it has
  // one (an already-revealed world reloading textures) and otherwise fall
  // back to `b`'s (the wasted pack merged in after the fact).
  it('keeps a\'s wasted fields when present, and falls back to b\'s when a has none yet', () => {
    const baseFixture = () =>
      ({ base: {}, baseIndexed: {}, top: {}, animTop: {}, giants: {}, giantAnims: {} }) as unknown as TileTextures;

    const populatedWastedCoastal = { ...emptyOrientationArrayMap(), E: ['blacksandcoast_E'] };
    const populatedWastedCoastalTop = { ...emptyOrientationArrayMap(), E: ['blacksandcoast_E_boat'] };
    const a = {
      ...baseFixture(),
      wastedCoastalBase: emptyOrientationArrayMap(),
      wastedCoastalTop: emptyOrientationArrayMap(),
      lavaRiverBase: {},
      lavaRiverTop: {},
    } as unknown as TileTextures;
    const b = {
      ...baseFixture(),
      wastedCoastalBase: populatedWastedCoastal,
      wastedCoastalTop: populatedWastedCoastalTop,
      lavaRiverBase: { straight: 'lava-base' },
      lavaRiverTop: { straight: 'lava-top' },
    } as unknown as TileTextures;

    const merged = mergeTileTextures(a, b);

    // a had nothing yet -> falls back to b's.
    expect(merged.wastedCoastalBase.E).toEqual(['blacksandcoast_E']);
    expect(merged.wastedCoastalTop.E).toEqual(['blacksandcoast_E_boat']);
    expect(merged.lavaRiverBase.straight).toBe('lava-base');
    expect(merged.lavaRiverTop.straight).toBe('lava-top');

    // Once a itself carries the wasted pack's data (e.g. after a later
    // reload once both are loaded), a's own copy wins over b's.
    const aWithWasted = {
      ...baseFixture(),
      wastedCoastalBase: { ...emptyOrientationArrayMap(), E: ['from-a'] },
      wastedCoastalTop: { ...emptyOrientationArrayMap(), E: ['top-from-a'] },
      lavaRiverBase: { straight: 'a-lava-base' },
      lavaRiverTop: { straight: 'a-lava-top' },
    } as unknown as TileTextures;
    const merged2 = mergeTileTextures(aWithWasted, b);
    expect(merged2.wastedCoastalBase.E).toEqual(['from-a']);
    expect(merged2.wastedCoastalTop.E).toEqual(['top-from-a']);
    expect(merged2.lavaRiverBase.straight).toBe('a-lava-base');
    expect(merged2.lavaRiverTop.straight).toBe('a-lava-top');
  });
});

// The buildings-level1/buildings-static split (see HexMapRenderer's staged
// merge and textures.ts's loadLevel1Atlases/loadBuildingAtlases): while only
// buildings-level1 has loaded, a building's `top`/`baseIndexed` arrays are
// sparse (holes left by classifyFamilyFrames' `sparse` mode) — topTextureFor/
// baseTextureFor/topAnimFor have to walk across those holes via
// pickIndexed(Entry) rather than assume a dense array, same as
// mergeTileTextures merging two such sparse builds back together
// element-wise (mergeIndexedArray/mergeKeyedArrays) rather than one whole
// array replacing the other.
describe('level-1-first loading: sparse top/baseIndexed arrays', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }

  function emptyTileTextures(): TileTextures {
    return {
      base: {},
      baseIndexed: {},
      top: {},
      animTop: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      riverBase: {} as TileTextures['riverBase'],
      riverTop: {} as TileTextures['riverTop'],
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;
  }

  function huntTile(level: number): Tile {
    return { q: 0, r: 0, terrain: 'grass', orientation: 'SE', buildingType: 'reindeerherder', buildingLevel: level };
  }

  it('resolves to level-1 art for every requested level while only level 1 is loaded', () => {
    const textures = emptyTileTextures();
    // Only index 1 loaded — a hole at 0, nothing past 1 either (the shape
    // classifyFamilyFrames({sparse: true}) produces from a buildings-level1-
    // only atlas — see its own "sparse mode" tests above).
    textures.top.reindeerherder = orientationMap([undefined, 'hut-level1-top'] as unknown as never);

    expect(topTextureFor(textures, huntTile(0))).toBe('hut-level1-top');
    expect(topTextureFor(textures, huntTile(1))).toBe('hut-level1-top');
    expect(topTextureFor(textures, huntTile(3))).toBe('hut-level1-top');
  });

  it('resolves exact levels once buildings-static has merged in (dense array)', () => {
    const textures = emptyTileTextures();
    textures.top.reindeerherder = orientationMap(['hut-level0', 'hut-level1', 'hut-level2', 'hut-level3'] as unknown as never);

    expect(topTextureFor(textures, huntTile(0))).toBe('hut-level0');
    expect(topTextureFor(textures, huntTile(1))).toBe('hut-level1');
    expect(topTextureFor(textures, huntTile(2))).toBe('hut-level2');
    expect(topTextureFor(textures, huntTile(3))).toBe('hut-level3');
  });

  it('still walks down to the richest known rung for a level past the family\'s authored max', () => {
    const textures = emptyTileTextures();
    textures.top.reindeerherder = orientationMap(['hut-level0', 'hut-level1', 'hut-level2', 'hut-level3'] as unknown as never);

    expect(topTextureFor(textures, huntTile(10))).toBe('hut-level3');
  });

  it('merging a level-1-only build with a static-only build fills the holes without losing level 1', () => {
    const level1Only = emptyTileTextures();
    level1Only.top.reindeerherder = orientationMap([undefined, 'hut-level1'] as unknown as never);

    const staticOnly = emptyTileTextures();
    // buildings-static alone is missing level 1 by design (it lives in
    // buildings-level1 instead) — a real gap in the middle, tolerated by
    // sparse mode, not the fully-dense shape a non-split atlas produces.
    staticOnly.top.reindeerherder = orientationMap(['hut-level0', undefined, 'hut-level2', 'hut-level3'] as unknown as never);

    const merged = mergeTileTextures(level1Only, staticOnly);

    expect(merged.top.reindeerherder?.SE).toEqual(['hut-level0', 'hut-level1', 'hut-level2', 'hut-level3']);
    // And the merged, now-dense array resolves every level exactly.
    expect(topTextureFor(merged, huntTile(0))).toBe('hut-level0');
    expect(topTextureFor(merged, huntTile(1))).toBe('hut-level1');
    expect(topTextureFor(merged, huntTile(2))).toBe('hut-level2');
    expect(topTextureFor(merged, huntTile(3))).toBe('hut-level3');
  });

  it('merging the other way round (static loaded first) still keeps level 1', () => {
    const staticOnly = emptyTileTextures();
    staticOnly.top.reindeerherder = orientationMap(['hut-level0', undefined, 'hut-level2'] as unknown as never);
    const level1Only = emptyTileTextures();
    level1Only.top.reindeerherder = orientationMap([undefined, 'hut-level1'] as unknown as never);

    const merged = mergeTileTextures(staticOnly, level1Only);

    expect(merged.top.reindeerherder?.SE).toEqual(['hut-level0', 'hut-level1', 'hut-level2']);
  });

  it('baseIndexed resolves the same way (a leveled base, e.g. fishinghut)', () => {
    const textures = emptyTileTextures();
    textures.baseIndexed.fishinghut = orientationMap([undefined, 'fishinghut-base-1'] as unknown as never);
    const tile: Tile = { q: 0, r: 0, terrain: 'sea', orientation: 'SE', buildingType: 'fishinghut', buildingLevel: 3 };

    expect(baseTextureFor(textures, tile)).toBe('fishinghut-base-1');
  });

  it('topAnimFor resolves the same rung topTextureFor picked, not a plain clamp', () => {
    const textures = emptyTileTextures();
    textures.top.reindeerherder = orientationMap([undefined, 'hut-level1-top'] as unknown as never);
    textures.animTop.reindeerherder = orientationMap([undefined, { textures: ['f0'], fps: 6, playback: 'loop' }] as unknown as never);

    // Requesting level 0 (a hole) resolves to index 1's texture — topAnimFor
    // must read animTop's index 1 too, not animTop[0] (undefined) or throw.
    expect(topTextureFor(textures, huntTile(0))).toBe('hut-level1-top');
    expect(topAnimFor(textures, huntTile(0))).toEqual({ textures: ['f0'], fps: 6, playback: 'loop' });
  });
});

// Wildlife camps: an animated topping at art level 1 (guarded). The guarded art only ships
// the rotations that show the animals best (wolfden: SW and SE; bearrapids: E, NE and SE), and
// campArtFor maps the tile's own orientation onto them, reading the kept ones off the frames.
describe('wildlife camps', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;

  function emptyTileTextures(): TileTextures {
    const orientationMap = <T,>(value: T) => Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
    return {
      base: {},
      baseIndexed: {},
      top: {},
      animTop: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      riverBase: {},
      riverTop: {},
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;
  }

  /** `family` with a cleared frame in every orientation and a guarded frame (and clip) only in `kept`. */
  function withCamp(textures: TileTextures, family: string, kept: readonly string[]) {
    const top: Record<string, unknown[]> = {};
    const anim: Record<string, unknown[]> = {};
    for (const o of ORIENTATIONS) {
      top[o] = kept.includes(o) ? [`${family}-${o}-cleared`, `${family}-${o}-guarded`] : [`${family}-${o}-cleared`];
      anim[o] = kept.includes(o) ? [undefined, { textures: [`${family}-${o}-f0`], fps: 6, playback: 'loop' }] : [undefined];
    }
    (textures.top as Record<string, unknown>)[family] = top;
    (textures.animTop as Record<string, unknown>)[family] = anim;
  }

  function campTile(family: string, orientation: Tile['orientation'], terrain: Tile['terrain'] = 'grass'): Tile {
    return { q: 0, r: 0, terrain, orientation, camp: { family, level: 3, orientation: orientation!, strong: true, guardRange: 5 } };
  }

  it('maps the tile orientation onto the guarded rotations by modulo, in TILE_ORIENTATIONS order', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'wolfden', ['SE', 'SW']);
    // kept in TILE_ORIENTATIONS order: [SW, SE]; index % 2 picks SW for E/NW/SW, SE for NE/W/SE.
    const mapped = ORIENTATIONS.map((o) => campArtFor(textures, campTile('wolfden', o), undefined)?.orientation);
    expect(mapped).toEqual(['SW', 'SE', 'SW', 'SE', 'SW', 'SE']);
  });

  it('a camp with one kept rotation always takes it; with no art loaded yet it keeps its own', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'eagleeyrie', ['SW']);
    for (const o of ORIENTATIONS) expect(campArtFor(textures, campTile('eagleeyrie', o, 'mountain'), undefined)?.orientation).toBe('SW');
    expect(campArtFor(emptyTileTextures(), campTile('wolfden', 'NW'), undefined)?.orientation).toBe('NW');
  });

  it('renders the camp family at the guarded level, and its clip', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'wolfden', ['SE', 'SW']);
    const tile = { ...campTile('wolfden', 'SW'), variant: 2 };
    expect(topTextureFor(textures, tile)).toBe('wolfden-SW-guarded');
    expect(topAnimFor(textures, tile)).toEqual({ textures: ['wolfden-SW-f0'], fps: 6, playback: 'loop' });
  });

  it('a cleared (empty) camp shows its static level000 top, never the clip', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'wolfden', ['SE', 'SW']);
    const tile = campTile('wolfden', 'SW');
    tile.camp = { ...tile.camp!, empty: true };
    expect(topTextureFor(textures, tile)).toBe('wolfden-SW-cleared');
    expect(topAnimFor(textures, tile)).toBeUndefined();
    // A cleared camp may face any rotation (all are shipped), not just the guarded ones.
    expect(campArtFor(textures, { ...tile, orientation: 'NE', camp: { ...tile.camp, orientation: 'NE' } }, undefined)?.orientation).toBe('NE');
  });

  it('a removed camp, or one with a building on its hex, draws no camp art at all', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'wolfden', ['SE']);
    const tile = campTile('wolfden', 'SE');
    expect(drawnCampOf(tile)).toBeDefined();
    expect(drawnCampOf({ ...tile, camp: { ...tile.camp!, removed: true } })).toBeUndefined();
    expect(campArtFor(textures, { ...tile, camp: { ...tile.camp!, removed: true } }, undefined)).toBeUndefined();
    expect(drawnCampOf({ ...tile, buildingType: 'farm', buildingLevel: 1 })).toBeUndefined();
  });

  // The whale road (first water camp) stands on an open-sea hex: gulls (level000, all six rotations) or whales
  // (level001, kept SE and NE), drawn like any camp over the sea tile's own base.
  it('the whale road is a camp family with art on an open-sea tile: whales when guarded, gulls once cleared', () => {
    expect(KEY_FAMILY.whaleroad).toBe('whaleroad');
    const textures = emptyTileTextures();
    withCamp(textures, 'whaleroad', ['SE', 'NE']);
    const tile = campTile('whaleroad', 'SE', 'sea');
    tile.camp = { ...tile.camp!, guardRange: 0 };
    expect(topTextureFor(textures, tile)).toBe('whaleroad-SE-guarded');
    expect(topAnimFor(textures, tile)).toEqual({ textures: ['whaleroad-SE-f0'], fps: 6, playback: 'loop' });
    const cleared = { ...tile, camp: { ...tile.camp!, empty: true } };
    expect(topTextureFor(textures, cleared)).toBe('whaleroad-SE-cleared');
    expect(topAnimFor(textures, cleared)).toBeUndefined();
  });

  it('the whale road maps every tile orientation onto its kept rotations NE and SE (guarded), any rotation when cleared', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'whaleroad', ['SE', 'NE']);
    // kept in TILE_ORIENTATIONS order: [NE, SE]; index % 2 picks NE for E/NW/SW, SE for NE/W/SE.
    const mapped = ORIENTATIONS.map((o) => campArtFor(textures, campTile('whaleroad', o, 'sea'), undefined)?.orientation);
    expect(mapped).toEqual(['NE', 'SE', 'NE', 'SE', 'NE', 'SE']);
    for (const o of ORIENTATIONS) {
      const tile = campTile('whaleroad', o, 'sea');
      tile.camp = { ...tile.camp!, empty: true };
      expect(campArtFor(textures, tile, undefined)?.orientation).toBe(o);
    }
  });

  it('a tile without a camp is untouched by the camp lookup', () => {
    const textures = emptyTileTextures();
    withCamp(textures, 'wolfden', ['SE']);
    expect(campArtFor(textures, { q: 0, r: 0, terrain: 'grass', orientation: 'SE' }, undefined)).toBeUndefined();
    expect(topTextureFor(textures, { q: 0, r: 0, terrain: 'grass', orientation: 'SE' })).toBeUndefined();
  });

  it('the walrus haul-out is drawn with its own art, which the vendored atlas ships', () => {
    expect(KEY_FAMILY.walrushaulout).toBe('walrushaulout');
    expect(KEY_FAMILY.otterslide).toBe('otterslide');
    // Cleared in every rotation, guarded (with its clip) in at least one kept rotation.
    for (const o of TILE_ORIENTATIONS) expect(findAtlasFrame('showcase', `walrushaulout_${o}_level000`)).toBeDefined();
    const guarded = TILE_ORIENTATIONS.filter((o) => findAtlasFrame('showcase', `walrushaulout_${o}_level001`));
    expect(guarded.length).toBeGreaterThan(0);
    for (const o of guarded) expect(findAtlasClip('buildings-anim', `walrushaulout_${o}_level001`)).toBeDefined();
  });

  describe('bearrapids on a river', () => {
    const straight = (inDirection: Tile['orientation'], outDirection: Tile['orientation']): RiverTile => ({
      q: 0,
      r: 0,
      shape: 'straight',
      inDirections: [inDirection!],
      outDirection: outDirection!,
    });

    it('the otter slide is a river camp like the bear rapids: it keeps its channel and brings its own river base', () => {
      const textures = emptyTileTextures();
      withCamp(textures, 'otterslide', ['E', 'NE', 'SE']);
      const art = campArtFor(textures, campTile('otterslide', 'E', 'grass'), straight('W', 'E'));
      expect(art?.orientation).toBe('SE');
      expect(art?.riverArt).toEqual({ key: 'otterslide', orientation: 'SE' });
      expect(campArtFor(textures, campTile('otterslide', 'E'), undefined)).toBeUndefined();
    });

    it('keeps its channel: the kept rotation with the river\'s own index mod 3 (a straight channel is symmetric)', () => {
      const textures = emptyTileTextures();
      withCamp(textures, 'bearrapids', ['E', 'NE', 'SE']);
      // The plain straight art for a river flowing E<->W is orientation `straightOrientationOf(E)` = NW, whose
      // channel (index 2, mod 3 = 2) is SE's (index 5, mod 3 = 2).
      const art = campArtFor(textures, campTile('bearrapids', 'E', 'grass'), straight('W', 'E'));
      expect(art?.orientation).toBe('SE');
      expect(art?.riverArt).toEqual({ key: 'bearrapids', orientation: 'SE' });
      // Every straight river maps to one of the three kept rotations, and opposite flows agree.
      for (const flow of [
        ['E', 'W'],
        ['NE', 'SW'],
        ['NW', 'SE'],
      ] as const) {
        const forward = campArtFor(textures, campTile('bearrapids', 'E'), straight(flow[0], flow[1]));
        const backward = campArtFor(textures, campTile('bearrapids', 'E'), straight(flow[1], flow[0]));
        expect(forward?.orientation).toBe(backward?.orientation);
        expect(['E', 'NE', 'SE']).toContain(forward?.orientation);
      }
    });

    it('is drawn as plain river off a straight river tile (or a lava one)', () => {
      const textures = emptyTileTextures();
      withCamp(textures, 'bearrapids', ['E', 'NE', 'SE']);
      const tile = campTile('bearrapids', 'E');
      expect(campArtFor(textures, tile, undefined)).toBeUndefined();
      expect(campArtFor(textures, tile, { ...straight('W', 'E'), shape: 'bend' })).toBeUndefined();
      expect(campArtFor(textures, tile, { ...straight('W', 'E'), wasted: true })).toBeUndefined();
    });

    it('uses its own river base and top at the guarded level', () => {
      const textures = emptyTileTextures();
      withCamp(textures, 'bearrapids', ['E', 'NE', 'SE']);
      const bases = Object.fromEntries(ORIENTATIONS.map((o) => [o, [`base-${o}-0`, `base-${o}-1`]]));
      (textures.baseIndexed as Record<string, unknown>).bearrapids = bases;
      const tile = campTile('bearrapids', 'E');
      const art = campArtFor(textures, tile, straight('W', 'E'))!;
      const drawn = { ...tile, orientation: art.orientation };
      expect(baseTextureFor(textures, drawn, art.riverArt)).toBe('base-SE-1');
      expect(topTextureFor(textures, drawn, art.riverArt)).toBe('bearrapids-SE-guarded');
    });

    it('draws the cleared river base under the cleared top once the camp is empty', () => {
      const textures = emptyTileTextures();
      withCamp(textures, 'otterslide', ['E', 'NE', 'SE']);
      // Like the shipped art: a cleared base in every rotation, a guarded one only in the guarded rotations.
      const bases = Object.fromEntries(
        ORIENTATIONS.map((o) => [o, ['E', 'NE', 'SE'].includes(o!) ? [`base-${o}-0`, `base-${o}-1`] : [`base-${o}-0`]]),
      );
      (textures.baseIndexed as Record<string, unknown>).otterslide = bases;
      const guarded = campTile('otterslide', 'E');
      const tile = { ...guarded, camp: { ...guarded.camp!, empty: true } };
      for (const flow of [
        ['E', 'W'],
        ['NE', 'SW'],
        ['NW', 'SE'],
      ] as const) {
        const art = campArtFor(textures, tile, straight(flow[0], flow[1]))!;
        const drawn = { ...tile, orientation: art.orientation };
        expect(baseTextureFor(textures, drawn, art.riverArt), flow.join('-')).toBe(`base-${art.orientation}-0`);
        expect(topTextureFor(textures, drawn, art.riverArt), flow.join('-')).toBe(`otterslide-${art.orientation}-cleared`);
      }
    });
  });
});

// The bog set (3D_assets docs/bog-tiles.md): nine families, each a plain frame plus `variantNNN` frames numbered from 001
// (no variant000), the plain lake's `variant004` fish weir and the two boat clips' static frames among them.
describe('bog art', () => {
  it('lines every bog family up variant by variant, plain first, dropping what the game does not roll', () => {
    const frames: FamilyFrame<string>[] = [];
    for (const suffix of ['', '_variant001', '_variant002', '_variant003', '_variant004', '_variant005']) {
      frames.push(frame(`boglake_E${suffix}`, 'top'));
      frames.push(frame(`boglake_E${suffix}_base`, 'base'));
    }
    const normalised = normalizeBogFrames(frames, 3);
    // 4 looks x (top + base): the fish weir (004) and the ore boat (005) are gone.
    expect(normalised.map((f) => f.name).sort()).toEqual(
      [
        'boglake_E',
        'boglake_E_base',
        'boglake_E_variant000',
        'boglake_E_variant000_base',
        'boglake_E_variant001',
        'boglake_E_variant001_base',
        'boglake_E_variant002',
        'boglake_E_variant002_base',
      ].sort(),
    );
    // ...and the classifier now sees the contiguous 0..3 numbering it needs (it throws on a gap).
    const classified = classifyFamilyFrames(normalised);
    // (The classified values are the original frames, in order: plain, variant001, 002, 003.)
    expect(classified.top!.E).toEqual(['boglake_E', 'boglake_E_variant001', 'boglake_E_variant002', 'boglake_E_variant003']);
    expect(classified.baseIndexed!.E).toEqual([
      'boglake_E_base',
      'boglake_E_variant001_base',
      'boglake_E_variant002_base',
      'boglake_E_variant003_base',
    ]);
  });

  it('keeps the moss family as one base under eight decorated tops', () => {
    const frames: FamilyFrame<string>[] = [frame('bog_W_base', 'base'), frame('bog_W', 'top')];
    for (let v = 1; v <= 8; v++) frames.push(frame(`bog_W_variant00${v}`, 'top'));
    const classified = classifyFamilyFrames(normalizeBogFrames(frames));
    expect(classified.base!.W).toBe('bog_W_base');
    expect(classified.top!.W).toHaveLength(9);
    expect(classified.top!.W[8]).toBe('bog_W_variant008');
  });

  it('never draws a retired moss look (plain moss, variant006 the peat cuttings): every variant lands on a decorated one', () => {
    const tops = Array.from({ length: 9 }, (_, i) => `bog_W_${i}`);
    const slot = (variant: number) => bogVariantIn('bog', { variant } as Tile, tops);
    const decorated = [1, 2, 3, 4, 5, 7, 8];
    expect(Array.from({ length: 7 }, (_, v) => slot(v))).toEqual(decorated);
    for (let v = 0; v < 100; v++) expect(decorated, `variant ${v}`).toContain(slot(v));
    // While only the plain frame has loaded there is nothing else to draw.
    expect(bogVariantIn('bog', { variant: 3 } as Tile, ['bog_W'])).toBe(0);
    // Only the moss retires looks: a lake shows its own variant in every slot.
    expect(bogVariantIn('lake', { variant: 6 } as Tile, tops)).toBe(6);
    expect(bogVariantIn('lake', { variant: 0 } as Tile, tops)).toBe(0);
  });

  it('never draws the bare plain look of a bog water-edge family (creek, spring, inlet, shore, half, mouth)', () => {
    const keys = ['bogcreek', 'bogcreekbend', 'bogcreekspring', 'lakeinlet', 'lakeshore', 'lakehalf', 'lakemouth'] as const;
    for (const key of keys) {
      // Plain look plus the family's decorated ones (1-2, as shipped).
      for (const looks of [2, 3]) {
        const tops = Array.from({ length: looks }, (_, i) => `${key}_W_${i}`);
        for (let v = 0; v < 100; v++) {
          expect(bogVariantIn(key, { variant: v } as Tile, tops), `${key} ${looks} looks, variant ${v}`).not.toBe(0);
        }
      }
      // Only the plain frame loaded: nothing else to draw.
      expect(bogVariantIn(key, { variant: 4 } as Tile, [`${key}_W`])).toBe(0);
    }
  });

  it('gives every bog family its own key and family, all of them terrain keys', () => {
    for (const key of BOG_TEXTURE_KEYS) expect(KEY_FAMILY[key], key).toBeDefined();
    expect(KEY_FAMILY.bog).toBe('bog');
    expect(KEY_FAMILY.lake).toBe('boglake');
    expect(KEY_FAMILY.lakemouth).toBe('boglake_mouth');
    expect(KEY_FAMILY.bogcreekbend).toBe('bogcreek_bend');
    expect(new Set([...BOG_TEXTURE_KEYS].map((k) => KEY_FAMILY[k])).size).toBe(BOG_TEXTURE_KEYS.size);
  });

  const bogTile = (kind: BogTile['kind'], inDirections: BogTile['inDirections'] = [], outDirection: BogTile['outDirection'] = null, waterEdges: BogTile['waterEdges'] = []): BogTile => ({
    q: 0,
    r: 0,
    kind,
    inDirections,
    outDirection,
    waterEdges,
  });

  it('picks the texture key from the kind: shores by water edges, creeks straight or bend by their directions', () => {
    expect(bogTextureKey(bogTile('bog'))).toBe('bog');
    expect(bogTextureKey(bogTile('lake'))).toBe('lake');
    expect(bogTextureKey(bogTile('inlet', [], null, ['E']))).toBe('lakeinlet');
    expect(bogTextureKey(bogTile('shore', [], null, ['E', 'NE']))).toBe('lakeshore');
    expect(bogTextureKey(bogTile('half', [], null, ['E', 'NE', 'NW']))).toBe('lakehalf');
    expect(bogTextureKey(bogTile('mouth', ['W'], 'E', ['E']))).toBe('lakemouth');
    expect(bogTextureKey(bogTile('creekspring', [], 'E'))).toBe('bogcreekspring');
    // Opposite in/out is the straight crossing; 60 degrees off straight (two indices apart) is the bend.
    expect(bogTextureKey(bogTile('creek', ['W'], 'E'))).toBe('bogcreek');
    expect(bogTextureKey(bogTile('creek', ['E'], 'SW'))).toBe('bogcreekbend');
  });

  it('rotates each family the way its art was measured (see types.test.ts for the measurements)', () => {
    // Water to the SE, shore with SE, E: the run starts at SE and continues to E (5, 0): file (5 - 5) = E.
    expect(bogOrientationFor(bogTile('shore', [], null, ['SE', 'E']), 'NW')).toBe('E');
    // A mouth to the lake in the SE uses the inlet's file for that water direction.
    expect(bogOrientationFor(bogTile('mouth', ['NW'], 'SE', ['SE']), 'W')).toBe('E');
    // The creeks reuse the river conventions.
    expect(bogOrientationFor(bogTile('creek', ['W'], 'E'), 'W')).toBe('SE');
    expect(bogOrientationFor(bogTile('creek', ['E'], 'W'), 'W')).toBe('NW');
    expect(bogOrientationFor(bogTile('creek', ['E'], 'NW'), 'W')).toBe('NW');
    expect(bogOrientationFor(bogTile('creekspring', [], 'E'), 'W')).toBe('NW');
    // Moss and open water have no direction: they keep the tile's own cosmetic rotation.
    expect(bogOrientationFor(bogTile('bog'), 'SW')).toBe('SW');
    expect(bogOrientationFor(bogTile('lake'), 'NE')).toBe('NE');
  });

  it('draws a bog tile with the family of its kind, and a building on it with the building family', () => {
    const shore: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'SW', variant: 0, bog: bogTile('inlet', [], null, ['E']) };
    expect(textureKeyFor(shore)).toBe('lakeinlet');
    expect(textureKeyFor({ ...shore, buildingType: 'reindeerherder' })).toBe('reindeerherder');
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'lake' })).toBe('lake');
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'bog' })).toBe('bog');
  });
});

// The bog buildings and the lake's decorations (docs/design/bog.md, "Buildings"): the art each one stands on, and the
// rotation it is drawn in. The textures are plain strings naming key and orientation, so a wrong rotation shows up.
describe('bog buildings and lake decorations', () => {
  const bog = (
    kind: BogTile['kind'],
    inDirections: BogTile['inDirections'] = [],
    outDirection: BogTile['outDirection'] = null,
    waterEdges: BogTile['waterEdges'] = [],
  ): BogTile => ({ q: 0, r: 0, kind, inDirections, outDirection, waterEdges });

  function labelled(keys: readonly string[]): TileTextures {
    const map = <T>(make: (o: (typeof TILE_ORIENTATIONS)[number]) => T) =>
      Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, make(o)])) as Record<(typeof TILE_ORIENTATIONS)[number], T>;
    const textures: TileTextures = {
      base: {},
      coastalBase: map(() => []),
      wastedCoastalBase: map(() => []),
      coastalTop: map(() => []),
      wastedCoastalTop: map(() => []),
      baseIndexed: {},
      top: {},
      animTop: {},
      riverBase: {} as never,
      riverTop: {} as never,
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    };
    for (const key of keys) {
      (textures.base as Record<string, unknown>)[key] = map((o) => `${key}-base-${o}`);
      (textures.top as Record<string, unknown>)[key] = map((o) => [`${key}-top-${o}`]);
    }
    return textures;
  }

  it('selects one numbered variant of the lake family and renames it to plain frame names', () => {
    const frames: FamilyFrame<string>[] = [];
    for (const v of ['', '_variant001', '_variant004', '_variant005', '_variant006']) {
      frames.push(frame(`boglake_SW${v}`, 'top'), frame(`boglake_SW${v}_base`, 'base'));
    }
    frames.push(frame('boglake_W_variant006', 'top'), frame('boglake_W_variant006_base', 'base'));

    expect(selectVariantFrames(frames, 5).map((f) => f.name).sort()).toEqual(['boglake_SW', 'boglake_SW_base']);
    expect(selectVariantFrames(frames, 6).map((f) => f.name).sort()).toEqual([
      'boglake_SW',
      'boglake_SW_base',
      'boglake_W',
      'boglake_W_base',
    ]);
    const classified = classifyFamilyFrames(selectVariantFrames(frames, 6));
    // The frames keep their own value (here the original name); only the lookup names are plain.
    expect(classified.top!.W).toEqual(['boglake_W_variant006']);
    expect(classified.base!.W).toBe('boglake_W_variant006_base');
    // The weir, ore boat and fishing boat are variants 4-6 of the `boglake` family and no others.
    expect(LAKE_PROP_VARIANT).toEqual({ lakeweir: 4, lakeoreboat: 5, lakefishboat: 6 });
    for (const key of ['lakeweir', 'lakeoreboat', 'lakefishboat'] as const) expect(KEY_FAMILY[key]).toBe('boglake');
  });

  it('keeps the plain lake from ever rolling a decoration variant', () => {
    const frames: FamilyFrame<string>[] = [];
    for (let v = 0; v <= 6; v++) {
      const suffix = v === 0 ? '' : `_variant${String(v).padStart(3, '0')}`;
      frames.push(frame(`boglake_E${suffix}`, 'top'));
    }
    const plain = classifyFamilyFrames(normalizeBogFrames(frames, 3));
    expect(plain.top!.E).toHaveLength(4);
  });

  it('resolves the bog buildings to their own families and the placeholder river hammer mill', () => {
    expect(KEY_FAMILY.bogoreworks).toBe('bogoreworks');
    expect(KEY_FAMILY.hammerschmiede).toBe('hammerschmiede');
    expect(KEY_FAMILY.hammerschmiedebend).toBe('hammerschmiede_bend');
    expect(KEY_FAMILY.fisherhutlake).toBe('fisherhut_lake');
    expect(KEY_FAMILY.fisherhutlakeshore).toBe('fisherhut_lakeshore');
    expect(KEY_FAMILY.fisherhutinlet).toBe('fisherhut_inlet');
    expect(KEY_FAMILY.claybrickworks).toBe('claybrickworks');
  });

  it('draws a tower with the art of the ground it replaces', () => {
    expect(KEY_FAMILY.tower).toBe('stavetower');
    expect(KEY_FAMILY.towersand).toBe('stavetower_sand');
    expect(KEY_FAMILY.towerforest).toBe('stavetower_forest');
    expect(KEY_FAMILY.towerbog).toBe('stavetower_bog');
    const tower = (tile: Partial<Tile>): Tile => ({ q: 0, r: 0, terrain: 'grass', buildingType: 'tower', buildingLevel: 1, ...tile });

    expect(textureKeyFor(tower({}))).toBe('tower');
    expect(textureKeyFor(tower({ terrain: 'sand' }))).toBe('towersand');
    expect(textureKeyFor(tower({ terrain: 'forest' }))).toBe('towerforest');
    expect(textureKeyFor(tower({ terrain: 'forest', forestKind: 'taiga' }))).toBe('towerforest');
    expect(textureKeyFor(tower({ terrain: 'bog', bog: bog('bog', [], null) }))).toBe('towerbog');
  });

  it('draws a Reindeer Herder with its one (grass) art whatever the ground', () => {
    const herder = (terrain: 'forest' | 'grass'): Tile => ({ q: 0, r: 0, terrain, buildingType: 'reindeerherder', buildingLevel: 1 });

    expect(textureKeyFor(herder('forest'))).toBe('reindeerherder');
    expect(textureKeyFor(herder('grass'))).toBe('reindeerherder');
  });

  it('draws the Barracks with the ring barracks art', () => {
    expect(KEY_FAMILY.barracks).toBe('barracksring');
  });

  it('maps the Harbour to its own art family and the Shipyard to the dockyard one', () => {
    expect(KEY_FAMILY.harbour).toBe('harbour');
    expect(KEY_FAMILY.shipyard).toBe('dockyard');
  });

  it('draws a Longhouse on sand with its own beach art and keeps the grass one on grass', () => {
    expect(KEY_FAMILY.longhousesand).toBe('greathall_sand');
    const hall = (terrain: 'sand' | 'grass'): Tile => ({ q: 0, r: 0, terrain, buildingType: 'longhouse', buildingLevel: 1 });

    expect(textureKeyFor(hall('sand'))).toBe('longhousesand');
    expect(textureKeyFor(hall('grass'))).toBe('longhouse');
  });

  it("draws a Lumberjack in a living forest with its biome's art, in the NE, E and SE rotations the art ships", () => {
    expect(KEY_FAMILY.lumberjackmixed).toBe('lumberjack_mixed');
    expect(KEY_FAMILY.lumberjackbirch).toBe('lumberjack_birch');
    expect(KEY_FAMILY.lumberjacktaiga).toBe('lumberjack_taiga');
    const lumberjack = (tile: Partial<Tile>): Tile => ({ q: 0, r: 0, terrain: 'forest', buildingType: 'lumberjack', buildingLevel: 4, ...tile });

    expect(textureKeyFor(lumberjack({ forestKind: 'birch' }))).toBe('lumberjackbirch');
    expect(textureKeyFor(lumberjack({ forestKind: 'taiga' }))).toBe('lumberjacktaiga');
    expect(textureKeyFor(lumberjack({}))).toBe('lumberjackmixed');
    // Outside a living forest the biome rule does not apply: the retired plain lumberjack is replaced by the mixed one.
    expect(textureKeyFor(lumberjack({ forestKind: 'birch', wasted: true }))).toBe('lumberjackmixed');
    expect(textureKeyFor(lumberjack({ terrain: 'grass', forestKind: 'taiga' }))).toBe('lumberjackmixed');

    const textures = labelled([]);
    (textures.top as Record<string, unknown>).lumberjackbirch = Object.fromEntries(
      TILE_ORIENTATIONS.map((o) => [o, ['NE', 'E', 'SE'].includes(o) ? [`lumberjackbirch-top-${o}`] : []]),
    );
    const drawn = TILE_ORIENTATIONS.map((o) => topTextureFor(textures, lumberjack({ forestKind: 'birch', orientation: o, buildingLevel: 0 })));
    // TILE_ORIENTATIONS is E, NE, NW, W, SW, SE; the kept E, NE, SE are taken by index mod 3.
    expect(drawn).toEqual(['E', 'NE', 'SE', 'E', 'NE', 'SE'].map((o) => `lumberjackbirch-top-${o}`));
  });

  it('draws a Fishing Hut on a half shore with the lake art, and one on the coast with the coastal art', () => {
    const half: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'NW', buildingType: 'fishinghut', buildingLevel: 2, bog: bog('half', [], null, ['SE', 'E', 'NE']) };
    expect(textureKeyFor(half)).toBe('fisherhutlake');
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'sea', isCoastalWater: true, buildingType: 'fishinghut' })).toBe('fishinghut');

    // The hut's rotation follows its shore's water edges, not the tile's cosmetic orientation.
    const textures = labelled(['fisherhutlake']);
    const shoreOrientation = bogOrientationFor(half.bog!, 'NW');
    expect(shoreOrientation).not.toBe('NW');
    expect(baseTextureFor(textures, half)).toBe(`fisherhutlake-base-${shoreOrientation}`);
    expect(topTextureFor(textures, half)).toBe(`fisherhutlake-top-${shoreOrientation}`);
  });

  it('draws a Fishing Hut on a shore with the lake shore art, turned like the shore, and never on other bog kinds', () => {
    const shore: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'NW', buildingType: 'fishinghut', buildingLevel: 2, bog: bog('shore', [], null, ['SE', 'E']) };
    expect(textureKeyFor(shore)).toBe('fisherhutlakeshore');
    expect(textureKeyFor({ ...shore, bog: bog('mouth', ['W'], 'E', ['E']) })).toBe('fishinghut');

    const textures = labelled(['fisherhutlakeshore']);
    const shoreOrientation = bogOrientationFor(shore.bog!, 'NW');
    expect(shoreOrientation).not.toBe('NW');
    expect(baseTextureFor(textures, shore)).toBe(`fisherhutlakeshore-base-${shoreOrientation}`);
    expect(topTextureFor(textures, shore)).toBe(`fisherhutlakeshore-top-${shoreOrientation}`);
  });

  it('draws a Fishing Hut on an inlet with the inlet art, turned like the inlet tile', () => {
    const inlet: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'NW', buildingType: 'fishinghut', buildingLevel: 2, bog: bog('inlet', [], null, ['SE']) };
    expect(textureKeyFor(inlet)).toBe('fisherhutinlet');

    const textures = labelled(['fisherhutinlet']);
    const inletOrientation = bogOrientationFor(inlet.bog!, 'NW');
    expect(inletOrientation).not.toBe('NW');
    expect(baseTextureFor(textures, inlet)).toBe(`fisherhutinlet-base-${inletOrientation}`);
    expect(topTextureFor(textures, inlet)).toBe(`fisherhutinlet-top-${inletOrientation}`);
  });

  it('draws a Hammer Forge on a creek as the straight or bend river mill, turned like the creek', () => {
    const straight: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'SW', buildingType: 'hammerschmiede', buildingLevel: 1, bog: bog('creek', ['W'], 'E') };
    const bend: Tile = { ...straight, bog: bog('creek', ['E'], 'SW') };
    expect(textureKeyFor(straight)).toBe('hammerschmiede');
    expect(textureKeyFor(bend)).toBe('hammerschmiedebend');

    const textures = labelled(['hammerschmiede', 'hammerschmiedebend']);
    expect(topTextureFor(textures, straight)).toBe(`hammerschmiede-top-${bogOrientationFor(straight.bog!, 'SW')}`);
    expect(topTextureFor(textures, bend)).toBe(`hammerschmiedebend-top-${bogOrientationFor(bend.bog!, 'SW')}`);
    // The creek's art rotation, not the tile's random one, decides it.
    expect(bogOrientationFor(straight.bog!, 'SW')).not.toBe('SW');
  });

  it('keeps the tile’s own rotation for buildings on plain moss (bog-ore works, Clay Brickworks)', () => {
    const textures = labelled(['bogoreworks', 'claybrickworks']);
    for (const type of ['bogoreworks', 'claybrickworks'] as const) {
      const tile: Tile = { q: 0, r: 0, terrain: 'bog', orientation: 'NE', buildingType: type, buildingLevel: 3, bog: bog('bog') };
      expect(textureKeyFor(tile)).toBe(type);
      expect(topTextureFor(textures, tile)).toBe(`${type}-top-NE`);
    }
  });

  it('draws a lake decoration with its variant’s art in its variant’s one rotation', () => {
    const textures = labelled(['lakeweir', 'lakeoreboat', 'lakefishboat', 'lake']);
    const lake = (lakeProp: NonNullable<Tile['lakeProp']>, orientation: Tile['orientation']): Tile => ({
      q: 0,
      r: 0,
      terrain: 'lake',
      orientation,
      variant: 2,
      bog: bog('lake'),
      lakeProp,
    });

    expect(textureKeyFor(lake('oreboat', 'NE'))).toBe('lakeoreboat');
    expect(textureKeyFor(lake('fishboat', 'NE'))).toBe('lakefishboat');
    expect(textureKeyFor(lake('weir', 'NE'))).toBe('lakeweir');
    // Boats exist in one camera only (ore boat SW, fishing boat W), whatever the tile's own orientation.
    for (const own of ['E', 'NE', 'SE', 'W'] as const) {
      expect(topTextureFor(textures, lake('oreboat', own))).toBe('lakeoreboat-top-SW');
      expect(baseTextureFor(textures, lake('oreboat', own))).toBe('lakeoreboat-base-SW');
      expect(topTextureFor(textures, lake('fishboat', own))).toBe('lakefishboat-top-W');
    }
    // The weir has all six rotations: it keeps the tile's own.
    expect(topTextureFor(textures, lake('weir', 'NE'))).toBe('lakeweir-top-NE');
    expect(topTextureFor(textures, lake('weir', 'SE'))).toBe('lakeweir-top-SE');
    // A plain lake has no decoration.
    expect(textureKeyFor({ q: 0, r: 0, terrain: 'lake', bog: bog('lake') })).toBe('lake');
  });

  it('plays a boat’s clip from its own key, as level 0', () => {
    const textures = labelled(['lakeoreboat']);
    const boat = { textures: ['f0', 'f1'], fps: 6, playback: 'loop', pause: 0, rest: 'rest' };
    (textures.animTop as Record<string, unknown>).lakeoreboat = Object.fromEntries(
      TILE_ORIENTATIONS.map((o) => [o, o === 'SW' ? [boat] : []]),
    );
    const tile: Tile = { q: 0, r: 0, terrain: 'lake', orientation: 'E', bog: bog('lake'), lakeProp: 'oreboat' };

    expect(topAnimFor(textures, tile)).toEqual(boat);
    expect(topAnimFor(textures, { ...tile, lakeProp: undefined })).toBeUndefined();
  });

  it('classifies a boat clip by its variant, not by a `_levelNNN` in its name', () => {
    const boat = clip({
      name: 'boglake_SW_variant005',
      orientation: 'SW',
      frames: ['a', 'b'],
      family: 'boglake',
      variant: 'variant005',
      overlay: true,
      rest: 'boglake_SW_variant005_rest',
    });
    // Without a level rule a variant clip is not a level clip at all.
    expect(classifyFamilyClips([boat], resolveAll).SW.size).toBe(0);
    const byVariant = classifyFamilyClips([boat], resolveAll, () => 0);
    expect(byVariant.SW.get(0)).toEqual({
      textures: ['a', 'b'],
      fps: 6,
      playback: 'loop',
      pause: 0,
      rest: 'boglake_SW_variant005_rest',
    });
  });
});

// The wall set (3D_assets docs/wall-tiles.md): which art a palisade or gate hex draws — the piece and camera its wall neighbours decide,
// game levels 1-3 on art level000-002 — and that the vendored atlas really carries every frame that asks for.
describe('palisade art', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  const flagsOf = (dirs: number[]): boolean[] => [0, 1, 2, 3, 4, 5].map((d) => dirs.includes(d));
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }
  function emptyTextures(): TileTextures {
    return {
      base: {},
      baseIndexed: {},
      top: {},
      animTop: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      riverBase: {} as TileTextures['riverBase'],
      riverTop: {} as TileTextures['riverTop'],
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;
  }

  it('maps every piece to the atlas family the art ships under', () => {
    expect(
      (['straight180', 'bend60', 'bend120', 'gate180', 'end', 'end_coast'] as const).map((piece) => KEY_FAMILY[PALISADE_TEXTURE_KEY[piece]]),
    ).toEqual([
      'palisade_straight180',
      'palisade_bend60',
      'palisade_bend120',
      'palisade_gate180',
      'palisade_end',
      'palisade_end_coast',
    ]);
  });

  it.each([
    // [wall neighbours, gate, coastal water, expected key, expected camera file]
    // The file for a piece whose canonical W edge faces direction dW is TILE_ORIENTATIONS[(2 - dW) mod 6] (palisadeTiles.ts).
    [[0, 3], false, false, 'palisadestraight', 'NW'], // E and W neighbours: a straight, its W edge on direction 0 (dW 0 -> file NW)
    [[0, 3], true, false, 'palisadegatepiece', 'NW'],
    [[1, 4], false, false, 'palisadestraight', 'NE'], // NE and SW: dW 1 -> file NE
    [[3, 4], false, false, 'palisadebend60', 'SE'], // W - SW: the tight turn with its W edge facing direction 3 (dW 3 -> file SE)
    [[3, 5], false, false, 'palisadebend120', 'SE'], // W - SE: the wide turn, W edge on direction 3
    [[3], false, false, 'palisadeend', 'SE'], // a land end whose wall runs west
    [[3], false, true, 'palisadeendcoast', 'SE'], // the sea end, on water
  ] as const)('walls at %j (gate %s, water %s) draw %s from the %s camera', (dirs, gate, coastalWater, key, camera) => {
    const art = palisadeArtFor({ wallNeighbours: flagsOf([...dirs]), coastalWater, gate });

    expect(art).toEqual({ key, orientation: camera });
  });

  it('turns a wall in all six rotations: the camera file steps one place per direction', () => {
    const files = [0, 1, 2, 3, 4, 5].map((dW) => palisadeArtFor({ wallNeighbours: flagsOf([dW, (dW + 1) % 6]), coastalWater: false, gate: false }));

    expect(files.every((a) => a.key === 'palisadebend60')).toBe(true);
    expect(new Set(files.map((a) => a.orientation)).size).toBe(6);
  });

  it('draws a free-standing post as an end (a sea end on water) rather than nothing when the wall cannot be resolved', () => {
    expect(palisadeArtFor({ wallNeighbours: flagsOf([]), coastalWater: false, gate: false }).key).toBe('palisadeend');
    expect(palisadeArtFor({ wallNeighbours: flagsOf([]), coastalWater: true, gate: false }).key).toBe('palisadeendcoast');
    // A branch (an admin-placed wall can have one) is not drawable as any piece either.
    expect(palisadeArtFor({ wallNeighbours: flagsOf([0, 2, 4]), coastalWater: false, gate: false }).key).toBe('palisadeend');
  });

  it('draws a foundation from level000 and game levels 1-3 from level001-003, clamping to the richest rung the atlas has', () => {
    const textures = emptyTextures();
    const art = palisadeArtFor({ wallNeighbours: flagsOf([0, 3]), coastalWater: false, gate: false });
    const tile = (level: number): Tile => ({ q: 0, r: 0, terrain: 'grass', orientation: 'SE', buildingType: 'palisade', buildingLevel: level });

    // Today's atlas: level000-002 only, so level 3 falls back to level002.
    textures.top.palisadestraight = orientationMap(['site', 'level1', 'level2'] as unknown as never);
    expect(topTextureFor(textures, tile(0), art)).toBe('site');
    expect(topTextureFor(textures, tile(1), art)).toBe('level1');
    expect(topTextureFor(textures, tile(2), art)).toBe('level2');
    expect(topTextureFor(textures, tile(3), art)).toBe('level2');

    // Re-rendered art with a fourth stage needs no code change.
    textures.top.palisadestraight = orientationMap(['site', 'level1', 'level2', 'level3'] as unknown as never);
    expect(topTextureFor(textures, tile(3), art)).toBe('level3');
  });

  it('draws the sea end\'s own base per art level, on the water hex', () => {
    const textures = emptyTextures();
    textures.baseIndexed.palisadeendcoast = orientationMap(['coast-base-0', 'coast-base-1', 'coast-base-2'] as unknown as never);
    textures.base.sea = orientationMap('sea-base' as unknown as never);
    const art = palisadeArtFor({ wallNeighbours: flagsOf([3]), coastalWater: true, gate: false });
    const tile = (level: number): Tile => ({
      q: 0, r: 0, terrain: 'sea', isCoastalWater: true, orientation: 'SE', buildingType: 'palisade', buildingLevel: level,
    });

    expect(baseTextureFor(textures, tile(0), art)).toBe('coast-base-0');
    expect(baseTextureFor(textures, tile(1), art)).toBe('coast-base-1');
    expect(baseTextureFor(textures, tile(3), art)).toBe('coast-base-2');
  });

  it.each([
    ['grass', 'grass-base'],
    ['forest', 'forest-floor-base'],
    ['sand', 'sand-base'],
    ['bog', 'bog-base'],
  ] as const)('a wall on %s keeps that ground underneath, in the hex\'s own rotation, and draws no tree variant', (terrain, ground) => {
    const textures = emptyTextures();
    for (const [key, name] of [['grass', 'grass-base'], ['forest', 'forest-floor-base'], ['sand', 'sand-base']] as const) {
      textures.base[key] = Object.fromEntries(ORIENTATIONS.map((o) => [o, `${name}-${o}`])) as never;
    }
    // Bog bases are per variant (the plain one first); a wall hex takes the plain one, in the bog hex's own rotation.
    textures.baseIndexed.bog = Object.fromEntries(ORIENTATIONS.map((o) => [o, [`bog-base-${o}`, `bog-variant1-${o}`]])) as never;
    textures.top.forest = orientationMap(['forest-trees'] as unknown as never);
    textures.top.palisadestraight = orientationMap(['wall-site', 'wall-1'] as unknown as never);
    const art = palisadeArtFor({ wallNeighbours: flagsOf([0, 3]), coastalWater: false, gate: false });
    const tile: Tile = {
      q: 0, r: 0, terrain, orientation: 'NE', buildingType: 'palisade', buildingLevel: 1, variant: 1,
      ...(terrain === 'bog' ? { bog: { q: 0, r: 0, kind: 'bog' as const, inDirections: [], outDirection: null, waterEdges: [] } } : {}),
    };

    // The ground is the terrain's own base at the tile's rotation (not the wall's camera file), the top is the wall's.
    expect(baseTextureFor(textures, tile, art)).toBe(`${ground}-NE`);
    expect(topTextureFor(textures, tile, art)).toBe('wall-1');
  });

  it('a Longhouse on sand takes its base from its own art, not the plain sand ground', () => {
    const textures = emptyTextures();
    textures.base.sand = Object.fromEntries(ORIENTATIONS.map((o) => [o, `sand-base-${o}`])) as never;
    textures.baseIndexed.longhousesand = orientationMap(['beach-base-0', 'beach-base-1'] as unknown as never);
    const tile: Tile = { q: 0, r: 0, terrain: 'sand', orientation: 'NE', buildingType: 'longhouse', buildingLevel: 1 };

    expect(baseTextureFor(textures, tile)).toBe('beach-base-1');
  });

  it('keeps the sea end on its own coastal base', () => {
    const textures = emptyTextures();
    textures.base.sea = orientationMap('sea-base' as unknown as never);
    textures.baseIndexed.palisadeendcoast = orientationMap(['coast-0', 'coast-1'] as unknown as never);
    const art = palisadeArtFor({ wallNeighbours: flagsOf([3]), coastalWater: true, gate: false });
    const tile: Tile = { q: 0, r: 0, terrain: 'sea', isCoastalWater: true, orientation: 'NE', buildingType: 'palisade', buildingLevel: 1 };

    expect(baseTextureFor(textures, tile, art)).toBe('coast-1');
  });

  it('classifies the pack\'s palisade frame names into one top per camera and art level', () => {
    const frames = ORIENTATIONS.flatMap((o) =>
      [0, 1, 2].map((l) => ({ name: `palisade_end_${o}_level00${l}`, layer: 'top' as const, value: `${o}${l}` })),
    );
    const classified = classifyFamilyFrames(collapseLetteredLevels(frames));

    expect(classified.top!.E).toEqual(['E0', 'E1', 'E2']);
    expect(classified.top!.SE).toEqual(['SE0', 'SE1', 'SE2']);
    expect(classified.base).toBeUndefined();
  });

  // The vendored atlas manifests (a gitignored submodule: absent where it was not checked out, then the check is skipped).
  const manifests = import.meta.glob('../../../vendor/bg_assets_hextile/atlas/buildings-{static,level1}-*.json', {
    eager: true,
    import: 'default',
  }) as Record<string, { frames: Record<string, unknown> }>;
  const vendored = Object.keys(manifests).length > 0;

  it.skipIf(!vendored)('the vendored atlas carries every frame the wall pieces can ask for', () => {
    const frames = new Set<string>();
    for (const manifest of Object.values(manifests)) {
      for (const name of Object.keys(manifest.frames)) if (name.startsWith('palisade_')) frames.add(name);
    }
    const missing: string[] = [];
    for (const family of Object.values(PALISADE_FAMILY)) {
      for (const dir of ORIENTATIONS) {
        for (const level of [0, 1, 2]) {
          const top = `${family}_${dir}_level00${level}`;
          if (!frames.has(top)) missing.push(top);
          // The sea end brings its own base per level; the land pieces stand on the hex's own ground.
          if (family === 'palisade_end_coast' && !frames.has(`${top}_base`)) missing.push(`${top}_base`);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});

// The Utgard wall set and the Jötun watchtower (wasted pack): the server resolves piece and camera, the renderer draws them at the
// site's level (level000 breached/taken, level001 damaged, level002 full/garrisoned) and the vendored atlas carries every frame.
describe('endgame site art', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  function orientationMap<T>(value: T) {
    return Object.fromEntries(ORIENTATIONS.map((o) => [o, value])) as Record<(typeof ORIENTATIONS)[number], T>;
  }
  function emptyTextures(): TileTextures {
    return {
      base: {},
      baseIndexed: {},
      top: {},
      animTop: {},
      coastalBase: orientationMap([]),
      wastedCoastalBase: orientationMap([]),
      coastalTop: orientationMap([]),
      wastedCoastalTop: orientationMap([]),
      riverBase: {} as TileTextures['riverBase'],
      riverTop: {} as TileTextures['riverTop'],
      lavaRiverBase: {},
      lavaRiverTop: {},
      giants: {},
      giantAnims: {},
    } as unknown as TileTextures;
  }
  const wall = (piece: NonNullable<Tile['utgardWall']>['piece'], level: number, dir: NonNullable<Tile['utgardWall']>['dir'] = 'NW'): Tile => ({
    q: 0, r: 0, terrain: 'grass', wasted: true, orientation: 'SE', utgardWall: { ring: 'inner', piece, dir, isGate: piece === 'gate180', level },
  });

  it('maps every piece and the tower to the atlas family the art ships under', () => {
    expect(
      (['straight180', 'bend60', 'bend120', 'gate180', 'end', 'end_coast'] as const).map((piece) => KEY_FAMILY[UTGARD_WALL_TEXTURE_KEY[piece]]),
    ).toEqual([
      'utgardwall_straight180',
      'utgardwall_bend60',
      'utgardwall_bend120',
      'utgardwall_gate180',
      'utgardwall_end',
      'utgardwall_end_coast',
    ]);
    expect(KEY_FAMILY.jotunwatchtower).toBe('jotunwatchtower');
  });

  it('draws the server-resolved piece in the server-resolved camera, not the tile\'s own rotation', () => {
    const drawn = endgameDrawTile(wall('bend120', 2, 'SW'))!;
    expect(drawn.art).toEqual({ key: 'utgardwallbend120', orientation: 'SW' });
    expect(endgameDrawTile(wall('gate180', 2, 'E'))!.art.key).toBe('utgardwallgate');
    expect(endgameDrawTile({ q: 0, r: 0, terrain: 'grass', jotunTower: { orientation: 'NE', level: 2 } })!.art).toEqual({
      key: 'jotunwatchtower',
      orientation: 'NE',
    });
    expect(endgameDrawTile({ q: 0, r: 0, terrain: 'grass' })).toBeUndefined();
  });

  it('draws a wall at its current level: rubble, damaged, full', () => {
    const textures = emptyTextures();
    textures.top.utgardwallstraight = orientationMap(['rubble', 'damaged', 'full'] as unknown as never);

    for (const [level, texture] of [[0, 'rubble'], [1, 'damaged'], [2, 'full']] as const) {
      const drawn = endgameDrawTile(wall('straight180', level))!;
      expect(topTextureFor(textures, drawn.tile, drawn.art)).toBe(texture);
    }
  });

  it('draws the tower at its level too, on the hex\'s own wasted ground', () => {
    const textures = emptyTextures();
    textures.top.jotunwatchtower = orientationMap(['taken', 'damaged', 'garrisoned'] as unknown as never);
    textures.base.wasteland = orientationMap('wasteland-base' as unknown as never);
    const tile: Tile = { q: 0, r: 0, terrain: 'grass', wasted: true, orientation: 'SE', jotunTower: { orientation: 'SE', level: 2 } };
    const drawn = endgameDrawTile(tile)!;

    expect(topTextureFor(textures, drawn.tile, drawn.art)).toBe('garrisoned');
    expect(baseTextureFor(textures, drawn.tile, drawn.art)).toBe('wasteland-base');
    expect(topTextureFor(textures, endgameDrawTile({ ...tile, jotunTower: { orientation: 'SE', level: 0 } })!.tile, drawn.art)).toBe('taken');
  });

  it('keeps a land wall on the wasted ground and the shore end on its own coastal base per level', () => {
    const textures = emptyTextures();
    textures.base.wasteland = orientationMap('wasteland-base' as unknown as never);
    textures.baseIndexed.utgardwallendcoast = orientationMap(['coast-0', 'coast-1', 'coast-2'] as unknown as never);
    const land = endgameDrawTile(wall('straight180', 2))!;
    expect(baseTextureFor(textures, land.tile, land.art)).toBe('wasteland-base');

    const shore: Tile = {
      q: 0, r: 0, terrain: 'sea', isCoastalWater: true, orientation: 'SE',
      utgardWall: { ring: 'outer', piece: 'end_coast', dir: 'W', isGate: false, level: 1 },
    };
    const drawn = endgameDrawTile(shore)!;
    expect(baseTextureFor(textures, drawn.tile, drawn.art)).toBe('coast-1');
  });

  const manifests = import.meta.glob('../../../vendor/bg_assets_hextile/atlas/wasted-buildings-{static,level1}-*.json', {
    eager: true,
    import: 'default',
  }) as Record<string, { frames: Record<string, unknown> }>;
  const vendored = Object.keys(manifests).length > 0;

  it.skipIf(!vendored)('the vendored wasted atlas carries every frame the walls and towers can ask for', () => {
    const frames = new Set<string>();
    for (const manifest of Object.values(manifests)) {
      for (const name of Object.keys(manifest.frames)) if (name.startsWith('utgardwall_') || name.startsWith('jotunwatchtower_')) frames.add(name);
    }
    const missing: string[] = [];
    for (const family of [...Object.values(UTGARD_WALL_TEXTURE_KEY).map((k) => KEY_FAMILY[k]!), 'jotunwatchtower']) {
      for (const dir of ORIENTATIONS) {
        for (const level of [0, 1, 2]) {
          const top = `${family}_${dir}_level00${level}`;
          if (!frames.has(top)) missing.push(top);
          if (family === 'utgardwall_end_coast' && !frames.has(`${top}_base`)) missing.push(`${top}_base`);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});

// The biome forests (3D_assets hextile143-145): forest_taiga / forest_birch / forest_mixed replace foresttile on living islands,
// fall back to it while the atlas has no frames for them, and play a wind-sway clip per top variant on one shared clock.
describe('biome forest art', () => {
  const fakeTexture = (name: string) => ({ label: name }) as unknown as Texture;

  /** A `terrain`-atlas stand-in holding `family`'s plain + `variantCount` variant tops and a base, camera E only. */
  function terrainAtlas(family: string, variantCount: number): LoadedAtlas {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    const add = (name: string, layer: 'base' | 'top') => {
      atlas.textures[name] = fakeTexture(name);
      atlas.frameMeta[name] = { family, layer };
    };
    add(`${family}_E`, 'top');
    for (let v = 0; v < variantCount; v++) add(`${family}_E_variant${String(v).padStart(3, '0')}`, 'top');
    add(`${family}_E_base`, 'base');
    return atlas;
  }

  /** A `buildings-anim` stand-in: one 4-frame overlay clip per variant (null = the plain pass), frames + rest image on `family`. */
  function animAtlas(family: string, variants: (string | null)[]): LoadedAtlas {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    for (const variant of variants) {
      const name = variant === null ? `${family}_E` : `${family}_E_${variant}`;
      const frames = [0, 1, 2, 3].map((i) => `${name}_f0${i}`);
      for (const f of [...frames, `${name}_rest`]) {
        atlas.textures[f] = fakeTexture(f);
        atlas.frameMeta[f] = { family, layer: 'top' };
      }
      atlas.clips[name] = {
        name, family, orientation: 'E', camera: 'E', layer: 'top', source_level: null, variant, pass_suffix: '',
        anim_type: 'loop', playback: 'loop', fps: 4, pause: 0, frame_count: 4, frame_padding: 2, frames, parts: [],
        overlay: true, rest: `${name}_rest`,
      } as unknown as AtlasClip;
    }
    return atlas;
  }

  const forestTile = (extra: Partial<Tile> = {}): Tile => ({ q: 0, r: 0, terrain: 'forest', orientation: 'E', ...extra });

  describe('textureKeyFor', () => {
    it('maps each forestKind to its biome key and an undefined kind to mixed', () => {
      expect(textureKeyFor(forestTile({ forestKind: 'taiga' }))).toBe('forest_taiga');
      expect(textureKeyFor(forestTile({ forestKind: 'birch' }))).toBe('forest_birch');
      expect(textureKeyFor(forestTile({ forestKind: 'mixed' }))).toBe('forest_mixed');
      expect(textureKeyFor(forestTile())).toBe('forest_mixed');
    });

    it('keeps a wasted forest on deadforest whatever its forestKind', () => {
      expect(textureKeyFor(forestTile({ wasted: true, forestKind: 'taiga' }))).toBe('deadforest');
      expect(textureKeyFor(forestTile({ wasted: true }))).toBe('deadforest');
    });

    it('ships a family per biome key, in the atlas under the same name', () => {
      expect(KEY_FAMILY.forest_taiga).toBe('forest_taiga');
      expect(KEY_FAMILY.forest_birch).toBe('forest_birch');
      expect(KEY_FAMILY.forest_mixed).toBe('forest_mixed');
    });
  });

  describe('fallback to foresttile while the atlas has no biome art', () => {
    it('draws plain foresttile when the biome family is absent, whatever the biome variant', () => {
      const textures = buildTileTextures([terrainAtlas('foresttile', 2)]);
      // The variant indexes the biome looks; on foresttile index 1 would be the bear variant on ~84% of forests.
      expect(topTextureFor(textures, forestTile({ forestKind: 'taiga', variant: 1 }))).toBe(textures.top.forest!.E[0]);
      expect(topTextureFor(textures, forestTile({ forestKind: 'taiga', variant: 2 }))).toBe(textures.top.forest!.E[0]);
      expect(topTextureFor(textures, forestTile({ forestKind: 'taiga', variant: 3 }))).toBe(textures.top.forest!.E[0]);
      expect(baseTextureFor(textures, forestTile({ forestKind: 'birch' }))).toBe(textures.base.forest!.E);
      expect(topAnimFor(textures, forestTile({ forestKind: 'taiga', variant: 1 }))).toBeUndefined();
    });

    it('switches to the biome art as soon as its frames are loaded, and only for the kinds that have them', () => {
      const textures = buildTileTextures([terrainAtlas('foresttile', 2), terrainAtlas('forest_taiga', 3)]);
      expect(topTextureFor(textures, forestTile({ forestKind: 'taiga', variant: 3 }))).toBe(textures.top.forest_taiga!.E[3]);
      expect(baseTextureFor(textures, forestTile({ forestKind: 'taiga' }))).toBe(textures.base.forest_taiga!.E);
      // birch has no frames: still foresttile.
      expect(topTextureFor(textures, forestTile({ forestKind: 'birch', variant: 1 }))).toBe(textures.top.forest!.E[0]);
    });

    it('leaves a wasted forest on deadforest art', () => {
      const textures = buildTileTextures([terrainAtlas('foresttile', 2), terrainAtlas('deadforest', 1), terrainAtlas('forest_taiga', 3)]);
      expect(topTextureFor(textures, forestTile({ wasted: true, forestKind: 'taiga' }))).toBe(textures.top.deadforest!.E[0]);
    });
  });

  describe('clips', () => {
    it('slots a clip by its variant: null = index 0, variantNNN = NNN + 1', () => {
      expect(clipVariantSlot({ variant: null })).toBe(0);
      expect(clipVariantSlot({ variant: 'variant000' })).toBe(1);
      expect(clipVariantSlot({ variant: 'variant002' })).toBe(3);
      expect(clipVariantSlot({ variant: 'weird' })).toBeUndefined();
    });

    it('classifies a terrain family manifest by variant, with rest images, and marks them shared-clock', () => {
      const anim = animAtlas('forest_taiga', [null, 'variant000', 'variant002']);
      const textures = buildTileTextures([terrainAtlas('forest_taiga', 3)], anim);
      const slots = textures.animTop.forest_taiga!.E;
      expect(slots).toHaveLength(4);
      expect(slots[0]!.textures).toHaveLength(4);
      expect(slots[0]!.rest).toBe(anim.textures['forest_taiga_E_rest']);
      expect(slots[1]!.textures[2]).toBe(anim.textures['forest_taiga_E_variant000_f02']);
      expect(slots[2]).toBeUndefined(); // glade has no clip in this manifest
      expect(slots[3]!.rest).toBe(anim.textures['forest_taiga_E_variant002_rest']);
      expect(slots.filter(Boolean).every((c) => c!.sharedClock === true && c!.fps === 4)).toBe(true);
      // topAnimFor reads the slot of the tile's variant (index + 1 for variants, no building level involved).
      expect(topAnimFor(textures, forestTile({ forestKind: 'taiga', variant: 3 }))).toBe(slots[3]);
      expect(topAnimFor(textures, forestTile({ forestKind: 'taiga', variant: 2 }))).toBeUndefined();
    });

    it('drops a clip whose rest image does not resolve', () => {
      const anim = animAtlas('forest_taiga', [null]);
      delete anim.textures['forest_taiga_E_rest'];
      const textures = buildTileTextures([terrainAtlas('forest_taiga', 3)], anim);
      expect(textures.animTop.forest_taiga).toBeUndefined();
    });

    it('does not slot other terrain clips as shared-clock (a building clip keeps its own start)', () => {
      const anim = animAtlas('foresttile', [null]);
      const textures = buildTileTextures([terrainAtlas('foresttile', 2)], anim);
      expect(textures.animTop.forest).toBeUndefined();
    });

    it('shares the clock for any family whose clip says shared_clock, carrying sway.frames_per_column (a building clip would do the same)', () => {
      const anim = animAtlas('foresttile', []);
      const frames = [0, 1, 2, 3].map((i) => `foresttile_E_level001_f0${i}`);
      for (const f of frames) anim.textures[f] = fakeTexture(f);
      anim.clips['foresttile_E_level001'] = {
        name: 'foresttile_E_level001', family: 'foresttile', orientation: 'E', camera: 'E', layer: 'top', source_level: null, variant: null,
        pass_suffix: '', anim_type: 'loop', playback: 'loop', fps: 4, pause: 0, frame_count: 4, frame_padding: 2, frames, parts: [],
        shared_clock: true, sway: { wavelength: 6, frames_per_column: 2 },
      } as unknown as AtlasClip;
      const textures = buildTileTextures([terrainAtlas('foresttile', 2)], anim);
      const clip = textures.animTop.forest!.E[1]!;
      expect(clip.sharedClock).toBe(true);
      expect(clip.framesPerColumn).toBe(2);
      expect(clip.swayPeriod).toBe(8);
    });

    it('classifyFamilyClips ignores a malformed sway but keeps shared_clock; no new fields means no shared clock', () => {
      const base = {
        name: 'x_E_level001', family: 'x', orientation: 'E', camera: 'E', layer: 'top', variant: null, playback: 'loop', fps: 4, pause: 0, frames: ['a'],
      } as unknown as AtlasClip;
      const run = (extra: Partial<AtlasClip>) => classifyFamilyClips([{ ...base, ...extra }], (n) => n).E.get(1)!;
      expect(run({ shared_clock: true, sway: { wavelength: 6, frames_per_column: 2 } })).toMatchObject({ sharedClock: true, framesPerColumn: 2 });
      expect(run({ shared_clock: true, sway: { wavelength: 6, frames_per_column: 1.5 } })).toMatchObject({ sharedClock: true, framesPerColumn: 0 });
      expect(run({ shared_clock: true, sway: { wavelength: 6, frames_per_column: -1 } })).toMatchObject({ framesPerColumn: 0 });
      expect(run({}).sharedClock).toBeUndefined();
      expect(swayFramesPerColumn({ sway: { wavelength: 6, frames_per_column: 0 } })).toBe(0);
      expect(swayFramesPerColumn({})).toBe(0);
      expect(swayPeriodFrames({ sway: { wavelength: 6, frames_per_column: 4 } })).toBe(16);
      expect(swayPeriodFrames({ sway: { wavelength: 6, frames_per_column: 0 } })).toBe(0);
      expect(swayPeriodFrames({})).toBe(0);
      expect(run({ shared_clock: true, sway: { wavelength: 6, frames_per_column: 4 } })).toMatchObject({ swayPeriod: 16 });
      expect(run({ shared_clock: true }).swayPeriod).toBeUndefined();
    });

    it('the forest fallback (no new fields) is shared-clock with a column offset of 0', () => {
      const textures = buildTileTextures([terrainAtlas('forest_taiga', 3)], animAtlas('forest_taiga', [null]));
      const clip = textures.animTop.forest_taiga!.E[0]!;
      expect(clip.sharedClock).toBe(true);
      expect(clip.framesPerColumn ?? 0).toBe(0);
    });

    it('keeps a later, fuller terrain clip batch over an earlier partial one when merging', () => {
      const terrain = terrainAtlas('forest_taiga', 3);
      const partial = buildTileTextures([terrain], animAtlas('forest_taiga', [null]));
      const full = buildTileTextures([terrain], animAtlas('forest_taiga', [null, 'variant000']));
      const merged = mergeTileTextures(mergeTileTextures(buildTileTextures([terrain]), partial), full);
      expect(merged.animTop.forest_taiga!.E[1]).toBeDefined();
    });
  });

  describe('global clock', () => {
    const sway = clipTimingOf({ frameRects: new Array(8).fill(0), fps: 4, playback: 'loop', pause: 0 });

    it('offsets the gust per map column: adjacent columns (2 frames per column, 8 frames) are exactly 2 frames apart at every clock time', () => {
      for (let clockMs = 0; clockMs < 6000; clockMs += 37) {
        const g = Math.floor((clockMs / 1000) * 4);
        for (const col of [-9, -3, -1, 0, 1, 2, 7, 8, 25]) {
          const here = sharedClockPlayback(sway, clockMs, 2 * col).frame;
          const right = sharedClockPlayback(sway, clockMs, 2 * (col + 1)).frame;
          expect(here).toBe((((g - 2 * col) % 8) + 8) % 8);
          expect((here - right + 8) % 8).toBe(2); // the column to the right is 2 frames behind
        }
      }
    });

    it('stays in lockstep after advancing by the same deltas, and a zero offset is the plain shared clock', () => {
      const a = sharedClockPlayback(sway, 777, 0);
      const b = sharedClockPlayback(sway, 777, 2);
      for (const delta of [16, 250, 90, 400, 1000, 33]) {
        a.playedMs += delta;
        b.playedMs += delta;
        expect((clipFrameIndex(sway, a.playedMs) - clipFrameIndex(sway, b.playedMs) + 8) % 8).toBe(2);
      }
      expect(sharedClockPlayback(sway, 777, 0)).toEqual({ playedMs: 777, frame: clipFrameIndex(sway, 777) });
    });

    const timing = clipTimingOf({ frameRects: [0, 0, 0, 0], fps: 4, playback: 'loop', pause: 0 });

    it('starts a clip at the shared clock time: every tile shows frame floor(t * fps) mod 4 whenever it spawned', () => {
      for (const clockMs of [0, 260, 1010, 9999]) {
        const start = sharedClockPlayback(timing, clockMs);
        expect(start.frame).toBe(Math.floor((clockMs / 1000) * 4) % 4);
        expect(start.frame).toBe(clipFrameIndex(timing, clockMs));
        expect(start.playedMs).toBe(clockMs);
      }
    });

    it('two tiles spawned at different times stay on the same frame once advanced by the same deltas', () => {
      const a = sharedClockPlayback(timing, 400);
      const b = sharedClockPlayback(timing, 400);
      for (const delta of [16, 250, 90, 400]) {
        a.playedMs += delta;
        b.playedMs += delta;
        expect(clipFrameIndex(timing, a.playedMs)).toBe(clipFrameIndex(timing, b.playedMs));
      }
    });
  });
});

// The river bridge (3D_assets hextile135-137): three crossing families picked by the river tile's shape, oriented by the river like the
// Sawmill's, and drawn as the hex's plain river (never a bare terrain texture) while the atlas has no frames for them yet.
describe('river bridge art', () => {
  const fakeTexture = (name: string) => ({ label: name }) as unknown as Texture;
  const bridgeTile = (overrides: Partial<Tile> = {}): Tile =>
    ({ q: 0, r: 0, terrain: 'grass', buildingType: 'bridge', buildingLevel: 2, orientation: 'SE', ownerId: 's1', ...overrides }) as Tile;

  /** A `buildings-static` stand-in with `levels` art levels of one bridge family: a top and a base frame per level and camera. */
  function bridgeAtlas(family: string, levels: number): LoadedAtlas {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    for (const camera of TILE_ORIENTATIONS) {
      for (let l = 0; l < levels; l++) {
        const name = `${family}_${camera}_level${String(l).padStart(3, '0')}`;
        atlas.textures[name] = fakeTexture(name);
        atlas.frameMeta[name] = { family, layer: 'top' };
        atlas.textures[`${name}_base`] = fakeTexture(`${name}_base`);
        atlas.frameMeta[`${name}_base`] = { family, layer: 'base' };
      }
    }
    return atlas;
  }

  it('ships the three crossings under the atlas family names the art is rendered as', () => {
    expect(KEY_FAMILY.riverbridge).toBe('riverbridge');
    expect(KEY_FAMILY.riverbridgebend).toBe('riverbridge_bend');
    expect(KEY_FAMILY.riverbridgebend60).toBe('riverbridge_bend60');
  });

  it('picks the family by the river tile shape and the camera by the river, like the Sawmill', () => {
    const cases = [
      [riverTile('straight', 'W', null), 'riverbridge'],
      [riverTile('bend', 'NW', 'SW'), 'riverbridgebend'],
      [riverTile('bend60', 'NE', 'NW'), 'riverbridgebend60'],
    ] as const;
    for (const [river, key] of cases) {
      expect(riverBuildingArtFor('bridge', river)).toEqual({ key, orientation: riverArtFor(river, null).orientation });
      // The Sawmill stands on the same three shapes, on the same camera.
      expect(riverBuildingArtFor('bridge', river)!.orientation).toBe(riverBuildingArtFor('sawmill', river)!.orientation);
    }
  });

  it('draws no bridge art on a spring, a fork, a mouth or a stream', () => {
    for (const shape of ['spring', 'confluence', 'mouth'] as const) {
      expect(riverBuildingArtFor('bridge', riverTile(shape, 'W', 'E'))).toBeUndefined();
    }
    expect(riverBuildingArtFor('bridge', { ...riverTile('straight', 'W', null), width: 'stream' })).toBeUndefined();
  });

  it('keys a bridge tile to the straight family when no river tile is at hand', () => {
    expect(textureKeyFor(bridgeTile())).toBe('riverbridge');
  });

  describe('the art by level', () => {
    const river = riverTile('straight', 'W', null);
    const textures = buildTileTextures([bridgeAtlas('riverbridge', 5)]);
    const art = riverBuildingArtFor('bridge', river)!;

    it('resolves the bridge art for the river tile', () => {
      expect(art.key).toBe('riverbridge');
    });

    it('shows level000 (the building site) while level 1 is under construction, then each level in turn', () => {
      for (let level = 0; level <= 4; level++) {
        const tile = bridgeTile({ buildingLevel: level });
        expect(topTextureFor(textures, tile, art)).toBe(textures.top.riverbridge![art.orientation][level]);
        expect(baseTextureFor(textures, tile, art)).toBe(textures.baseIndexed.riverbridge![art.orientation][level]);
      }
    });
  });
});

// Coastal water's variants are split like any other tile: the water with the submerged part of a prop in `_base`, the prop
// above the water (the boat, the rock) as the top frame. Both layers have to draw, or the props vanish and only their
// underwater shadow is left.
describe('coastal water props', () => {
  const ORIENTATIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
  const fakeTexture = (name: string) => ({ label: name }) as unknown as Texture;

  /** A `terrain`-atlas stand-in for a coastal family: the plain look and `variantCount` prop looks, each a top + base, every camera. */
  function coastalAtlas(family: string, variantCount: number, split = true): LoadedAtlas {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    const add = (name: string, layer: 'base' | 'top') => {
      atlas.textures[name] = fakeTexture(name);
      atlas.frameMeta[name] = { family, layer };
    };
    for (const o of ORIENTATIONS) {
      const looks = [`${family}_${o}`, ...Array.from({ length: variantCount }, (_, v) => `${family}_${o}_variant${String(v).padStart(3, '0')}`)];
      for (const look of looks) {
        add(look, 'top');
        if (split) add(`${look}_base`, 'base');
      }
    }
    return atlas;
  }
  const label = (texture: Texture | undefined) => (texture as unknown as { label: string } | undefined)?.label;
  const coastal = (extra: Partial<Tile> = {}): Tile => ({ q: 0, r: 0, terrain: 'sea', isCoastalWater: true, orientation: 'SE', ...extra });

  it('draws a coastal variant as its base under its prop', () => {
    const textures = buildTileTextures([coastalAtlas('coastalwatertile', 2)]);

    expect(label(baseTextureFor(textures, coastal({ variant: 1 })))).toBe('coastalwatertile_SE_variant000_base');
    expect(label(topTextureFor(textures, coastal({ variant: 1 })))).toBe('coastalwatertile_SE_variant000');
    expect(label(baseTextureFor(textures, coastal({ variant: 2 })))).toBe('coastalwatertile_SE_variant001_base');
    expect(label(topTextureFor(textures, coastal({ variant: 2 })))).toBe('coastalwatertile_SE_variant001');
  });

  it('draws the wasted coast (blacksandcoast) the same way', () => {
    const textures = buildTileTextures([coastalAtlas('blacksandcoast', 3)]);
    const tile = coastal({ wasted: true, variant: 3 });

    expect(label(baseTextureFor(textures, tile))).toBe('blacksandcoast_SE_variant002_base');
    expect(label(topTextureFor(textures, tile))).toBe('blacksandcoast_SE_variant002');
  });

  it('draws an unsplit pack (one picture per variant) as the base, with no prop on top', () => {
    const textures = buildTileTextures([coastalAtlas('coastalwatertile', 2, false)]);

    expect(label(baseTextureFor(textures, coastal({ variant: 1 })))).toBe('coastalwatertile_SE_variant000');
    expect(topTextureFor(textures, coastal({ variant: 1 }))).toBeUndefined();
  });

  it('puts no coastal prop on open sea or under a building on the coast', () => {
    const textures = buildTileTextures([coastalAtlas('coastalwatertile', 2)]);

    expect(topTextureFor(textures, { q: 0, r: 0, terrain: 'sea', orientation: 'SE', variant: 1 })).toBeUndefined();
    expect(topTextureFor(textures, coastal({ variant: 1, buildingType: 'fishinghut', buildingLevel: 1 }))).toBeUndefined();
  });

  // The vendored atlas (a gitignored submodule: absent where it was not checked out, then the check is skipped).
  const manifests = import.meta.glob('../../../vendor/bg_assets_hextile/atlas/terrain-*.json', {
    eager: true,
    import: 'default',
  }) as Record<string, { frames: Record<string, unknown> }>;
  const vendored = Object.keys(manifests).length > 0;

  it.skipIf(!vendored)('the vendored coastal water ships its props as top frames over per-variant bases', () => {
    const frames = new Set(Object.values(manifests).flatMap((m) => Object.keys(m.frames)));
    for (const o of ORIENTATIONS) {
      for (const look of [`coastalwatertile_${o}_variant000`, `coastalwatertile_${o}_variant001`]) {
        expect(frames).toContain(look);
        expect(frames).toContain(`${look}_base`);
      }
    }
  });
});

describe('kept orientations', () => {
  it('maps every orientation onto the views the art ships, by modulo', () => {
    const kept = ['NE', 'SE'] as const;
    expect(TILE_ORIENTATIONS.map((o) => keptOrientation(o, kept))).toEqual(
      TILE_ORIENTATIONS.map((_o, i) => kept[i % 2]),
    );
    expect(keptOrientation('NW', [])).toBe('NW');
  });

  const giantViews = (os: readonly string[]) =>
    Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, os.includes(o) ? { C: `c_${o}` } : {}]));
  const giantAt = (family: NonNullable<Tile['giant']>['family'], orientation: TileOrientation) =>
    ({ family, anchor: { q: 0, r: 0 }, part: 'C', orientation }) as const;

  it('draws a giant whose pack ships only NE and SE in one of those two, and a full pack in its own orientation', () => {
    const textures = {
      giants: { 'naglfar#1': giantViews(['NE', 'SE']), giantutgard: giantViews(TILE_ORIENTATIONS) },
    } as unknown as TileTextures;
    for (const o of TILE_ORIENTATIONS) {
      expect(['NE', 'SE']).toContain(giantOrientationFor(textures, giantAt('naglfar', o), false, 1));
      expect(giantOrientationFor(textures, giantAt('giantutgard', o), true, 0)).toBe(o);
    }
  });

  it('draws a wasted volcano in the views its own wasted art ships, with no plain volcano art in the pack', () => {
    const textures = { giants: { giantvolcano_wasted: giantViews(['SW', 'SE']) } } as unknown as TileTextures;
    for (const o of TILE_ORIENTATIONS) {
      const orientation = giantOrientationFor(textures, giantAt('giantvolcano', o), true, 0);
      expect(['SW', 'SE']).toContain(orientation);
      expect(giantTopTextureFor(textures, 'giantvolcano_wasted', orientation, 'C')).toBeDefined();
    }
  });

  it('draws a building whose art ships only some rotations in one of them, and its clip with it', () => {
    const kept = ['NE', 'SW', 'SE'];
    const top = Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, kept.includes(o) ? ['l0', `top_${o}`] : []]));
    const anim = Object.fromEntries(
      TILE_ORIENTATIONS.map((o) => [o, kept.includes(o) ? [undefined, { textures: [`f_${o}`], fps: 6, playback: 'loop' }] : []]),
    );
    const textures = { top: { reindeerherder: top }, animTop: { reindeerherder: anim } } as unknown as TileTextures;
    const herder = (orientation: TileOrientation): Tile => ({
      q: 0,
      r: 0,
      terrain: 'grass',
      orientation,
      buildingType: 'reindeerherder',
      buildingLevel: 1,
    });
    // kept in TILE_ORIENTATIONS order: [NE, SW, SE]; E/W -> NE, NE/SW -> SW, NW/SE -> SE
    expect(TILE_ORIENTATIONS.map((o) => topTextureFor(textures, herder(o)))).toEqual(
      ['top_NE', 'top_SW', 'top_SE', 'top_NE', 'top_SW', 'top_SE'],
    );
    expect(topAnimFor(textures, herder('W'))?.textures).toEqual(['f_NE']);
  });
});

// Peak-style pieces (peakPieces.ts): the `peak` pack's part frames carry `bjarnoy.giant.hex`, and a water look's outflow hex has
// its own base family.
describe('peak piece art', () => {
  const fakeTexture = (name: string) => ({ label: name }) as unknown as Texture;

  /** A `peak-terrain` stand-in: `peaksc_pair` in camera E (part q1_r0 lands on map offset 0,1) and the seep look with its base. */
  function peakAtlas(): LoadedAtlas {
    const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
    const part = (name: string, family: string, hex: [number, number]) => {
      atlas.textures[name] = fakeTexture(name);
      atlas.frameMeta[name] = { family, layer: 'top', giant: { part: 'q0_r0', axial: [0, 0], hex, offset: [0, 0] } };
    };
    part('peaksc_pair_E_level000_part_q0_r0', 'peaksc_pair', [0, 0]);
    part('peaksc_pair_E_level000_part_q1_r0', 'peaksc_pair', [0, 1]);
    part('peakspring_seep_SE_level000_part_q0_r0', 'peakspring_seep', [0, 0]);
    atlas.textures.peakspring_seep_base_SE_base = fakeTexture('peakspring_seep_base_SE_base');
    atlas.frameMeta.peakspring_seep_base_SE_base = { family: 'peakspring_seep_base', layer: 'base' };
    return atlas;
  }

  const seep: PeakPlacement = {
    piece: 'peakspring_seep',
    anchor: { q: 2, r: 2 },
    orientation: 'SE',
    cells: [{ q: 2, r: 2 }],
    exits: [],
    outflow: { cell: { q: 2, r: 2 }, direction: 'E' },
    bases: [{ cell: { q: 2, r: 2 }, family: 'peakspring_seep_base', orientation: 'SE' }],
  };
  const pair: PeakPlacement = { piece: 'peaksc_pair', anchor: { q: 0, r: 0 }, orientation: 'E', cells: [{ q: 0, r: 0 }, { q: 0, r: 1 }], exits: [] };

  it('resolves each covered hex to its own part, and the outflow hex to its look base', () => {
    const textures = buildTileTextures([peakAtlas()]);
    const coverage = peakCoverage([pair, seep]);
    expect(peakTopTextureFor(textures, coverage.get('0,1')!)).toBe(textures.peakParts!.peaksc_pair!.E.get('0,1'));
    expect((peakTopTextureFor(textures, coverage.get('0,1')!) as unknown as { label: string }).label).toBe('peaksc_pair_E_level000_part_q1_r0');
    expect((peakBaseTextureFor(textures, coverage.get('2,2')!) as unknown as { label: string }).label).toBe('peakspring_seep_base_SE_base');
    expect(peakBaseTextureFor(textures, coverage.get('0,0')!)).toBeUndefined();
  });

  it('has no peak art at all without the peak pack, so every covered hex draws single-tile', () => {
    const textures = buildTileTextures([terrainOnly()]);
    const coverage = peakCoverage([pair, seep]);
    expect(peakTopTextureFor(textures, coverage.get('0,0')!)).toBeUndefined();
    expect(peakBaseTextureFor(textures, coverage.get('2,2')!)).toBeUndefined();
  });

  it('keeps the peak art when a later load is merged in', () => {
    const merged = mergeTileTextures(buildTileTextures([terrainOnly()]), buildTileTextures([peakAtlas()]));
    expect(peakTopTextureFor(merged, peakCoverage([pair]).get('0,0')!)).toBeDefined();
  });

  function terrainOnly(): LoadedAtlas {
    return { textures: { grasstile_E_base: fakeTexture('g') }, frameMeta: { grasstile_E_base: { family: 'grasstile', layer: 'base' } }, clips: {} };
  }
});

describe('removeFamiliesFromTextures', () => {
  const sprite = (label: string) => label as unknown as Texture;
  const orientations = (value: unknown[]) => Object.fromEntries(TILE_ORIENTATIONS.map((o) => [o, value])) as never;
  function textures(): TileTextures {
    const base = buildTileTextures([{ textures: {}, frameMeta: {}, clips: {} }]);
    return {
      ...base,
      base: { farm: orientations([]), grass: orientations([]) } as never,
      baseIndexed: { farm: orientations([sprite('b')]) } as never,
      top: { farm: orientations([sprite('f1')]), storagebuilding: orientations([sprite('h1')]), forest: orientations([sprite('t')]) } as never,
      animTop: { farm: orientations([{ id: 'clip' }]), storagebuilding: orientations([{ id: 'hut clip' }]) } as never,
      giants: { giantmountain: { E: {} }, 'naglfar#1': { E: {} }, naglfar: { E: {} } } as never,
      giantAnims: { naglfar: { E: {} }, 'naglfar#1': { E: {} }, giantshrine: { E: {} } } as never,
    };
  }

  it('drops the static art, the clips and the giants of the given families, and nothing else', () => {
    const before = textures();
    const after = removeFamiliesFromTextures(before, new Set(['farm', 'naglfar']));
    expect(Object.keys(after.top)).toEqual(['storagebuilding', 'forest']);
    expect(after.base.farm).toBeUndefined();
    expect(after.base.grass).toBeDefined();
    expect(after.baseIndexed.farm).toBeUndefined();
    expect(Object.keys(after.animTop)).toEqual(['storagebuilding']);
    // Every art level of a giant goes with its family.
    expect(Object.keys(after.giants)).toEqual(['giantmountain']);
    expect(Object.keys(after.giantAnims)).toEqual(['giantshrine']);
    // The input is left as it was: sprites already handed it are not changed under them.
    expect(Object.keys(before.top)).toContain('farm');
  });

  it('keeps terrain keys, which the terrain atlas owns and nothing releases', () => {
    const after = removeFamiliesFromTextures(textures(), new Set(['foresttile', 'forest_taiga', 'grasstile']));
    expect(after.top.forest).toBeDefined();
    expect(after.base.grass).toBeDefined();
  });

  it('is the same object when there is nothing to remove, and shares the untouched fields', () => {
    const before = textures();
    expect(removeFamiliesFromTextures(before, new Set())).toBe(before);
    const after = removeFamiliesFromTextures(before, new Set(['farm']));
    expect(after.riverBase).toBe(before.riverBase);
  });
});

describe('staticFamilyFor', () => {
  const at = (overrides: Partial<Tile>): Tile => ({ q: 0, r: 0, terrain: 'grass', ...overrides });

  it('names the family a tile draws from the tile alone, the same one its top art is looked up under', () => {
    expect(staticFamilyFor(at({ buildingType: 'farm', buildingLevel: 2 }))).toBe(KEY_FAMILY.farm);
    expect(staticFamilyFor(at({ buildingType: 'tower', terrain: 'sand' }))).toBe(KEY_FAMILY.towersand);
    expect(staticFamilyFor(at({ buildingType: 'sawmill' }))).toBe(KEY_FAMILY.sawmillriver);
    expect(staticFamilyFor(at({ buildingType: 'lumberjack', terrain: 'forest', forestKind: 'taiga' }))).toBe('lumberjack_taiga');
  });

  it('names the biome lumberjack of a forest, and the mixed one on a wasted forest or outside any forest', () => {
    expect(staticFamilyFor(at({ buildingType: 'lumberjack', terrain: 'forest', forestKind: 'birch', wasted: true }))).toBe('lumberjack_mixed');
    expect(staticFamilyFor(at({ buildingType: 'lumberjack' }))).toBe('lumberjack_mixed');
  });

  it('follows a river building\'s own art key', () => {
    const art = { key: 'sawmillbend' as const, orientation: 'E' as const };
    expect(staticFamilyFor(at({ buildingType: 'sawmill' }), art)).toBe(KEY_FAMILY.sawmillbend);
  });
});
