import { describe, expect, it, vi } from 'vitest';
import type { AtlasAliasEntry, LoadedAtlas } from './atlas';
import type { AtlasIndex } from './atlasIndex';
import { createStaticFamilyLoader } from './staticFamilyLoader';

// Bundled layout: no page holds two families. farm: level 1 on page 0, the rest on pages 3 and 4. mill: level 1 on page 1, the rest on page 5.
const index: AtlasIndex = {
  version: 1,
  categories: {
    'buildings-level1': { families: { farm: { pages: [0] }, mill: { pages: [1] } } },
    'buildings-static': { families: { farm: { pages: [3, 4] }, mill: { pages: [5] } } },
  },
  aliases: {
    'buildings-static': {
      farm_ground: { category: 'terrain', frame: 'grass', family: 'farm', layer: 'base' },
      // This one is also on a page's own manifest: no need to resolve it again.
      farm_on_page: { category: 'terrain', frame: 'grass', family: 'farm', layer: 'base' },
    },
  },
};

const pageAtlas = (category: string, page: number): LoadedAtlas => {
  const textures: LoadedAtlas['textures'] = { [`${category}-${page}`]: { id: `${category}-${page}` } as never };
  if (category === 'buildings-static' && page === 3) textures.farm_on_page = {} as never;
  return { textures, frameMeta: {}, clips: {} };
};

function setup() {
  const loads: string[] = [];
  const unloads: string[] = [];
  const gates = new Map<string, () => void>();
  let hold = false;
  const deps = {
    index: async () => index,
    loadPages: vi.fn(async (category: string, pages: readonly number[]) => {
      const key = `${category}:${pages[0]}`;
      loads.push(key);
      if (hold) await new Promise<void>((resolve) => gates.set(key, resolve));
      return pageAtlas(category, pages[0]);
    }),
    unloadPages: vi.fn(async (category: string, pages: readonly number[]) => {
      for (const page of pages) unloads.push(`${category}:${page}`);
    }),
    resolveAliases: vi.fn(async (aliases: Record<string, AtlasAliasEntry>, textures: Record<string, unknown>) => {
      for (const name of Object.keys(aliases)) textures[name] = { alias: name };
    }),
    build: (level1: LoadedAtlas, statics: LoadedAtlas) => ({ level1: Object.keys(level1.textures).sort(), statics: Object.keys(statics.textures).sort() }),
  };
  const loader = createStaticFamilyLoader(deps as never) as ReturnType<typeof createStaticFamilyLoader<{ level1: string[]; statics: string[] }>>;
  return { loader, deps, loads, unloads, gates, holdPages: () => (hold = true) };
}

