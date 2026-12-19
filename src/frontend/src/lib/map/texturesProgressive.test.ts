import { describe, expect, it, vi } from 'vitest';

// Same Pixi stand-in as atlasLoading.test.ts: opaque textures per frame name.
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

import { Assets } from 'pixi.js';
import { animUnitPages, pagesOfAnimUnit } from './atlas';
import { KEY_FAMILY, loadBuildingAtlases, mergeTileTextures, releaseAnimPagesNotFor, requestAnimUnits, unloadAnimAtlases, type TileTextures } from './textures';

async function allPageCount(): Promise<number> {
  return new Set([...(await animUnitPages('buildings-anim')).values()].flat()).size;
}

/** Every unit the vendored `buildings-anim` pages carry clips for. */
async function allUnits(): Promise<string[]> {
  return [...(await animUnitPages('buildings-anim')).keys()];
}

function count(t: TileTextures): { top: number; anim: number } {
  let top = 0;
  for (const byOrientation of Object.values(t.top)) for (const arr of Object.values(byOrientation ?? {})) top += (arr as unknown[]).filter(Boolean).length;
  let anim = 0;
  for (const byOrientation of Object.values(t.animTop)) for (const arr of Object.values(byOrientation ?? {})) anim += (arr as unknown[]).filter(Boolean).length;
  return { top, anim };
}

