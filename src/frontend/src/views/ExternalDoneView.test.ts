// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExternalDoneView from './ExternalDoneView.vue';
import { ApiError } from '../api/client';
import { useAuthStore } from '../stores/auth';
import { useWorldStore } from '../stores/world';
import { createTestI18n } from '../test/i18n';
import { storeExternalNonce, readExternalNonce } from '../lib/externalNonce';
import enLogin from '../i18n/locales/en/login.json';
import enRegister from '../i18n/locales/en/register.json';
import enExternalLogin from '../i18n/locales/en/externalLogin.json';
import type { ExternalCompleteResponse } from '../api/types';

vi.mock('../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config')>();
  return { ...actual, DEMO_MODE: false };
});

const user = { id: 'u1', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
const signedIn = (returnUrl: string): ExternalCompleteResponse => ({
  status: 'signedIn',
  auth: { accessToken: 'a', refreshToken: 'r', user },
  returnUrl,
});

function testRouter() {
  const page = { template: '<div />' };
  return createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/login', '/register', '/profile', '/settings', '/settlement'].map((path) => ({
      path,
      name: path === '/' ? 'landing' : path.slice(1),
      component: page,
    })).concat([{ path: '/auth/external/done', name: 'external-done', component: page }]),
  });
}

async function mountDone(query: Record<string, string>): Promise<{ wrapper: ReturnType<typeof mount>; router: Router }> {
  const router = testRouter();
  await router.push({ path: '/auth/external/done', query });
  await router.isReady();
  const wrapper = mount(ExternalDoneView, {
    global: { plugins: [router, createTestI18n({ login: enLogin, register: enRegister, externalLogin: enExternalLogin })] },
  });
  await flushPromises();
  return { wrapper, router };
}

function mockStores() {
  const auth = useAuthStore();
  auth.externalProviders = vi.fn().mockResolvedValue([{ id: 'discord', name: 'Discord' }]);
  const world = useWorldStore();
  world.joinWorld = vi.fn().mockResolvedValue(undefined);
  return { auth, world };
}

