// @vitest-environment jsdom
//
// The Premium page: every feature has its section, the free illustrations show the locked states and the Premium ones the
// unlocked states (the real components, fed with demo data), the illustrations are inert, and the page's own demo stores
// leave the app's stores alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, getActivePinia, type Pinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import PremiumView from './PremiumView.vue';
import { useAuthStore } from '../stores/auth';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useLeaderboardStore } from '../stores/leaderboard';
import buildingCatalogue from '../data/building-catalogue.json';
import type { BuildingDefinitionResponse, UserResponse } from '../api/types';
import { createTestI18n } from '../test/i18n';
import enDocs from '../i18n/locales/en/docs.json';
import enHud from '../i18n/locales/en/hud.json';
import enQuests from '../i18n/locales/en/quests.json';
import enLeaderboard from '../i18n/locales/en/leaderboard.json';
import enReports from '../i18n/locales/en/reports.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';

const SECTIONS = ['get', 'queue', 'quick', 'quickBuild', 'army', 'split', 'simulator', 'realms', 'leaderboard', 'camps'];

let appPinia: Pinia;
// Mounting the whole page costs about 2 s (it is every illustration at once), so it is mounted once and every test only reads it.
let page: Awaited<ReturnType<typeof mountPage>>;

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  const wrapper = mount(PremiumView, {
    attachTo: document.body,
    global: {
      plugins: [
        createTestI18n({ docs: enDocs, hud: enHud, quests: enQuests, leaderboard: enLeaderboard, reports: enReports, catalogue: enCatalogue }),
        router,
        appPinia,
      ],
      // The world map is a Pixi canvas, which jsdom has no WebGL for; the stub still shows whether the paws are asked for.
      // The map scenes are Pixi canvases too (they have their own tests, components/docs/premium/PremiumScene.test.ts).
      stubs: { TopBar: true, HudNav: true, MobileHudDrawer: true, WorldMapCanvas: true, PremiumUpgradeScene: true, PremiumBuildScene: true, PremiumWallScene: true },
    },
  });
  await flushPromises();
  return wrapper;
}

beforeAll(async () => {
  localStorage.clear();
  appPinia = createPinia();
  useBuildingCatalogueStore(appPinia).definitions = buildingCatalogue.data as BuildingDefinitionResponse[];
  useAuthStore(appPinia).user = { permissions: {}, adminWorldIds: {}, isPremium: false } as unknown as UserResponse;
  page = await mountPage();
}, 30_000);

afterAll(() => page.unmount());

