// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import MapLoadingIndicator from './MapLoadingIndicator.vue';
import type { MapLoadState } from '../../lib/map/HexMapRenderer';
import { mapLoadStateFraction, mapLoadTotals } from '../../lib/map/mapLoadProgress';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';

function mountIndicator(state: MapLoadState) {
  return mount(MapLoadingIndicator, {
    props: { state },
    global: { plugins: [createTestI18n({ hud: enHud })] },
  });
}

describe('MapLoadingIndicator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("renders nothing in the 'terrain' phase: the view's loading screen shows it", () => {
    const wrapper = mountIndicator({ phase: 'terrain', progress: 0.4, pages: { loaded: 1, total: 2 } });
    expect(wrapper.find('.map-loading').exists()).toBe(false);
    expect(wrapper.text()).toBe('');
    wrapper.unmount();
  });

  it("shows the thin top-edge bar with the buildings label in the 'buildings' phase", () => {
    const wrapper = mountIndicator({ phase: 'buildings' });
    expect(wrapper.find('.top-bar').exists()).toBe(true);
    expect(wrapper.text()).toContain(enHud.mapLoading.buildings);
    expect(wrapper.get('[role="status"]').attributes('aria-live')).toBe('polite');
    wrapper.unmount();
  });

  it("fills the top bar to the shared map load fraction in the 'buildings' phase", async () => {
    const totals = mapLoadTotals();
    const state: MapLoadState = { phase: 'buildings', pages: { loaded: totals.buildings, total: totals.buildings } };
    const wrapper = mountIndicator({ phase: 'buildings', pages: { loaded: 0, total: totals.buildings } });
    const width = (state: MapLoadState) => `width: ${Math.floor(mapLoadStateFraction(state) * 100)}%`;
    expect(wrapper.get('.top-bar-fill').attributes('style')).toContain(width({ phase: 'buildings', pages: { loaded: 0, total: totals.buildings } }));
    // Terrain is counted as fully loaded already: the bar does not start at 0.
    expect(mapLoadStateFraction({ phase: 'buildings', pages: { loaded: 0, total: totals.buildings } })).toBeGreaterThan(0);

    await wrapper.setProps({ state });
    expect(wrapper.get('.top-bar-fill').attributes('style')).toContain(width(state));
    wrapper.unmount();
  });

  it("renders nothing at all in the 'ready' phase from the start (world mode never shows a loader)", () => {
    const wrapper = mountIndicator({ phase: 'ready' });
    expect(wrapper.find('.map-loading').exists()).toBe(false);
    wrapper.unmount();
  });

  it('fills up, fades out and then unmounts once the phase reaches ready', async () => {
    vi.useFakeTimers();
    const wrapper = mountIndicator({ phase: 'buildings' });
    expect(wrapper.find('.map-loading').exists()).toBe(true);

    await wrapper.setProps({ state: { phase: 'ready' } });
    // Still mounted, but fading, with the bar full.
    expect(wrapper.get('.map-loading').classes()).toContain('map-loading--hiding');
    expect(wrapper.get('.top-bar-fill').attributes('style')).toContain('width: 100%');

    vi.advanceTimersByTime(250);
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.map-loading').exists()).toBe(false);
    wrapper.unmount();
  });
});
