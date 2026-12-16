// @vitest-environment jsdom
// The drawer and the desktop nav render from one entry list
// (composables/useHudNavEntries.ts): whatever HudNav offers inline plus in
// its avatar menu is exactly what the drawer lists.
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it } from 'vitest';
import HudNav from './HudNav.vue';
import MobileHudDrawer from './MobileHudDrawer.vue';
import { usePlayerStore } from '../../stores/player';
import { useAuthStore } from '../../stores/auth';
import { useWorldStore } from '../../stores/world';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enOnboarding from '../../i18n/locales/en/onboarding.json';
import enWorlds from '../../i18n/locales/en/worlds.json';

const stub = { template: '<div />' };
async function mountBoth(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['landing:/', 'settlement:/settlement', 'docs:/docs'].map((r) => {
      const [name, p] = r.split(':') as [string, string];
      return { path: p, name, component: stub };
    }),
  });
  await router.push(path);
  await router.isReady();
  const global = { plugins: [router, createTestI18n({ hud: enHud, onboarding: enOnboarding, worlds: enWorlds })], stubs: { WorldList: true, LocaleSwitcher: true, teleport: true } };
  return { router, nav: mount(HudNav, { global }), drawer: mount(MobileHudDrawer, { global }) };
}

function drawerEntryTexts(drawer: Awaited<ReturnType<typeof mountBoth>>['drawer']) {
  return drawer.findAll('.drawer-links .link').map((b) => b.text().replace(/\s*\d+$/, ''));
}

describe('MobileHudDrawer entries', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('logged in and founded: lists the same entries as the nav inline + avatar menu, without Landing', async () => {
    useAuthStore().user = { id: 'u', userName: 'r', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    usePlayerStore().hasFoundedSettlement = true;
    const { nav, drawer } = await mountBoth('/settlement');
    await nav.find('[data-testid="account-menu-trigger"]').trigger('click');
    const navTexts = [
      ...nav.findAll('.hud-nav > .link').map((b) => b.text()),
      ...nav.findAll('.menu-entries .hud-menu-row').map((b) => b.text().replace(/\s*\d+$/, '')),
    ];
    expect(drawerEntryTexts(drawer)).toEqual(navTexts);
    expect(navTexts).toEqual(['Settlement', 'Leaderboards', 'Guild', 'Docs']);
  });

  it('logged in: header and Switch world come first, then nav links and language, then Profile, Settings, Log out', async () => {
    useAuthStore().user = { id: 'u', userName: 'r', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    usePlayerStore().hasFoundedSettlement = true;
    const { drawer } = await mountBoth('/settlement');
    const order = ['account-menu-header', 'account-switch-world', 'drawer-links-entries', 'drawer-account-profile', 'drawer-account-settings', 'drawer-account-logout'];
    const html = drawer.html();
    const at = (id: string) => html.indexOf(id === 'drawer-links-entries' ? 'class="link' : `data-testid="${id}"`);
    const positions = order.map(at);
    expect(positions.every((i) => i >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('anonymous before founding: offers Landing on both surfaces', async () => {
    const { nav, drawer } = await mountBoth('/docs');
    await nav.find('[data-testid="returning-player-trigger"]').trigger('click');
    const navTexts = nav.findAll('.menu-entries .hud-menu-row').map((b) => b.text());
    expect(drawerEntryTexts(drawer)).toEqual(navTexts);
    expect(navTexts).toEqual(['Guild', 'Docs', 'Landing']);
  });

  it('closes after a click', async () => {
    const { drawer, router } = await mountBoth('/docs');
    const guild = drawer.findAll('.drawer-links .link').find((b) => b.text().startsWith('Guild'))!;
    await guild.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/docs?guild');
    expect(drawer.emitted('close')).toHaveLength(1);
  });
});

async function mountDrawer(path: string, props: { hasResourceBar?: boolean } = {}) {
  const stub = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'landing', component: stub },
      { path: '/docs', name: 'docs', component: stub },
      { path: '/settlement', name: 'settlement', component: stub },
    ],
  });
  await router.push(path);
  await router.isReady();
  return mount(MobileHudDrawer, {
    props,
    global: { plugins: [router, createTestI18n({ hud: enHud, onboarding: enOnboarding, worlds: enWorlds })], stubs: { WorldList: true } },
  });
}

function linkLabels(wrapper: Awaited<ReturnType<typeof mountDrawer>>) {
  return wrapper.findAll('.drawer-links > .link').map((b) => b.text());
}

// The drawer's "Landing" link follows the same rule as HudNav.vue's
// (composables/useLandingLink.ts): hidden on the landing route itself and
// once the player has founded — a founded player was still offered it on a
// phone, where it only reads as "start over".
describe('MobileHudDrawer Landing link', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('is offered on other routes to a player with nothing founded yet', async () => {
    const wrapper = await mountDrawer('/docs');
    expect(linkLabels(wrapper)).toContain('Landing');
  });

  it('is hidden on the landing route itself', async () => {
    const wrapper = await mountDrawer('/');
    expect(linkLabels(wrapper)).not.toContain('Landing');
  });

  it('is hidden on every route once the player has founded', async () => {
    usePlayerStore().hasFoundedSettlement = true;
    for (const path of ['/settlement', '/docs', '/']) {
      const wrapper = await mountDrawer(path);
      expect(linkLabels(wrapper)).not.toContain('Landing');
      wrapper.unmount();
    }
  });
});

