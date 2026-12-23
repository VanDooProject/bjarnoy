// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('assetPackPreference', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('draws from the default pack when nothing, or a pack that does not exist, is stored', async () => {
    expect((await import('./assetPack')).activeAssetPack()).toBe('default');
    vi.resetModules();
    localStorage.setItem('bjarnoy.assetPack', 'lava');
    expect((await import('./assetPack')).activeAssetPack()).toBe('default');
  });

  it('starts with the stored pack', async () => {
    localStorage.setItem('bjarnoy.assetPack', 'snow');
    expect((await import('./assetPack')).activeAssetPack()).toBe('snow');
  });

  it('keeps drawing the pack in use until the switch: the setting alone changes nothing', async () => {
    const { activeAssetPack, assetPackPreference } = await import('./assetPack');
    assetPackPreference.setting = 'snow';
    expect(localStorage.getItem('bjarnoy.assetPack')).toBe('snow');
    expect(activeAssetPack()).toBe('default');
  });
});