describe('ExternalDoneView', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    sessionStorage.clear();
  });

  it('strips the code from the address bar, completes with it and lands on the return route', async () => {
    const { auth } = mockStores();
    auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/profile'));

    const { router } = await mountDone({ code: 'c1' });

    expect(auth.completeExternal).toHaveBeenCalledWith('c1', undefined);
    expect(router.currentRoute.value.path).toBe('/profile');
    expect(router.currentRoute.value.query.code).toBeUndefined();
  });

  it('joins the linked world and lands on the landing page when the return URL carries a world', async () => {
    const { auth, world } = mockStores();
    auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/?worldId=w1'));

    const { router } = await mountDone({ code: 'c1' });

    expect(world.joinWorld).toHaveBeenCalledWith('w1');
    expect(router.currentRoute.value.path).toBe('/');
  });

  it('never leaves the site, whatever return URL the server echoes', async () => {
    const { auth } = mockStores();
    auth.completeExternal = vi.fn().mockResolvedValue(signedIn('//evil.example/phish'));

    const { router } = await mountDone({ code: 'c1' });

    expect(router.currentRoute.value.path).toBe('/');
  });

  it('goes to the settlement of a founded player when the login started on the landing page', async () => {
    const { auth } = mockStores();
    const { usePlayerStore } = await import('../stores/player');
    const player = usePlayerStore();
    Object.defineProperty(player, 'hasFoundedSettlement', { value: true });
    auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/'));

    const { router } = await mountDone({ code: 'c1' });

    expect(router.currentRoute.value.path).toBe('/settlement');
  });

  it('returns to settings after a finished link', async () => {
    const { auth } = mockStores();
    auth.completeExternal = vi
      .fn()
      .mockResolvedValue({ status: 'linked', provider: 'steam', returnUrl: '/settings' } satisfies ExternalCompleteResponse);

    const { router } = await mountDone({ code: 'c1' });

    expect(router.currentRoute.value.path).toBe('/settings');
  });

  describe('name step', () => {
    const nameRequired: ExternalCompleteResponse = { status: 'nameRequired', provider: 'discord', suggestedUserName: 'ragnar' };

    it('shows the prefilled name with the provider name, keeps the nonce and offers a way out', async () => {
      const { auth } = mockStores();
      storeExternalNonce('nonce-1');
      auth.completeExternal = vi.fn().mockResolvedValue(nameRequired);

      const { wrapper, router } = await mountDone({ code: 'c1' });

      expect((wrapper.find('#externalUserName').element as HTMLInputElement).value).toBe('ragnar');
      expect(wrapper.text()).toContain('Discord');
      expect(readExternalNonce()).toBe('nonce-1');

      await wrapper.find('[data-testid=external-done-cancel]').trigger('click');
      await flushPromises();
      expect(readExternalNonce()).toBeNull();
      expect(router.currentRoute.value.path).toBe('/register');
    });

    it('trims the name and refuses a whitespace-only one with the normal invalid-name message', async () => {
      const { auth } = mockStores();
      auth.completeExternal = vi.fn().mockResolvedValueOnce(nameRequired).mockResolvedValue(signedIn('/profile'));
      const { wrapper } = await mountDone({ code: 'c1' });

      await wrapper.find('#externalUserName').setValue('     ');
      await wrapper.find('form').trigger('submit.prevent');
      await flushPromises();
      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('The name must be 3 to 50 characters.');
      expect(auth.completeExternal).toHaveBeenCalledTimes(1);

      await wrapper.find('#externalUserName').setValue('  Ragnar  ');
      await wrapper.find('form').trigger('submit.prevent');
      await flushPromises();
      expect(auth.completeExternal).toHaveBeenLastCalledWith('c1', 'Ragnar');
    });

    it('stays on the name step after a taken name', async () => {
      const { auth } = mockStores();
      auth.completeExternal = vi
        .fn()
        .mockResolvedValueOnce(nameRequired)
        .mockRejectedValueOnce(new ApiError(409, { error: 'userNameTaken' }));
      const { wrapper } = await mountDone({ code: 'c1' });

      await wrapper.find('form').trigger('submit.prevent');
      await flushPromises();

      expect(wrapper.find('#externalUserName').exists()).toBe(true);
      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('That name is taken. Pick another one.');
    });

    it('sends one completion for a double submit', async () => {
      const { auth } = mockStores();
      let resolve!: (value: ExternalCompleteResponse) => void;
      auth.completeExternal = vi
        .fn()
        .mockResolvedValueOnce(nameRequired)
        .mockReturnValueOnce(new Promise<ExternalCompleteResponse>((r) => (resolve = r)));
      const { wrapper } = await mountDone({ code: 'c1' });

      await wrapper.find('form').trigger('submit.prevent');
      await wrapper.find('form').trigger('submit.prevent');
      resolve(signedIn('/profile'));
      await flushPromises();

      expect(auth.completeExternal).toHaveBeenCalledTimes(2);
    });
  });

  describe('failures', () => {
    it('sends a signed-in player back to settings, never to the login', async () => {
      const { auth } = mockStores();
      auth.user = user;
      auth.completeExternal = vi.fn().mockRejectedValue(new ApiError(409, { error: 'identityLinkedElsewhere' }));

      const { wrapper, router } = await mountDone({ code: 'c1' });

      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('That account is already linked to another player.');
      expect(wrapper.text()).toContain('Back to settings');
      expect(wrapper.text()).not.toContain('Back to log in');
      await wrapper.find('[data-testid=external-done-back]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/settings');
    });

    it('offers the login to a player who is not signed in', async () => {
      mockStores().auth.completeExternal = vi.fn().mockRejectedValue(new ApiError(400, { error: 'invalidCode' }));

      const { wrapper } = await mountDone({ code: 'c1' });

      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('This sign-in has expired. Please try again.');
      expect(wrapper.text()).toContain('Back to log in');
    });

    it('keeps the nonce and retries with the same code after a network failure', async () => {
      const { auth } = mockStores();
      storeExternalNonce('nonce-1');
      auth.completeExternal = vi
        .fn()
        .mockRejectedValueOnce(new ApiError(0, undefined))
        .mockResolvedValueOnce(signedIn('/profile'));

      const { wrapper, router } = await mountDone({ code: 'c1' });
      expect(wrapper.find('[data-testid=external-done-error]').text()).toContain('No connection');

      await wrapper.find('[data-testid=external-done-retry]').trigger('click');
      await flushPromises();

      expect(auth.completeExternal).toHaveBeenNthCalledWith(2, 'c1', undefined);
      expect(router.currentRoute.value.path).toBe('/profile');
    });

    it('shows the callback error and drops the nonce when the provider sent no code', async () => {
      mockStores();
      storeExternalNonce('nonce-1');

      const { wrapper } = await mountDone({ error: 'cancelled' });

      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('The sign-in was cancelled.');
      expect(readExternalNonce()).toBeNull();
    });
  });
});