// One place per action: "Name your jarl" / "Log in" / the world list live on
// the floating ReturningPlayerMenu chip (HudNav.vue), so the in-game drawer
// doesn't repeat them. A registered player has no chip; their Profile/Log out
// stay here.
describe('MobileHudDrawer account section', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  function foundAndOnboard() {
    const player = usePlayerStore();
    player.hasFoundedSettlement = true;
    player.onboardingComplete = true;
    return player;
  }

  it('lists no anonymous account entries after the nudge was dismissed', async () => {
    foundAndOnboard().dismissProfileNudge();
    const wrapper = await mountDrawer('/settlement', { hasResourceBar: true });
    expect(wrapper.findAll('[data-testid^="drawer-account-"]')).toHaveLength(0);
    expect(wrapper.find('[data-testid="profile-nudge"]').exists()).toBe(false);
  });

  it('carries only the account-creation nudge while it is unanswered', async () => {
    foundAndOnboard();
    const wrapper = await mountDrawer('/settlement', { hasResourceBar: true });
    expect(wrapper.find('[data-testid="profile-nudge"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-testid^="drawer-account-"]')).toHaveLength(0);
  });

  it('keeps Profile, Settings and Log out for a registered player', async () => {
    foundAndOnboard();
    useAuthStore().user = {
      id: 'user-1',
      userName: 'ragnar',
      permissions: {}, adminWorldIds: {},
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };
    const wrapper = await mountDrawer('/settlement', { hasResourceBar: true });
    expect(wrapper.find('[data-testid="drawer-account-profile"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="drawer-account-settings"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="drawer-account-logout"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="profile-nudge"]').exists()).toBe(false);
  });

  it('shows the header block and swaps the account section to the world list in place', async () => {
    foundAndOnboard();
    usePlayerStore().nickname = 'Ragnar';
    const world = useWorldStore();
    world.worldName = 'Fenrir';
    world.worldSpeedFactor = 2;
    useAuthStore().user = { id: 'user-1', userName: 'ragnar', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    const wrapper = await mountDrawer('/settlement', { hasResourceBar: true });
    expect(wrapper.get('[data-testid="account-menu-name"]').text()).toBe('Ragnar');
    expect(wrapper.get('[data-testid="account-menu-world"]').text()).toBe('Fenrir · 2x speed');

    await wrapper.get('[data-testid="account-switch-world"]').trigger('click');
    expect(wrapper.find('[data-testid="account-world-list"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="drawer-account-profile"]').exists()).toBe(false);
    await wrapper.get('[data-testid="account-switch-back"]').trigger('click');
    expect(wrapper.find('[data-testid="drawer-account-profile"]').exists()).toBe(true);
  });
});
