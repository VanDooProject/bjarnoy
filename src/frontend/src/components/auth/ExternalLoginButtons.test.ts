// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExternalLoginButtons from './ExternalLoginButtons.vue';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { usePlayerStore } from '../../stores/player';
import { createTestI18n } from '../../test/i18n';
import enExternalLogin from '../../i18n/locales/en/externalLogin.json';

const providers = [
  { id: 'discord', name: 'Discord' },
  { id: 'itch', name: 'itch.io' },
];

async function mountButtons(location: { path: string; query?: Record<string, string> }, listed = providers, props: { gate?: boolean } = {}) {
  const page = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'landing', component: page },
      { path: '/login', name: 'login', component: page },
      { path: '/register', name: 'register', component: page },
      { path: '/profile', name: 'profile', component: page },
    ],
  });
  await router.push(location);
  await router.isReady();
  const auth = useAuthStore();
  auth.externalProviders = vi.fn().mockResolvedValue(listed);
  auth.startExternal = vi.fn().mockResolvedValue(undefined);
  const wrapper = mount(ExternalLoginButtons, {
    props,
    global: { plugins: [router, createTestI18n({ externalLogin: enExternalLogin })] },
  });
  await flushPromises();
  return { wrapper, auth };
}

describe('ExternalLoginButtons', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('renders nothing when the server lists no provider', async () => {
    const { wrapper } = await mountButtons({ path: '/register' }, []);

    expect(wrapper.find('[data-testid=external-login]').exists()).toBe(false);
    expect(wrapper.text()).toBe('');
  });

  it('shows one button per listed provider, labelled with the name the server gave', async () => {
    const { wrapper } = await mountButtons({ path: '/register' });

    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['Continue with Discord', 'Continue with itch.io']);
  });

  it('starts a login with the guest id and, on register, the redirect target of the password form', async () => {
    const { wrapper, auth } = await mountButtons({ path: '/register', query: { redirect: '/profile' } });

    await wrapper.find('[data-testid=external-login-discord]').trigger('click');

    expect(auth.startExternal).toHaveBeenCalledWith('discord', 'login', {
      returnUrl: '/profile',
      existingOwnerId: usePlayerStore().id,
      origin: { gate: false, from: '/register?redirect=/profile' },
    });
  });

  it('falls back to the landing page on /login without a redirect, and ignores an off-site one', async () => {
    const plain = await mountButtons({ path: '/login' });
    await plain.wrapper.find('[data-testid=external-login-discord]').trigger('click');
    expect(plain.auth.startExternal).toHaveBeenCalledWith('discord', 'login', expect.objectContaining({ returnUrl: '/' }));

    setActivePinia(createPinia());
    const offSite = await mountButtons({ path: '/login', query: { redirect: '//evil.example' } });
    await offSite.wrapper.find('[data-testid=external-login-discord]').trigger('click');
    expect(offSite.auth.startExternal).toHaveBeenCalledWith('discord', 'login', expect.objectContaining({ returnUrl: '/' }));
  });

  it('carries a linked world along from /login', async () => {
    const { wrapper, auth } = await mountButtons({ path: '/login', query: { worldId: 'w 1', worldName: 'Midgard' } });

    await wrapper.find('[data-testid=external-login-itch]').trigger('click');

    expect(auth.startExternal).toHaveBeenCalledWith('itch', 'login', expect.objectContaining({ returnUrl: '/?worldId=w%201' }));
  });

  it('returns to the current screen from anywhere else', async () => {
    const { wrapper, auth } = await mountButtons({ path: '/profile', query: { tab: 'a' } });

    await wrapper.find('[data-testid=external-login-discord]').trigger('click');

    expect(auth.startExternal).toHaveBeenCalledWith('discord', 'login', expect.objectContaining({ returnUrl: '/profile?tab=a' }));
  });

  it('records that the flow started on the landing panel', async () => {
    const { wrapper, auth } = await mountButtons({ path: '/' }, providers, { gate: true });

    await wrapper.find('[data-testid=external-login-discord]').trigger('click');

    expect(auth.startExternal).toHaveBeenCalledWith('discord', 'login', expect.objectContaining({ origin: { gate: true, from: '/' } }));
  });

  it('shows why the start failed and frees the buttons again', async () => {
    const { wrapper, auth } = await mountButtons({ path: '/register' });
    auth.startExternal = vi.fn().mockRejectedValue(new ApiError(404, undefined));

    await wrapper.find('[data-testid=external-login-discord]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid=external-login-error]').exists()).toBe(true);
    expect(wrapper.find('[data-testid=external-login-discord]').attributes('disabled')).toBeUndefined();
  });
});
