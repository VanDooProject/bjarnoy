// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('sharpArtPreference', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('defaults to off (1x art) when nothing is stored', async () => {
    const { sharpArtPreference } = await import('./sharpArtPreference');
    expect(sharpArtPreference.setting).toBe('off');
    expect(sharpArtPreference.enabled).toBe(false);
  });

  it('reads a stored on at load', async () => {
    localStorage.setItem('bjarnoy.sharpArt', 'on');
    const { sharpArtPreference } = await import('./sharpArtPreference');
    expect(sharpArtPreference.enabled).toBe(true);
  });

  it('treats an unknown stored value as the default', async () => {
    localStorage.setItem('bjarnoy.sharpArt', 'yes');
    const { sharpArtPreference } = await import('./sharpArtPreference');
    expect(sharpArtPreference.setting).toBe('off');
  });

  it('persists a change', async () => {
    const { sharpArtPreference } = await import('./sharpArtPreference');
    sharpArtPreference.setting = 'on';
    expect(localStorage.getItem('bjarnoy.sharpArt')).toBe('on');
    expect(sharpArtPreference.enabled).toBe(true);
  });

  it('picks the atlas set from the value stored at load', async () => {
    localStorage.setItem('bjarnoy.sharpArt', 'on');
    const { ATLAS_SET_SCALE, pickAtlasSet } = await import('../map/atlasSet');
    expect(ATLAS_SET_SCALE).toBe(2);
    expect(pickAtlasSet('1x', '2x')).toBe('2x');
  });

  it('keeps the atlas set for the page session after a change', async () => {
    const { sharpArtPreference } = await import('./sharpArtPreference');
    const { ATLAS_SET_SCALE, pickAtlasSet } = await import('../map/atlasSet');
    sharpArtPreference.setting = 'on';
    expect(ATLAS_SET_SCALE).toBe(1);
    expect(pickAtlasSet('1x', '2x')).toBe('1x');
  });
});
