// @vitest-environment jsdom
// The modal windows are a query key on the page they sit over (lib/modalRoute.ts): App.vue renders the real route through its
// one <router-view> and the window component from the query on top, so a persistent renderer (MapView's Pixi canvas in real
// use) survives a window opening and closing — never a remount. The banners and the modal components are stubbed out here:
// this file is only about which window renders and whether the page underneath remounts.
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, useRoute } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.vue';
import { reportsLocation, settingsLocation } from './lib/modalRoute';

const settlementMounted = vi.fn();
// Shows the hash it renders for, the way MapView derives world/settlement mode from it.
const SettlementStub = {
  name: 'SettlementStub',
  setup: () => ({ route: useRoute() }),
  template: '<div class="settlement-stub" :data-hash="route.hash" />',
  mounted: settlementMounted,
};
const OtherStub = { name: 'OtherStub', template: '<div class="other-stub" />' };

function testRouter(initial = '/settlement') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settlement', name: 'settlement', component: SettlementStub },
      { path: '/docs', name: 'docs', component: OtherStub },
    ],
  });
  router.push(initial);
  return router;
}

function mountApp(router: ReturnType<typeof testRouter>) {
  return mount(App, {
    global: {
      plugins: [router],
      stubs: {
        AccountRestrictedBanner: true,
        ConnectionBanner: true,
        DemoModeBadge: true,
        ProfileModal: true,
        LeaderboardModal: true,
        GuildModal: true,
        ReportsModal: true,
        SettingsModal: true,
      },
    },
  });
}

const MODALS = ['ProfileModal', 'LeaderboardModal', 'GuildModal', 'ReportsModal', 'SettingsModal'];
function openModals(wrapper: ReturnType<typeof mountApp>) {
  return MODALS.filter((name) => wrapper.findComponent({ name }).exists());
}

beforeEach(() => {
  setActivePinia(createPinia());
  settlementMounted.mockClear();
});

describe('App modal windows', () => {
  it('renders a page without a window key with no modal', async () => {
    const router = testRouter('/settlement');
    await router.isReady();
    const wrapper = mountApp(router);

    expect(wrapper.find('.settlement-stub').exists()).toBe(true);
    expect(openModals(wrapper)).toEqual([]);
  });

  it.each([
    ['?profile', 'ProfileModal'],
    ['?profile=floki', 'ProfileModal'],
    ['?leaderboards', 'LeaderboardModal'],
    ['?guild', 'GuildModal'],
    ['?reports', 'ReportsModal'],
    ['?report=report-1', 'ReportsModal'],
    ['?settings', 'SettingsModal'],
  ])('a directly loaded /settlement%s shows %s over the page', async (query, modal) => {
    const router = testRouter(`/settlement${query}`);
    await router.isReady();
    const wrapper = mountApp(router);

    expect(wrapper.find('.settlement-stub').exists()).toBe(true);
    expect(openModals(wrapper)).toEqual([modal]);
  });

  it('keeps the page mounted, unremounted, while a window opens, swaps and closes', async () => {
    const router = testRouter('/settlement');
    await router.isReady();
    const wrapper = mountApp(router);
    expect(settlementMounted).toHaveBeenCalledTimes(1);

    await router.push(settingsLocation(router));
    expect(openModals(wrapper)).toEqual(['SettingsModal']);

    // Window to window (list -> one report) swaps the key; the page stays.
    await router.push(reportsLocation(router));
    expect(openModals(wrapper)).toEqual(['ReportsModal']);
    await router.push(reportsLocation(router, 'report-1'));
    expect(openModals(wrapper)).toEqual(['ReportsModal']);

    await router.push('/settlement');
    expect(openModals(wrapper)).toEqual([]);
    expect(wrapper.find('.settlement-stub').exists()).toBe(true);
    expect(settlementMounted).toHaveBeenCalledTimes(1);
  });

  it('keeps the page and its camera hash behind the window', async () => {
    const router = testRouter('/settlement#world&q=1&r=2&z=0.30');
    await router.isReady();
    const wrapper = mountApp(router);

    await router.push(reportsLocation(router));

    expect(openModals(wrapper)).toEqual(['ReportsModal']);
    expect(wrapper.find('.settlement-stub').attributes('data-hash')).toBe('#world&q=1&r=2&z=0.30');
    expect(settlementMounted).toHaveBeenCalledTimes(1);
  });

  it('shows a window over a page that is not the map too', async () => {
    const router = testRouter('/docs?settings');
    await router.isReady();
    const wrapper = mountApp(router);

    expect(wrapper.find('.other-stub').exists()).toBe(true);
    expect(openModals(wrapper)).toEqual(['SettingsModal']);
  });

  it('shows only the first window when a URL carries several', async () => {
    const router = testRouter('/settlement?settings&guild&report=r1');
    await router.isReady();
    const wrapper = mountApp(router);

    expect(openModals(wrapper)).toEqual(['ReportsModal']);
  });
});
