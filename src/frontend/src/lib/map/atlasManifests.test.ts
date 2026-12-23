import { describe, expect, it } from 'vitest';
import { PAGE_NAME_RE, assetPackPages, atlasPageCount, discoveredCategories, discoveredPages } from './atlasManifests';

describe('atlasPageCount', () => {
  it('counts the pages of exactly that category, not categories that merely end with its name', () => {
    expect(atlasPageCount('terrain')).toBe(discoveredPages('terrain').length);
    expect(atlasPageCount('terrain')).toBeGreaterThan(0);
    // `wasted-terrain` / `frozen-terrain` are separate categories.
    const suffixed = discoveredCategories().filter((c) => c !== 'terrain' && c.endsWith('terrain'));
    const all = discoveredCategories().reduce((n, c) => n + atlasPageCount(c), 0);
    expect(suffixed.length).toBeGreaterThan(0);
    expect(atlasPageCount('terrain')).toBeLessThan(atlasPageCount('terrain') + suffixed.reduce((n, c) => n + atlasPageCount(c), 0));
    expect(all).toBeGreaterThan(atlasPageCount('terrain'));
  });
  it('is 0 for an unknown category', () => {
    expect(atlasPageCount('no-such-category')).toBe(0);
  });
});

describe('assetPackPages', () => {
  const dir = '../../../vendor/bg_assets_hextile';
  const urls = Object.fromEntries(
    ['atlas/terrain-0', 'atlas/terrain-1', 'atlas/wasted-terrain-0', 'atlas-snow/terrain-0', 'atlas-snow/terrain-2', 'atlas-snow/terrain-10'].map((name) => [
      `${dir}/${name}.json`,
      `/assets/${name}.json`,
    ]),
  );
  const of = (pack: 'default' | 'snow') => assetPackPages(urls, pack).map((p) => `${p.category} ${p.page} ${p.jsonUrl}`);

  it('gives the default pack its own folder only', () => {
    expect(of('default')).toEqual([
      'terrain 0 /assets/atlas/terrain-0.json',
      'terrain 1 /assets/atlas/terrain-1.json',
      'wasted-terrain 0 /assets/atlas/wasted-terrain-0.json',
    ]);
  });

  it('takes a category whole from the pack that has it, and the others from the default pack', () => {
    expect(of('snow')).toEqual([
      'terrain 0 /assets/atlas-snow/terrain-0.json',
      'terrain 2 /assets/atlas-snow/terrain-2.json',
      'terrain 10 /assets/atlas-snow/terrain-10.json',
      'wasted-terrain 0 /assets/atlas/wasted-terrain-0.json',
    ]);
  });
});

describe('atlas-index.json', () => {
  it('is not a page manifest', () => {
    expect(PAGE_NAME_RE.test('/atlas/atlas-index.json')).toBe(false);
    expect(discoveredCategories()).not.toContain('atlas');
    expect(discoveredCategories().every((c) => discoveredPages(c).every((p) => !p.path.endsWith('atlas-index.json')))).toBe(true);
  });
});
