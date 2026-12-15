// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import MapLoadingIndicator from './MapLoadingIndicator.vue';
import MapStatusOverlay from './MapStatusOverlay.vue';
import { defineComponent } from 'vue';
import { __resetPhoneLayersForTest, usePhoneLayer } from '../../composables/usePhoneLayer';
import { HUD_COMPACT_QUERY } from '../../lib/breakpoints';
import type { MapLoadState } from '../../lib/map/HexMapRenderer';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import { animationPreference } from '../../lib/perf/animationPreference';

/** The device's reduce-motion flag; the HUD motion setting stays on Auto, so it decides (lib/motion.ts). */
function stubReducedMotion(matches: boolean) {
  vi.spyOn(animationPreference, 'reducedMotion', 'get').mockReturnValue(matches);
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
}

/** Whether the centred 'terrain' overlay is rendered. */
function terrainOverlayShown(wrapper: ReturnType<typeof mountIndicator>): boolean {
  return wrapper.find('.overlay').exists();
}

function mountIndicator(state: MapLoadState) {
  return mount(MapLoadingIndicator, {
    props: { state },
    global: { plugins: [createTestI18n({ hud: enHud })] },
  });
}

describe('MapLoadingIndicator', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shows the centred overlay with the terrain label in the 'terrain' phase", () => {
    stubReducedMotion(false);
    const wrapper = mountIndicator({ phase: 'terrain' });
    expect(wrapper.find('.overlay').exists()).toBe(true);
    expect(wrapper.find('.top-bar').exists()).toBe(false);
    expect(wrapper.text()).toContain(enHud.mapLoading.terrain);
    expect(wrapper.find('[role="status"]').attributes('aria-live')).toBe('polite');
    wrapper.unmount();
  });

  it("shows a thin progress bar in the 'terrain' phase once progress is known, and none when it isn't", () => {
    stubReducedMotion(false);
    const withProgress = mountIndicator({ phase: 'terrain', progress: 0.4 });
    const fill = withProgress.get('.progress-fill');
    expect(fill.attributes('style')).toContain('width: 40%');
    withProgress.unmount();

    const withoutProgress = mountIndicator({ phase: 'terrain' });
    expect(withoutProgress.find('.progress-track').exists()).toBe(false);
    withoutProgress.unmount();
  });

  it("shows the thin top-edge bar with the buildings label in the 'buildings' phase, not the centred overlay", () => {
    stubReducedMotion(false);
    const wrapper = mountIndicator({ phase: 'buildings' });
    expect(wrapper.find('.top-bar').exists()).toBe(true);
    expect(wrapper.find('.overlay').exists()).toBe(false);
    expect(wrapper.text()).toContain(enHud.mapLoading.buildings);
    wrapper.unmount();
  });

  it("renders nothing at all in the 'ready' phase from the start (world mode never shows a loader)", () => {
    stubReducedMotion(false);
    const wrapper = mountIndicator({ phase: 'ready' });
    expect(wrapper.find('.map-loading').exists()).toBe(false);
    wrapper.unmount();
  });

  it('fades out and then unmounts once the phase reaches ready', async () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    const wrapper = mountIndicator({ phase: 'buildings' });
    expect(wrapper.find('.map-loading').exists()).toBe(true);

    await wrapper.setProps({ state: { phase: 'ready' } });
    // Still mounted, but fading — and still showing the last real phase's
    // content (the top-edge bar), not a blank 'ready' template.
    const el = wrapper.get('.map-loading');
    expect(el.classes()).toContain('map-loading--hiding');
    expect(wrapper.find('.top-bar').exists()).toBe(true);

    vi.advanceTimersByTime(250);
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.map-loading').exists()).toBe(false);
    wrapper.unmount();
  });

  it('honours prefers-reduced-motion: no animation classes drive motion, just a static hex + text', () => {
    stubReducedMotion(true);
    const wrapper = mountIndicator({ phase: 'terrain' });
    expect(wrapper.get('.map-loading').classes()).toContain('map-loading--reduced');
    // The label is still shown — only the motion is suppressed.
    expect(wrapper.text()).toContain(enHud.mapLoading.terrain);
    wrapper.unmount();
  });

  it("leaves its centred 'terrain' overlay out while a MapStatusOverlay shows a step, so only one loading message is up", async () => {
    stubReducedMotion(false);
    const i18n = createTestI18n({ hud: enHud });
    const indicator = mountIndicator({ phase: 'terrain', progress: 0.3 });
    const status = mount(MapStatusOverlay, {
      props: { step: enHud.mapStatus.revealingMap, error: null },
      global: { plugins: [i18n] },
    });
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(false);
    expect(status.text()).toContain(enHud.mapStatus.revealingMap);

    // Fog mask arrived, terrain art still loading: the terrain overlay comes back.
    await status.setProps({ step: null });
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(true);
    expect(indicator.text()).toContain(enHud.mapLoading.terrain);

    // An error card is not a loading step: it doesn't hide the terrain overlay either.
    await status.setProps({ error: new Error('boom') });
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(true);

    // Unmounting the status overlay while it shows a step releases the terrain overlay too.
    await status.setProps({ step: enHud.mapStatus.revealingMap, error: null });
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(false);
    status.unmount();
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(true);
    indicator.unmount();
  });

  it('keeps its terrain overlay while a phone layer hides the MapStatusOverlay step, so a loading message stays up', async () => {
    __resetPhoneLayersForTest();
    // A phone viewport (compact HUD), no reduced motion.
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({ matches: query === HUD_COMPACT_QUERY, addEventListener: () => {}, removeEventListener: () => {} })),
    );
    const i18n = createTestI18n({ hud: enHud });
    const indicator = mountIndicator({ phase: 'terrain' });
    const status = mount(MapStatusOverlay, {
      props: { step: enHud.mapStatus.revealingMap, error: null },
      global: { plugins: [i18n] },
    });
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(false);

    const layer = mount(defineComponent({ setup: () => usePhoneLayer(true), template: '<div />' }));
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(true);

    layer.unmount();
    await indicator.vm.$nextTick();
    expect(terrainOverlayShown(indicator)).toBe(false);
    status.unmount();
    indicator.unmount();
    __resetPhoneLayersForTest();
  });
});
