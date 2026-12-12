// @vitest-environment jsdom
//
// The Premium page's map scenes. The renderer is a WebGL canvas jsdom cannot draw, so the composable is stubbed with a fake renderer
// that records the quick build ghosts it is handed. HUD motion is off, so each scene stands on its still step: what is checked is
// that the step reaches the map (ghosts), the keys and the overlays the game's own components draw.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { shallowRef } from 'vue';
import { createI18n } from 'vue-i18n';
import { createPinia, setActivePinia } from 'pinia';
import enDocs from '../../../i18n/locales/en/docs.json';
import enHud from '../../../i18n/locales/en/hud.json';
import enCatalogue from '../../../i18n/locales/en/catalogue.json';
import { motionPreferences } from '../../../lib/perf/motionPreferences';
import type { BuildGhost } from '../../../lib/map/HexMapRenderer';
import { wallScenePath } from '../../../lib/docs/premiumScenes';

const setBuildGhosts = vi.fn<(ghosts: readonly BuildGhost[]) => void>();
vi.mock('../../../composables/useHexMapRenderer', () => ({
  useHexMapRenderer: () => ({
    renderer: shallowRef({
      setBuildGhosts,
      hexCenterScreen: (c: { q: number; r: number }) => ({ x: c.q * 40, y: c.r * 30 }),
      dialScreenPoint: (c: { q: number; r: number }) => ({ x: c.q * 40, y: c.r * 30 - 10 }),
      dialMapScale: 1,
      zoomStep: () => {},
    }),
  }),
}));

import PremiumUpgradeScene from './PremiumUpgradeScene.vue';
import PremiumBuildScene from './PremiumBuildScene.vue';
import PremiumWallScene from './PremiumWallScene.vue';

function mountScene<T>(component: T, props: Record<string, unknown> = {}) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { docs: enDocs, hud: enHud, catalogue: enCatalogue } } });
  return mount(component as Parameters<typeof mount>[0], { props, global: { plugins: [i18n] }, attachTo: document.body } as never);
}

const lastGhosts = () => setBuildGhosts.mock.calls.at(-1)?.[0] ?? [];

describe('Premium scenes', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    motionPreferences.hud = 'off';
    setBuildGhosts.mockClear();
  });
  afterEach(() => {
    motionPreferences.hud = 'auto';
    document.body.innerHTML = '';
  });

  it('quick upgrade: Shift held, the arrow on what can be paid and the clock on what cannot', () => {
    const wrapper = mountScene(PremiumUpgradeScene);
    expect(wrapper.get('[data-testid="premium-scene-key-shift"]').attributes('data-held')).toBe('true');
    expect(wrapper.get('[data-testid="premium-scene-key-shift"]').text()).toBe('Shift');
    const glyphs = wrapper.findAll('[data-testid="premium-scene-dial"]').map((d) => d.attributes('data-glyph'));
    expect(glyphs).toEqual(['up', 'up', 'wait', 'up']);
    expect(lastGhosts()).toEqual([]);
    wrapper.unmount();
  });

  it('build again: Ctrl held and the Farm green on free ground', () => {
    const wrapper = mountScene(PremiumBuildScene, { mode: 'again' });
    expect(wrapper.get('[data-testid="premium-scene-key-ctrl"]').attributes('data-held')).toBe('true');
    expect(lastGhosts()).toEqual([{ coord: { q: 1, r: 0 }, type: 'farm', fits: true }]);
    expect(wrapper.find('[data-testid="quick-mode-chip"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('build mode: the chip names the Farm, no key, every tapped field gets a new build dial', () => {
    const wrapper = mountScene(PremiumBuildScene, { mode: 'mode' });
    expect(wrapper.find('[data-testid^="premium-scene-key-"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="quick-mode-chip"]').text()).toContain('Farm');
    expect(wrapper.findAll('[data-testid="premium-scene-dial"]')).toHaveLength(3);
    wrapper.unmount();
  });

  it('walls: the line of Palisade ghosts and the confirm card for its green fields', () => {
    const wrapper = mountScene(PremiumWallScene);
    const ghosts = lastGhosts();
    expect(ghosts.map((g) => g.coord)).toEqual(wallScenePath());
    expect(ghosts.every((g) => g.type === 'palisade')).toBe(true);
    const green = ghosts.filter((g) => g.fits).length;
    expect(wrapper.get('[data-testid="wall-paint-title"]').text()).toBe(`Build ${green} wall hexes`);
    wrapper.unmount();
  });
});
