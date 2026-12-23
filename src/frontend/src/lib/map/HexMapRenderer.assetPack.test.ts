// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sprite, Texture, type Container } from 'pixi.js';
import type { TileAnimClip, TileTextures } from './textures';

const loadTerrainAtlas = vi.fn();
const loadPackAtlases = vi.fn();
const requestStaticFamilies = vi.fn();
vi.mock('./textures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./textures')>()),
  loadTerrainAtlas: () => loadTerrainAtlas(),
  loadPackAtlases: (pack: string) => loadPackAtlases(pack),
  requestStaticFamilies: (families: Iterable<string>, ...rest: unknown[]) => requestStaticFamilies([...families], ...rest),
}));

const { HexMapRenderer } = await import('./HexMapRenderer');
const { WorldModel } = await import('./WorldModel');
const { buildTileTextures } = await import('./textures');
const { setActiveAssetPack } = await import('./assetPack');

interface Internals {
  textures: TileTextures;
  terrainReady: Promise<void> | null;
  familiesRequested: Set<string>;
  animUnitsRequested: Set<string>;
  topAnimState: Map<string, unknown>;
  wastedPackLoading: Promise<void> | null;
  drawnFamilies: Set<string>;
  waterLayer: { setIce(ice: boolean): void };
  terrainBase: { container: Container };
  options: { mode: string };
  updateSnowDrifts(renderer: unknown): void;
  requestDrawnFamilies(): void;
  rebuildAll(): void;
  reloadArt(): Promise<void>;
}

const art = (name: string): TileTextures => {
  const textures = buildTileTextures([{ textures: {}, frameMeta: {}, clips: {} }]);
  textures.top[name as never] = { E: name } as never;
  return textures;
};
const tops = (textures: TileTextures) => Object.keys(textures.top).filter((key) => key.startsWith('new') || key.startsWith('old'));

function setup(): Internals & { rebuilds: string[][] } {
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel() } as never) as unknown as Internals;
  renderer.textures = art('old');
  renderer.terrainReady = Promise.resolve();
  const rebuilds: string[][] = [];
  renderer.rebuildAll = () => void rebuilds.push(tops(renderer.textures));
  return Object.assign(renderer, { rebuilds });
}

describe('HexMapRenderer.reloadArt (the asset pack changed)', () => {
  beforeEach(() => {
    for (const fn of [loadTerrainAtlas, loadPackAtlases, requestStaticFamilies]) fn.mockReset();
    loadTerrainAtlas.mockImplementation(async () => art('newTerrain'));
    loadPackAtlases.mockImplementation(async (pack: string) => art(`new_${pack}`));
    requestStaticFamilies.mockImplementation(async (_families: string[], onTextures: (t: TileTextures) => void) => onTextures(art('newBuildings')));
  });

  it('keeps the old art until ground, buildings and the wasted lands are in, then swaps all of it in one rebuild', async () => {
    const renderer = setup();
    renderer.familiesRequested = new Set(['farm']);
    renderer.wastedPackLoading = Promise.resolve();
    let buildingsIn!: () => void;
    requestStaticFamilies.mockImplementation(async (_families: string[], onTextures: (t: TileTextures) => void) => {
      await new Promise<void>((resolve) => (buildingsIn = resolve));
      onTextures(art('newBuildings'));
    });

    const done = renderer.reloadArt();
    await vi.waitFor(() => expect(requestStaticFamilies).toHaveBeenCalled());
    expect(tops(renderer.textures)).toEqual(['old']);
    expect(renderer.rebuilds).toEqual([]);

    buildingsIn();
    await done;
    expect(requestStaticFamilies.mock.calls[0][0]).toEqual(['farm']);
    expect(renderer.rebuilds).toEqual([['newTerrain', 'newBuildings', 'new_wasted']]);
    expect([...renderer.familiesRequested]).toEqual(['farm']);
  });

  it('freezes the coast with the snow art, not before it, and thaws it with the default art', async () => {
    const renderer = setup();
    const setIce = vi.spyOn(renderer.waterLayer, 'setIce');
    setActiveAssetPack('snow');
    const done = renderer.reloadArt();
    expect(setIce).not.toHaveBeenCalled();
    await done;
    expect(setIce).toHaveBeenLastCalledWith(true);
    setActiveAssetPack('default');
    await renderer.reloadArt();
    expect(setIce).toHaveBeenLastCalledWith(false);
  });

  it('lays the wind drifts over the ground of the settlement view with the snow art, and only there', async () => {
    const renderer = setup();
    const filters = () => {
      renderer.updateSnowDrifts({ render: () => {} });
      return renderer.terrainBase.container.filters?.length ?? 0;
    };
    expect(filters()).toBe(0);
    setActiveAssetPack('snow');
    const done = renderer.reloadArt();
    expect(filters()).toBe(0);
    await done;
    expect(filters()).toBe(1);
    renderer.options.mode = 'world';
    expect(filters()).toBe(0);
    renderer.options.mode = 'settlement';
    setActiveAssetPack('default');
    await renderer.reloadArt();
    expect(filters()).toBe(0);
  });

  it('takes every clip of the old pack off the map before its pages are freed', async () => {
    const renderer = setup();
    const sprite = new Sprite(new Texture());
    renderer.topAnimState.set('0,0', { clip: {} as TileAnimClip, sprite, frame: 0, playedMs: 0 });
    renderer.animUnitsRequested = new Set(['farm/E/1']);
    await renderer.reloadArt();
    expect(renderer.topAnimState.size).toBe(0);
    expect(sprite.texture).toBe(Texture.EMPTY);
    expect(renderer.animUnitsRequested.size).toBe(0);
  });

  it('drops building art that was asked for before the switch and arrives after it', async () => {
    const renderer = setup();
    let deliverOld!: () => void;
    requestStaticFamilies.mockImplementationOnce(async (_families: string[], onTextures: (t: TileTextures) => void) => {
      await new Promise<void>((resolve) => (deliverOld = resolve));
      onTextures(art('oldBuildings'));
    });
    renderer.drawnFamilies = new Set(['farm']);
    renderer.requestDrawnFamilies();
    await renderer.reloadArt();
    deliverOld();
    await new Promise((r) => setTimeout(r, 0));
    expect(tops(renderer.textures)).toEqual(['newTerrain', 'newBuildings']);
  });

  it('keeps the old art when the new one does not load', async () => {
    const renderer = setup();
    loadTerrainAtlas.mockRejectedValue(new Error('offline'));
    await expect(renderer.reloadArt()).rejects.toThrow('offline');
    expect(tops(renderer.textures)).toEqual(['old']);
  });

  it('only the last of two switches draws', async () => {
    const renderer = setup();
    await Promise.all([renderer.reloadArt(), renderer.reloadArt()]);
    expect(renderer.rebuilds).toHaveLength(1);
  });
});