describe('progressive building art', () => {
  it('loadBuildingAtlases hands out growing TileTextures before the final one resolves', async () => {
    const partials: TileTextures[] = [];
    const final = await loadBuildingAtlases(undefined, (t) => partials.push(t));
    expect(partials.length).toBeGreaterThan(0);
    const counts = partials.map((p) => count(p).top);
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts.every((c, i) => i === 0 || c >= counts[i - 1])).toBe(true);
    expect(count(final).top).toBeGreaterThanOrEqual(counts.at(-1)!);
    expect(count(final).top).toBeGreaterThan(counts[0]);
    // Merging a partial into an empty-ish base and then the final loses nothing.
    expect(count(mergeTileTextures(partials.at(-1)!, final)).top).toBe(count(final).top);
  });

  it('requestAnimUnits only ever hands out complete clips, growing page by page', async () => {
    unloadAnimAtlases();
    const partials: TileTextures[] = [];
    await requestAnimUnits(await allUnits(), (t) => partials.push(t));
    expect(partials.length).toBeGreaterThan(1);
    const counts = partials.map((p) => count(p).anim);
    expect(counts.every((c, i) => i === 0 || c >= counts[i - 1])).toBe(true);
    expect(counts.at(-1)).toBeGreaterThan(0);
    // Only the clips change page by page: the static art they resolve against is classified once
    // and shared by every result, not rebuilt for each page.
    const last = Object.entries(partials.at(-1)!.base) as [keyof TileTextures['base'], unknown][];
    expect(last.length).toBeGreaterThan(0);
    expect(partials.every((p) => last.every(([key, value]) => p.base[key] === value))).toBe(true);
  });

  it('requestAnimUnits reports the animation pages requested so far through onPage, cumulatively', async () => {
    unloadAnimAtlases();
    const pages: [number, number][] = [];
    const units = await allUnits();
    await requestAnimUnits(units.slice(0, 1), () => {}, (loaded, total) => pages.push([loaded, total]));
    const firstTotal = pages.at(-1)![1];
    expect(pages.map(([loaded]) => loaded)).toEqual(pages.map((_, i) => i + 1));
    expect(pages.at(-1)![0]).toBe(firstTotal);
    await requestAnimUnits(units, () => {}, (loaded, total) => pages.push([loaded, total]));
    expect(pages.at(-1)![1]).toBeGreaterThan(firstTotal);
    expect(pages.at(-1)![0]).toBe(pages.at(-1)![1]);
    expect(pages.map(([loaded]) => loaded)).toEqual(pages.map((_, i) => i + 1));
  });

  it('loads exactly the pages of a unit and hands out only its clips', async () => {
    unloadAnimAtlases();
    vi.mocked(Assets.load).mockClear();
    const unit = 'forest_taiga/SE';
    const pagesByUnit = await animUnitPages('buildings-anim');
    const expected = pagesOfAnimUnit(pagesByUnit, unit);
    expect(expected.length).toBeGreaterThan(0);
    const results: TileTextures[] = [];
    await requestAnimUnits([unit], (t) => results.push(t));
    expect(vi.mocked(Assets.load)).toHaveBeenCalledTimes(expected.length);
    const final = results.at(-1)!;
    // A page also carries clips of other orientations that share it, so the unit's own clip is what must be there.
    const key = (Object.keys(KEY_FAMILY) as (keyof typeof KEY_FAMILY)[]).find((k) => KEY_FAMILY[k] === 'forest_taiga')!;
    expect(final.animTop[key]?.SE?.some(Boolean)).toBe(true);
    // ... and it is a small part of the category, which is the point.
    expect(expected.length).toBeLessThan(await allPageCount());
  });

  it('a second unit adds its pages and keeps the first unit\'s clips; a repeated unit loads nothing and hands out what is loaded', async () => {
    unloadAnimAtlases();
    const units = await allUnits();
    const first = 'forest_taiga/SE';
    const second = units.find((u) => u !== first && !u.endsWith('/*') && u.startsWith('forest_'))!;
    const results: TileTextures[] = [];
    await requestAnimUnits([first], (t) => results.push(t));
    const afterFirst = count(results.at(-1)!).anim;
    await requestAnimUnits([second], (t) => results.push(t));
    expect(count(results.at(-1)!).anim).toBeGreaterThan(afterFirst);
    const firstClips = results.at(-1)!.animTop;
    expect(Object.keys(firstClips).length).toBeGreaterThan(0);

    vi.mocked(Assets.load).mockClear();
    const calls = results.length;
    await requestAnimUnits([first, second], (t) => results.push(t));
    expect(vi.mocked(Assets.load)).not.toHaveBeenCalled();
    expect(results.length).toBe(calls + 1);
    expect(count(results.at(-1)!).anim).toBe(count(results.at(-2)!).anim);
  });

  // The landing page's founding preview and the settlement view are two maps on one loader: the second must get the clips too,
  // whether the first already loaded them or is still loading them.
  it('a second caller asking for a unit another caller already loaded, or is still loading, gets its clips', async () => {
    unloadAnimAtlases();
    const unit = 'forest_taiga/SE';
    const key = (Object.keys(KEY_FAMILY) as (keyof typeof KEY_FAMILY)[]).find((k) => KEY_FAMILY[k] === 'forest_taiga')!;
    const plays = (t: TileTextures | undefined) => !!t?.animTop[key]?.SE?.some(Boolean);

    const a: TileTextures[] = [];
    const b: TileTextures[] = [];
    await Promise.all([requestAnimUnits([unit], (t) => a.push(t)), requestAnimUnits([unit], (t) => b.push(t))]);
    expect(plays(a.at(-1))).toBe(true);
    expect(plays(b.at(-1))).toBe(true);

    const c: TileTextures[] = [];
    await requestAnimUnits([unit], (t) => c.push(t));
    expect(plays(c.at(-1))).toBe(true);
  });

  it('loads again after an unload', async () => {
    unloadAnimAtlases();
    await requestAnimUnits(['forest_taiga/SE'], () => {});
    unloadAnimAtlases();
    vi.mocked(Assets.load).mockClear();
    const results: TileTextures[] = [];
    await requestAnimUnits(['forest_taiga/SE'], (t) => results.push(t));
    expect(vi.mocked(Assets.load)).toHaveBeenCalled();
    expect(count(results.at(-1)!).anim).toBeGreaterThan(0);
  });

  it('releaseAnimPagesNotFor frees exactly the loaded pages no kept unit needs, and they load again when asked for', async () => {
    unloadAnimAtlases();
    const byUnit = await animUnitPages('buildings-anim');
    const units = [...byUnit.keys()].filter((u) => !u.endsWith('/*'));
    // Two units with no page in common.
    const first = units[0];
    const second = units.find((u) => pagesOfAnimUnit(byUnit, u).every((p) => !pagesOfAnimUnit(byUnit, first).includes(p)))!;
    await requestAnimUnits([first, second], () => {});

    vi.mocked(Assets.unload).mockClear();
    await releaseAnimPagesNotFor([first]);
    const freed = vi.mocked(Assets.unload).mock.calls.flatMap(([urls]) => urls as unknown as string[]);
    expect(freed).toHaveLength(pagesOfAnimUnit(byUnit, second).length);

    // The kept unit still hands out its clips without loading; the freed one loads again.
    vi.mocked(Assets.load).mockClear();
    await requestAnimUnits([first], () => {});
    expect(vi.mocked(Assets.load)).not.toHaveBeenCalled();
    await requestAnimUnits([second], () => {});
    expect(vi.mocked(Assets.load)).toHaveBeenCalledTimes(pagesOfAnimUnit(byUnit, second).length);
  });
});
