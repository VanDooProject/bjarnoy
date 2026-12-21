// Two things this file guards:
// - buildingArtByFamily backs the docs pages' variant pickers (see
//   TechTreeView.vue's sawmill Inland/River/River bend selector), resolving
//   each of a building's several art families directly rather than only the
//   single family buildingArt() maps a wire type to. This guards that path
//   so a broken family name silently falls through to "no art" instead of
//   failing loudly here.
// - buildingLayers/buildingLayersForType back AnimatedBuildingSprite.vue's
//   docs-page animation (waterwheels, walk cycles) — this locks down that
//   the base/top/clip lookup actually finds real vendored art rather than
//   only working by accident against whatever was open in an editor at the
//   time.
import { describe, expect, it } from 'vitest';
import { buildingArt, buildingArtByFamily, buildingArtOnTile, buildingLayers, buildingLayersForType, forestLookLayers, terrainArt, terrainLookLayers, terrainLooksOf, terrainVariantArt } from './buildingArt';

describe('buildingArtByFamily', () => {
  it('resolves art for each of the sawmill families', () => {
    for (const family of ['sawmill', 'sawmillriver', 'sawmillbend', 'sawmillbend60']) {
      expect(buildingArtByFamily(family, 1)).toBeDefined();
    }
  });

  // A Sawmill is never actually on plain ground (BuildingCatalogue.
  // SawmillRiverShapes requires a river) — BUILDING_ART_FAMILIES.sawmill
  // maps the wire type straight to the river family now, not the grass
  // 'sawmill' family buildingArtByFamily('sawmill', ...) still resolves for
  // the docs page's own variant picker (see ART_VARIANTS in
  // TechTreeView.vue, which no longer offers that inland variant either).
  it('matches buildingArt(type) for the family that type maps to', () => {
    expect(buildingArtByFamily('sawmillriver', 1)).toEqual(buildingArt('sawmill', 1));
  });

  // A Sawmill is never actually on plain ground — this asserts the wire
  // type's own lookup (buildingArt, used by BuildingModal/tech-tree preview
  // fallbacks) never resolves to the grass 'sawmill' family's art, even
  // though that family still exists in the pack (still directly reachable
  // via buildingArtByFamily('sawmill', ...) above, kept for now in case a
  // future docs page still wants to show it explicitly).
  it('never resolves the grass sawmill family through the wire type', () => {
    const grassArt = buildingArtByFamily('sawmill', 1);
    expect(buildingArt('sawmill', 1)).not.toEqual(grassArt);
  });

  it('returns undefined for a family with no art in the pack', () => {
    expect(buildingArtByFamily('not-a-real-family', 1)).toBeUndefined();
  });
});

describe('buildingArtOnTile', () => {
  it('pictures a Reindeer Herder with its one art whatever the ground', () => {
    expect(buildingArtOnTile('reindeerherder', 1, { terrain: 'forest' })).toEqual(buildingArt('reindeerherder', 1));
    expect(buildingArtOnTile('reindeerherder', 1, { terrain: 'grass' })).toEqual(buildingArt('reindeerherder', 1));
  });
});

describe('buildingLayers', () => {
  it('finds the base+top static pair for a plain family/level', () => {
    const layers = buildingLayers('sawmill', 1);
    expect(layers.base).toBeDefined();
    expect(layers.top).toBeDefined();
  });

  it('attaches a clip only when buildings-anim has one for that exact level', () => {
    // sawmillriver's waterwheel only spins from level 3 up (see textures.ts).
    expect(buildingLayers('sawmillriver', 3).clip).toBeDefined();
    expect(buildingLayers('sawmillriver', 1).clip).toBeUndefined();
  });

  it('a clip carries resolved frame rects, not just names', () => {
    const clip = buildingLayers('sawmillriver', 3).clip;
    expect(clip?.frameRects.length).toBeGreaterThan(1);
    expect(clip?.frameRects.length).toBe(clip?.frames.length);
  });

  it('returns nothing for a family with no buildings-static art', () => {
    expect(buildingLayers('not-a-real-family', 1)).toEqual({});
  });

  it('walks down to the highest authored level for a family with a shared base, rather than stopping at the requested level with no top and no clip', () => {
    // Regression coverage for a bug where a shared (`${family}_SE_base`)
    // base — truthy at every level — made the walk-down break immediately
    // at the requested level, even past the family's last authored `top`.
    // Meadery's art tops out at level 4 but the docs page's default preview
    // requests its catalogue max (10): before the fix this returned only
    // the shared base, with no top layer and no `buildings-anim` clip.
    const layers = buildingLayers('meadery', 10);
    expect(layers.top).toBeDefined();
    expect(layers.base).toBeDefined();
    expect(layers.clip).toBeDefined();
  });
});

