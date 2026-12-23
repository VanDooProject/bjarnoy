import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActiveAssetPack, type AssetPack } from './assetPack';

const log: string[] = [];
let manifestsIn: Record<string, Promise<void>> = {};
let forget: () => void;

vi.mock('./atlas', () => ({
  unloadInactiveAtlasPages: async () => void log.push('free the old pack'),
  warmUpAtlas: async () => void log.push('warm up'),
}));
vi.mock('./atlasManifests', () => ({
  loadAssetPackManifests: async (pack: AssetPack) => {
    log.push(`manifests ${pack}`);
    await manifestsIn[pack];
  },
  activateAssetPack: (pack: AssetPack) => {
    log.push(`activate ${pack}`);
    setActiveAssetPack(pack);
  },
}));
vi.mock('./textures', () => ({ forgetTileArt: () => forget() }));

const { onAssetPackSwitch, switchAssetPack } = await import('./assetPackSwitch');

describe('switchAssetPack', () => {
  beforeEach(() => {
    log.length = 0;
    manifestsIn = {};
    forget = () => void log.push('forget');
    setActiveAssetPack('default');
  });

  it('frees the old pack only once every map has swapped to the new one', async () => {
    let finishSecond!: () => void;
    const off = [
      onAssetPackSwitch(async () => void log.push('map 1')),
      onAssetPackSwitch(() => new Promise((resolve) => (finishSecond = () => (log.push('map 2'), resolve())))),
    ];
    const done = switchAssetPack('snow');
    await vi.waitFor(() => expect(log).toContain('map 1'));
    expect(log).toEqual(['manifests snow', 'activate snow', 'forget', 'map 1']);
    finishSecond();
    await done;
    expect(log.slice(4)).toEqual(['map 2', 'free the old pack', 'warm up']);
    off.forEach((unregister) => unregister());
  });

  it('leaves the old pack loaded when a map could not load the new one: that map still draws it', async () => {
    const off = onAssetPackSwitch(() => Promise.reject(new Error('offline')));
    await expect(switchAssetPack('snow')).rejects.toThrow('offline');
    expect(log).not.toContain('free the old pack');
    off();
  });

  it('does not reach a map that is gone', async () => {
    onAssetPackSwitch(async () => void log.push('gone'))();
    await switchAssetPack('snow');
    expect(log).not.toContain('gone');
  });

  it('switched back before the new pack was in, stays on the old one', async () => {
    let manifestsLoaded!: () => void;
    manifestsIn.snow = new Promise((resolve) => (manifestsLoaded = resolve));
    const first = switchAssetPack('snow');
    await switchAssetPack('default');
    manifestsLoaded();
    await first;
    expect(log.filter((entry) => entry.startsWith('activate'))).toEqual([]);
  });
});
