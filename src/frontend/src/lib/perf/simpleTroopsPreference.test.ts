// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('simpleTroopsPreference', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('defaults to off (figures) when nothing is stored', async () => {
    const { simpleTroopsPreference } = await import('./simpleTroopsPreference');
    expect(simpleTroopsPreference.setting).toBe('off');
    expect(simpleTroopsPreference.enabled).toBe(false);
  });

  it('reads a stored on at load', async () => {
    localStorage.setItem('bjarnoy.simpleTroops', 'on');
    const { simpleTroopsPreference } = await import('./simpleTroopsPreference');
    expect(simpleTroopsPreference.enabled).toBe(true);
  });

  it('treats an unknown stored value as the default', async () => {
    localStorage.setItem('bjarnoy.simpleTroops', 'yes');
    const { simpleTroopsPreference } = await import('./simpleTroopsPreference');
    expect(simpleTroopsPreference.setting).toBe('off');
  });

  it('persists a change', async () => {
    const { simpleTroopsPreference } = await import('./simpleTroopsPreference');
    simpleTroopsPreference.setting = 'on';
    expect(localStorage.getItem('bjarnoy.simpleTroops')).toBe('on');
    expect(simpleTroopsPreference.enabled).toBe(true);
  });
});