describe('static family loader', () => {
  it('loads the level-1 pages before the static pages, a page at a time, and hands out a growing result after each', async () => {
    const { loader, loads } = setup();
    const results: { level1: string[]; statics: string[] }[] = [];
    const progress: [number, number][] = [];
    await loader.request(['farm', 'mill'], (r) => results.push(r), (loaded, total) => progress.push([loaded, total]));

    expect(loads).toEqual(['buildings-level1:0', 'buildings-level1:1', 'buildings-static:3', 'buildings-static:4', 'buildings-static:5']);
    expect(progress).toEqual([1, 2, 3, 4, 5].map((loaded) => [loaded, 5]));
    // After the first page only level 1 of the first family is there; the static union stays empty until its pages arrive.
    expect(results[0]).toEqual({ level1: ['buildings-level1-0'], statics: [] });
    expect(results.at(-2)!.level1).toEqual(['buildings-level1-0', 'buildings-level1-1']);
    for (let i = 1; i < results.length; i++) {
      expect(results[i].level1.length + results[i].statics.length).toBeGreaterThanOrEqual(results[i - 1].level1.length + results[i - 1].statics.length);
    }
  });

  it('loads a page once however often its family is asked for, also while it is still loading', async () => {
    const { loader, loads, gates, holdPages } = setup();
    holdPages();
    const first = loader.request(['farm'], () => {});
    const second = loader.request(['farm'], () => {});
    await vi.waitFor(() => expect(gates.size).toBe(1));
    for (const open of gates.values()) open();
    gates.clear();
    await vi.waitFor(() => expect(gates.size).toBe(1));
    for (let i = 0; i < 3; i++) {
      for (const open of [...gates.values()]) open();
      gates.clear();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all([first, second]);
    expect(loads).toEqual(['buildings-level1:0', 'buildings-static:3', 'buildings-static:4']);

    // A later request for loaded families loads nothing and hands out what there is, once.
    const results: unknown[] = [];
    await loader.request(['farm'], (r) => results.push(r));
    expect(loads).toHaveLength(3);
    expect(results).toHaveLength(1);
  });

  it('resolves the index aliases that no loaded page carries, and only those', async () => {
    const { loader, deps } = setup();
    const results: { statics: string[] }[] = [];
    await loader.request(['farm'], (r) => results.push(r));
    expect(deps.resolveAliases).toHaveBeenCalledTimes(1);
    expect(Object.keys(deps.resolveAliases.mock.calls[0][0])).toEqual(['farm_ground']);
    expect(results.at(-1)!.statics).toContain('farm_ground');
  });

  it('ignores a family the index does not know', async () => {
    const { loader, loads } = setup();
    const onResult = vi.fn();
    await loader.request(['forest_taiga'], onResult);
    expect(loads).toEqual([]);
    await loader.request([], onResult);
    expect(loads).toEqual([]);
  });

  it('release frees exactly the pages of the families not kept, and asks for them again later', async () => {
    const { loader, loads, unloads } = setup();
    await loader.request(['farm', 'mill'], () => {});
    loads.length = 0;

    const released = loader.release(new Set(['mill']));
    expect(released).toEqual(['farm']);
    expect(unloads.sort()).toEqual(['buildings-level1:0', 'buildings-static:3', 'buildings-static:4']);
    // The result no longer holds the family's frames; the kept family's are untouched.
    const { result } = loader.current();
    expect(result.level1).toEqual(['buildings-level1-1']);
    expect(result.statics).toEqual(['buildings-static-5']);

    // Released families are forgotten: asking again loads their pages again, the kept family's none.
    await loader.request(['farm', 'mill'], () => {});
    expect(loads).toEqual(['buildings-level1:0', 'buildings-static:3', 'buildings-static:4']);
  });

  it('release changes the result version, so what was classified from it is rebuilt', async () => {
    const { loader } = setup();
    await loader.request(['farm', 'mill'], () => {});
    const before = loader.current().version;
    loader.release(new Set(['farm', 'mill']));
    expect(loader.current().version).toBe(before);
    loader.release(new Set(['farm']));
    expect(loader.current().version).not.toBe(before);
  });

  it('a request that fails rejects, and the next one loads what was missing', async () => {
    const { loader, deps } = setup();
    deps.loadPages.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    await expect(loader.request(['farm'], () => {})).rejects.toThrow('offline');
    await loader.request(['farm'], () => {});
    expect(deps.loadPages.mock.calls.filter(([category, pages]) => category === 'buildings-level1' && pages[0] === 0)).toHaveLength(2);
    expect(loader.current().result.level1).toEqual(['buildings-level1-0']);
  });

  it('reset frees every page and stops a request in flight from handing out anything', async () => {
    const { loader, loads, unloads, gates, holdPages } = setup();
    await loader.request(['mill'], () => {});
    holdPages();
    const onResult = vi.fn();
    const inFlight = loader.request(['farm'], onResult);
    await vi.waitFor(() => expect(gates.size).toBe(1));
    loader.reset();
    expect(unloads).toEqual(['buildings-level1:1', 'buildings-static:5']);
    for (const open of gates.values()) open();
    await inFlight;
    expect(onResult).not.toHaveBeenCalled();
    // The page that finished after the reset is freed too, not left on the GPU.
    await vi.waitFor(() => expect(unloads).toContain('buildings-level1:0'));
    expect(loads).toContain('buildings-level1:0');
  });
});