describe('buildingLayersForType', () => {
  it('resolves through BUILDING_ART_FAMILIES like buildingArt does', () => {
    expect(buildingLayersForType('sawmill', 1)?.top).toBeDefined();
  });

  it('is undefined for an unmapped type (no buildings-static split)', () => {
    expect(buildingLayersForType('magictower', 1)).toBeUndefined();
  });

  it('resolves the Siege Workshop at every level, on the grass base', () => {
    for (const level of [1, 2, 3, 4, 5]) expect(buildingLayersForType('siegeworkshop', level)?.top).toBeDefined();
  });

  it('resolves FishingHut through the shared fisherhut family, not the old single-level art', () => {
    expect(buildingLayersForType('fishinghut', 1)?.top).toBeDefined();
  });

  it('draws the Barracks with the ring barracks art at every level', () => {
    for (const level of [1, 2, 3, 4]) {
      const ring = buildingLayers('barracksring', level);
      expect(ring.top).toBeDefined();
      expect(buildingLayersForType('barracks', level)).toEqual(ring);
    }
  });

  it('draws the Harbour with its own harbour art and the Shipyard with the old dockyard art', () => {
    for (const level of [1, 2, 3, 4]) {
      const harbour = buildingLayers('harbour', level);
      const dockyard = buildingLayers('dockyard', level);
      expect(harbour.top).toBeDefined();
      expect(dockyard.top).toBeDefined();
      expect(buildingLayersForType('harbour', level)).toEqual(harbour);
      expect(buildingLayersForType('shipyard', level)).toEqual(dockyard);
    }
  });

  it('is undefined for an unmapped type', () => {
    expect(buildingLayersForType('not-a-real-type', 1)).toBeUndefined();
  });
});

// Backs the tiles docs page's sand look picker: a look resolves to its own
// frame, and a missing one fails loudly instead of quietly showing the plain
// tile in its place.
describe('terrainVariantArt', () => {
  it('resolves a decorated look the pack ships', () => {
    expect(terrainVariantArt('grasstile', 0)).toBeDefined();
  });

  it('throws for a look the pack does not ship', () => {
    expect(() => terrainVariantArt('grasstile', 99)).toThrow();
  });
});

describe('terrainArt', () => {
  it('shows an inland lake with the sea art, not the grass fallback', () => {
    expect(terrainArt('inlandlake')).toEqual(terrainArt('sea'));
    expect(terrainArt('inlandlake')).not.toEqual(terrainArt('grass'));
  });
});

// Back the tiles docs page's grass / coastal water look pickers: they list exactly the looks the pack ships (the
// generator rolls slots 0..N-1 of `variantAt`; a slot with no art is never drawn, so it is never listed).
describe('terrainLooksOf', () => {
  it('lists the plain look plus every shipped variant of grass', () => {
    expect(terrainLooksOf('grasstile')).toEqual([null, 0, 1, 2]);
  });

  it('lists the plain look plus both variants of coastal water', () => {
    expect(terrainLooksOf('coastalwatertile')).toEqual([null, 0, 1]);
  });

  it('lists nothing for a family the pack does not have', () => {
    expect(terrainLooksOf('no-such-tile')).toEqual([]);
  });
});

describe('terrainLookLayers', () => {
  it('resolves every shipped look of grass and coastal water, bottom layer first', () => {
    for (const [family, variants] of [['grasstile', [null, 0, 1, 2]], ['coastalwatertile', [null, 0, 1]]] as const) {
      for (const variant of variants) {
        expect(terrainLookLayers(family, variant)?.length).toBeGreaterThan(0);
      }
    }
  });

  it('is undefined for a look the pack does not ship', () => {
    expect(terrainLookLayers('grasstile', 99)).toBeUndefined();
  });
});

// Backs the tiles docs page's forest picker: every wood has the plain look plus variant000-002, each a base slab under a
// swaying-trees clip.
describe('forestLookLayers', () => {
  it('resolves all four looks of every wood with a base and a clip', () => {
    for (const family of ['forest_taiga', 'forest_birch', 'forest_mixed']) {
      for (const variant of [null, 0, 1, 2]) {
        const layers = forestLookLayers(family, variant);
        expect(layers?.base).toBeDefined();
        expect(layers?.clip?.frameRects.length).toBeGreaterThan(1);
      }
    }
  });

  it('is undefined for a look the pack does not ship', () => {
    expect(forestLookLayers('forest_birch', 99)).toBeUndefined();
  });
});

describe('the Lumberjack picture', () => {
  const lumberjack = (tile: Parameters<typeof buildingArtOnTile>[2]) => buildingArtOnTile('lumberjack', 4, tile);

  it('is the biome lumberjack in a living forest, and the mixed one on a wasted forest or anywhere else', () => {
    expect(lumberjack({ terrain: 'forest', forestKind: 'birch' })).toEqual(buildingArtByFamily('lumberjack_birch', 4));
    expect(lumberjack({ terrain: 'forest', forestKind: 'taiga' })).toEqual(buildingArtByFamily('lumberjack_taiga', 4));
    const mixed = buildingArtByFamily('lumberjack_mixed', 4);
    expect(mixed).toBeDefined();
    expect(lumberjack({ terrain: 'forest', forestKind: 'birch', wasted: true })).toEqual(mixed);
    expect(lumberjack({ terrain: 'grass' })).toEqual(mixed);
    // The type's own picture (no tile at hand) is the mixed one too: the plain family is gone.
    expect(buildingArt('lumberjack', 4)).toEqual(mixed);
  });
});
