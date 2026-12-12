// @vitest-environment jsdom
// HudNav starts the unread-count polls of the Messages and Reports icons. Messages need an account and a real backend: the poll
// runs only for a signed-in player outside the demo, and stops when they sign out.
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HudNav from './HudNav.vue';
import { useAuthStore } from '../../stores/auth';
import { useMessagesStore } from '../../stores/messages';
import { useReportsStore } from '../../stores/reports';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enOnboarding from '../../i18n/locales/en/onboarding.json';
import enWorlds from '../../i18n/locales/en/worlds.json';

const config = vi.hoisted(() => ({ demo: false }));
vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    get DEMO_MODE() {
      return config.demo;
    },
  };
});

const signedIn = { id: 'u', userName: 'r', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null } as const;

async function mountNav() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', name: 'settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  await router.isReady();
  return mount(HudNav, {
    global: { plugins: [router, createTestI18n({ hud: enHud, onboarding: enOnboarding, worlds: enWorlds })], stubs: { WorldList: true, teleport: true } },
  });
}

describe('HudNav messages polling', () => {
  let messages: ReturnType<typeof useMessagesStore>;
  beforeEach(() => {
    setActivePinia(createPinia());
    messages = useMessagesStore();
    vi.spyOn(messages, 'startPolling').mockImplementation(() => {});
    vi.spyOn(messages, 'reset').mockImplementation(() => {});
    vi.spyOn(messages, 'stopPolling').mockImplementation(() => {});
    const reports = useReportsStore();
    vi.spyOn(reports, 'startPolling').mockImplementation(() => {});
    vi.spyOn(reports, 'stopPolling').mockImplementation(() => {});
    config.demo = false;
  });

  it('starts for a signed-in player and stops (resets) when they sign out', async () => {
    const auth = useAuthStore();
    auth.user = { ...signedIn };
    const wrapper = await mountNav();
    expect(messages.startPolling).toHaveBeenCalledTimes(1);
    auth.user = null;
    await wrapper.vm.$nextTick();
    expect(messages.reset).toHaveBeenCalled();
    expect(messages.startPolling).toHaveBeenCalledTimes(1);
  });

  it('does not start for an anonymous player', async () => {
    await mountNav();
    expect(messages.startPolling).not.toHaveBeenCalled();
    expect(messages.reset).toHaveBeenCalled();
  });

  it('does not start in the demo, even when signed in', async () => {
    config.demo = true;
    useAuthStore().user = { ...signedIn };
    await mountNav();
    expect(messages.startPolling).not.toHaveBeenCalled();
  });

  it('stops polling when the HUD unmounts', async () => {
    useAuthStore().user = { ...signedIn };
    const wrapper = await mountNav();
    wrapper.unmount();
    expect(messages.stopPolling).toHaveBeenCalled();
  });
});