describe('PremiumView', () => {
  it('has a section for every feature, each with a table of contents link', () => {
    const wrapper = page;
    for (const id of SECTIONS) {
      expect(wrapper.find(`section#${id}`).exists(), id).toBe(true);
      expect(wrapper.find(`a[href="#${id}"]`).exists(), id).toBe(true);
    }
  });

  it('names the numbers from the game: 14 days, 3 waiting orders, 5 and 10 waypoints, 4 weeks', () => {
    const wrapper = page;
    expect(wrapper.get('#get').text()).toContain('14 days of Premium');
    expect(wrapper.get('#queue').text()).toContain('at least 3');
    expect(wrapper.get('#army').text()).toContain('up to 5 waypoints for free');
    expect(wrapper.get('#army').text()).toContain('up to 10');
    expect(wrapper.get('#leaderboard').text()).toContain('last 4 closed weeks');
  });

  it('shows every illustration inert and hidden from screen readers', () => {
    const wrapper = page;
    const frames = wrapper.findAll('[data-testid="premium-compare"] .frame');
    expect(frames.length).toBeGreaterThan(8);
    for (const frame of frames) {
      expect(frame.attributes('inert')).toBeDefined();
      expect(frame.attributes('aria-hidden')).toBe('true');
    }
  });

  it('pays the register quest in Premium days, not resources', () => {
    const wrapper = page;
    expect(wrapper.get('#get [data-testid="quest-premium-reward"]').text()).toBe('14 days of Premium');
  });

  it('shows the waiting queue: no free slot for free, "1 of 3 waiting" for Premium', () => {
    const wrapper = page;
    const free = wrapper.get('#queue [data-testid="premium-compare-free"]').text();
    const premium = wrapper.get('#queue [data-testid="premium-compare-premium"]').text();
    expect(free).toContain('NO FREE BUILD SLOT');
    expect(free).not.toContain('Will queue');
    expect(premium).toContain('Will queue behind current builds (1 of 3 waiting)');
  });

  it('shows quick upgrade, quick build, build mode and wall painting on the map, Premium only', () => {
    const wrapper = page;
    const quick = wrapper.findAll('#quick [data-testid="premium-compare"]')[0]!;
    expect(quick.find('[data-testid="premium-compare-free"]').exists()).toBe(false);
    expect(quick.find('premium-upgrade-scene-stub').exists()).toBe(true);
    const build = wrapper.findAll('#quickBuild [data-testid="premium-compare"]');
    expect(build).toHaveLength(3);
    const scene = (c: (typeof build)[number]) => {
      const buildScene = c.find('premium-build-scene-stub');
      if (buildScene.exists()) return buildScene.attributes('mode');
      return c.find('premium-wall-scene-stub').exists() ? 'walls' : '';
    };
    expect(build.map(scene)).toEqual(['again', 'mode', 'walls']);
    expect(build.every((c) => !c.find('[data-testid="premium-compare-free"]').exists())).toBe(true);
  });

  it('shows the affordable-in time, the quick upgrade lines and the hold hint to Premium only', () => {
    const wrapper = page;
    const compares = wrapper.findAll('#quick [data-testid="premium-compare"]');
    // The first one is the map scene.
    const [, boxes, card] = compares;
    const freeBoxes = boxes.get('[data-testid="premium-compare-free"]');
    const premiumBoxes = boxes.get('[data-testid="premium-compare-premium"]');
    expect(freeBoxes.get('[data-testid="hud-quick-upgrade"]').text()).toContain('Premium: Shift+click upgrades');
    expect(freeBoxes.find('.hud-premium').exists()).toBe(true); // the dimmed premium mark instead of a time
    expect(premiumBoxes.find('.hud-premium').exists()).toBe(false);
    expect(premiumBoxes.text()).toContain('30m');
    expect(premiumBoxes.text()).toContain('Shift+click: upgrade to level 4');

    const freeCard = card.get('[data-testid="premium-compare-free"]').text();
    const premiumCard = card.get('[data-testid="premium-compare-premium"]').text();
    expect(freeCard).toContain('Need 15 Wood');
    expect(freeCard).not.toContain('enough in');
    expect(freeCard).not.toContain('Hold to enable quick upgrade');
    expect(premiumCard).toContain('Need 15 Wood · enough in 30:00');
    expect(premiumCard).toContain('Hold to enable quick upgrade');
  });

  it('locks the redirect button of a marching army for free and opens it for Premium', () => {
    const wrapper = page;
    const free = wrapper.get('#army [data-testid="premium-compare-free"] [data-testid="army-field-order"]');
    const premium = wrapper.get('#army [data-testid="premium-compare-premium"] [data-testid="army-field-order"]');
    expect(free.attributes('disabled')).toBeDefined();
    expect(free.text()).toContain('🔒');
    expect(premium.attributes('disabled')).toBeUndefined();
  });

  it('locks the Fastest split for free and offers it with Premium', () => {
    const wrapper = page;
    const free = wrapper.get('#split [data-testid="premium-compare-free"] button.fastest');
    const premium = wrapper.get('#split [data-testid="premium-compare-premium"] button.fastest');
    expect(free.attributes('disabled')).toBeDefined();
    expect(premium.attributes('disabled')).toBeUndefined();
  });

  it('shows a battle report for the simulator', () => {
    const wrapper = page;
    expect(wrapper.get('#simulator').text()).toContain('/simulator');
    expect(wrapper.get('#simulator .card').text()).toContain('Victory');
  });

  it('shows the plain realm list for free and the extended picker, with details and the empty-queue dot, for Premium', () => {
    const wrapper = page;
    const free = wrapper.get('#realms [data-testid="premium-compare-free"]');
    const premium = wrapper.get('#realms [data-testid="premium-compare-premium"]');
    expect(free.findAll('[data-testid="realm-row"]').length).toBe(3);
    expect(free.find('[data-testid="realm-detail"]').exists()).toBe(false);
    expect(free.find('[data-testid="queue-empty-dot"]').exists()).toBe(false);
    expect(premium.findAll('[data-testid="realm-row"]').length).toBe(3);
    expect(premium.get('[data-testid="realm-detail"]').text()).toContain('Hafrsvik');
    expect(premium.findAll('[data-testid="queue-empty-dot"]').length).toBe(1); // Eikheim, the realm with nothing to build
  });

  it('locks the week stepper for free and opens it for Premium, on stores of its own', () => {
    const wrapper = page;
    const free = wrapper.get('#leaderboard [data-testid="premium-compare-free"]');
    const premium = wrapper.get('#leaderboard [data-testid="premium-compare-premium"]');
    expect(free.get('[data-testid="week-earlier"]').attributes('disabled')).toBeDefined();
    expect(free.get('[data-testid="week-premium-note"]').text()).toBe('Premium: the last 4 weeks');
    expect(premium.get('[data-testid="week-earlier"]').attributes('disabled')).toBeUndefined();
    expect(premium.find('[data-testid="week-premium-note"]').exists()).toBe(false);

    // The app's own stores are untouched: still a free player, no weeks, and it is still the active pinia.
    expect(useAuthStore(appPinia).isPremium).toBe(false);
    expect(useLeaderboardStore(appPinia).weeklyWindows).toEqual([]);
    expect(getActivePinia()).toBe(appPinia);
  });

  it('asks for the camp paws on the Premium world map only', () => {
    const wrapper = page;
    const maps = wrapper.findAll('[data-testid="premium-world-map"]');
    expect(maps.map((m) => m.attributes('data-camp-markers'))).toEqual(['false', 'true']);
  });
});
