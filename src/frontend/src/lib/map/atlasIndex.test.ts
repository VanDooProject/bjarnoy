import { describe, expect, it } from 'vitest';
import { aliasesIn, animPagesIn, bundledFamiliesIn, familyPagesIn, mergeAssetPackIndex, type AtlasIndex } from './atlasIndex';

const index: AtlasIndex = {
  version: 1,
  categories: {
    'buildings-level1': {
      families: { farm: { pages: [0], levels: { '0': [0], '1': [0] } }, mill: { pages: [1, 2] } },
    },
    'buildings-static': {
      families: { farm: { pages: [4, 3], levels: { '2': [3], '3': [3, 4] } }, tower: { pages: [5] } },
    },
    'buildings-anim': {
      families: { farm: { pages: [7, 9] }, tree: { pages: [8] } },
      clips: {
        farm_SE_level003: { family: 'farm', orientation: 'SE', level: 3, pages: [9] },
        farm_E_level003: { family: 'farm', orientation: 'E', level: 3, pages: [7] },
        farm_E_level005: { family: 'farm', orientation: 'E', level: 5, pages: [10] },
        tree_all: { family: 'tree', orientation: '*', level: null, pages: [8] },
        tree_null: { family: 'tree', orientation: null, level: null, pages: [11] },
      },
    },
  },
  aliases: {
    'buildings-static': {
      farm_ground: { category: 'terrain', frame: 'grasstile_SE_base', family: 'farm', layer: 'base' },
      tower_ground: { category: 'terrain', frame: 'grasstile_SE_base', family: 'tower', layer: 'base' },
    },
  },
};

describe('mergeAssetPackIndex', () => {
  const alias = (frame: string) => ({ category: 'terrain', frame, family: 'farm', layer: 'base' as const });
  const base: AtlasIndex = {
    version: 1,
    categories: { 'buildings-level1': { families: { farm: { pages: [0] }, tower: { pages: [1] } } }, 'buildings-anim': { families: { farm: { pages: [4] } } } },
    aliases: { 'buildings-level1': { farm_E_base: alias('a'), farm_W_base: alias('b') }, 'buildings-anim': { farm_E_rest: alias('c') } },
  };

  it('replaces a category the pack has whole, with its aliases, and keeps the others', () => {
    const merged = mergeAssetPackIndex(base, {
      version: 1,
      categories: { 'buildings-level1': { families: { farm: { pages: [7] } } } },
      aliases: { 'buildings-level1': { farm_E_base: alias('snowy') } },
    });
    expect(merged.categories['buildings-level1'].families).toEqual({ farm: { pages: [7] } });
    expect(merged.categories['buildings-anim']).toBe(base.categories['buildings-anim']);
    expect(merged.aliases).toEqual({ 'buildings-level1': { farm_E_base: alias('snowy') }, 'buildings-anim': { farm_E_rest: alias('c') } });
  });
});

describe('familyPagesIn', () => {
  it('lists the pages of the requested families in one category, ascending and without duplicates', () => {
    expect(familyPagesIn(index, 'buildings-static', ['farm'])).toEqual([3, 4]);
    expect(familyPagesIn(index, 'buildings-level1', ['farm', 'mill'])).toEqual([0, 1, 2]);
    expect(familyPagesIn(index, 'buildings-static', ['farm', 'farm', 'tower'])).toEqual([3, 4, 5]);
  });

  it('adds nothing for a family the category does not have', () => {
    expect(familyPagesIn(index, 'buildings-level1', ['tower'])).toEqual([]);
    expect(familyPagesIn(index, 'buildings-static', ['nothing'])).toEqual([]);
  });

  it('knows which of the families are bundled at all', () => {
    expect(bundledFamiliesIn(index, ['farm', 'forest_taiga', 'tower', 'farm'])).toEqual(['farm', 'tower']);
  });
});

describe('animPagesIn', () => {
  it('takes the clips of the unit\'s orientation and level', () => {
    expect(animPagesIn(index, [{ family: 'farm', orientation: 'SE', level: 3 }])).toEqual([9]);
    expect(animPagesIn(index, [{ family: 'farm', orientation: 'E', level: 5 }])).toEqual([10]);
  });

  it('adds a unit without a level to every level of its orientation', () => {
    expect(animPagesIn(index, [{ family: 'farm', orientation: 'E' }])).toEqual([7, 10]);
  });

  it('matches a billboard clip (orientation "*" or null) for every rotation, and a clip without a level for every level', () => {
    expect(animPagesIn(index, [{ family: 'tree', orientation: 'NW', level: 2 }])).toEqual([8, 11]);
  });

  it('merges several units and ignores clips of other families and levels', () => {
    expect(
      animPagesIn(index, [
        { family: 'farm', orientation: 'SE', level: 3 },
        { family: 'farm', orientation: 'E', level: 3 },
      ]),
    ).toEqual([7, 9]);
    expect(animPagesIn(index, [{ family: 'farm', orientation: 'NW', level: 3 }])).toEqual([]);
    expect(animPagesIn(index, [{ family: 'unknown', orientation: 'SE', level: 3 }])).toEqual([]);
  });
});

describe('aliasesIn', () => {
  it('returns the aliases of the requested families only, with the category they sit in', () => {
    expect(aliasesIn(index, ['farm'])).toEqual([{ source: 'buildings-static', name: 'farm_ground', alias: index.aliases!['buildings-static'].farm_ground }]);
    expect(aliasesIn(index, ['nothing'])).toEqual([]);
  });
});
