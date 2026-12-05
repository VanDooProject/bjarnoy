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
import { storeExternalNonce, readExternalNonce, storeExternalOrigin } from '../lib/externalNonce';
import { useLoginFlowStore } from '../stores/loginFlow';
import { usePlayerStore } from '../stores/player';
import MapStatusOverlay from '../components/map/MapStatusOverlay.vue';
import enLogin from '../i18n/locales/en/login.json';
import enHud from '../i18n/locales/en/hud.json';
import enRegister from '../i18n/locales/en/register.json';
import enExternalLogin from '../i18n/locales/en/externalLogin.json';
import enTwoFactor from '../i18n/locales/en/twoFactor.json';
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

async function mountDone(
  query: Record<string, string>,
  hash = '',
): Promise<{ wrapper: ReturnType<typeof mount>; router: Router }> {
  const router = testRouter();
  // The view reads the fragment from the address bar.
  window.location.hash = hash;
  await router.push({ path: '/auth/external/done', query });
  await router.isReady();
  const wrapper = mount(ExternalDoneView, {
    global: { plugins: [router, createTestI18n({ login: enLogin, register: enRegister, hud: enHud, externalLogin: enExternalLogin, twoFactor: enTwoFactor })] },
  });
  await flushPromises();
  return { wrapper, router };
}

function mockStores() {
  const auth = useAuthStore();
  auth.externalProviders = vi.fn().mockResolvedValue([{ id: 'discord', name: 'Discord' }, { id: 'itch', name: 'itch.io' }]);
  const world = useWorldStore();
  world.joinWorld = vi.fn().mockResolvedValue(undefined);
  return { auth, world };
}

describe('ExternalDoneView', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    sessionStorage.clear();
    window.location.hash = '';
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

  it('goes to the settlement of a founded player when the login started on the landing panel', async () => {
    const { auth } = mockStores();
    storeExternalOrigin({ gate: true, from: '/' });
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

  describe('ending a login like the screen it started from', () => {
    it('shows the no-realm notice after a login on the landing panel, when the account has no realm in this world', async () => {
      const { auth, world } = mockStores();
      world.worldId = 'w9';
      world.worldName = 'Midgard';
      storeExternalOrigin({ gate: true, from: '/' });
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/'));

      const { router } = await mountDone({ code: 'c1' });

      expect(world.joinWorld).toHaveBeenCalledWith('w9');
      expect(useLoginFlowStore().noRealm).toEqual({ worldId: 'w9', worldName: 'Midgard' });
      expect(router.currentRoute.value.path).toBe('/');
    });

    it('just lands on the landing page after a login on /login, like the password form', async () => {
      const { auth, world } = mockStores();
      world.worldId = 'w9';
      storeExternalOrigin({ gate: false, from: '/login' });
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/'));

      const { router } = await mountDone({ code: 'c1' });

      expect(useLoginFlowStore().noRealm).toBeNull();
      expect(router.currentRoute.value.path).toBe('/');
    });

    it('keeps a failed restore retryable on the page, offers no way back to the login and retries through the overlay', async () => {
      const { auth, world } = mockStores();
      world.worldId = 'w9';
      world.joinWorld = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
      auth.user = user;
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/profile'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const { wrapper, router } = await mountDone({ code: 'c1' });
      const flow = useLoginFlowStore();

      expect(flow.phase).toBe('restore');
      expect(flow.restoreError).not.toBeNull();
      expect(wrapper.text()).not.toContain('Back to log in');
      expect(wrapper.findComponent(MapStatusOverlay).props('error')).not.toBeNull();

      wrapper.findComponent(MapStatusOverlay).vm.$emit('retry');
      await flushPromises();

      expect(world.joinWorld).toHaveBeenCalledTimes(2);
      expect(router.currentRoute.value.path).toBe('/profile');
      expect(flow.phase).toBe('idle');
    });

    it('resets a failed restore when the page is left, so the next login is not ignored', async () => {
      const { auth, world } = mockStores();
      world.worldId = 'w9';
      world.joinWorld = vi.fn().mockRejectedValue(new Error('boom'));
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/profile'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const { wrapper } = await mountDone({ code: 'c1' });
      expect(useLoginFlowStore().restoreError).not.toBeNull();

      wrapper.unmount();

      expect(useLoginFlowStore().phase).toBe('idle');
      expect(useLoginFlowStore().restoreError).toBeNull();
    });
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

    it('keeps the typed name and the step after a server failure, and sends it again with the same code', async () => {
      const { auth } = mockStores();
      auth.completeExternal = vi
        .fn()
        .mockResolvedValueOnce(nameRequired)
        .mockRejectedValueOnce(new ApiError(503, undefined))
        .mockResolvedValueOnce(signedIn('/profile'));
      const { wrapper, router } = await mountDone({ code: 'c1' });

      await wrapper.find('#externalUserName').setValue('Ragnar the Red');
      await wrapper.find('form').trigger('submit.prevent');
      await flushPromises();
      expect((wrapper.find('#externalUserName').element as HTMLInputElement).value).toBe('Ragnar the Red');
      expect(wrapper.find('[data-testid=external-done-error]').exists()).toBe(true);

      await wrapper.find('form').trigger('submit.prevent');
      await flushPromises();

      expect(auth.completeExternal).toHaveBeenLastCalledWith('c1', 'Ragnar the Red');
      expect(router.currentRoute.value.path).toBe('/profile');
    });

    it('cancels back to the screen the flow started from', async () => {
      const { auth } = mockStores();
      storeExternalOrigin({ gate: false, from: '/login?redirect=%2Fprofile' });
      auth.completeExternal = vi.fn().mockResolvedValue(nameRequired);
      const { wrapper, router } = await mountDone({ code: 'c1' });

      await wrapper.find('[data-testid=external-done-cancel]').trigger('click');
      await flushPromises();

      expect(router.currentRoute.value.fullPath).toBe('/login?redirect=/profile');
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

      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('This sign-in has expired. Start it again.');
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

  describe('token in the URL fragment (itch.io)', () => {
    it('strips the fragment, exchanges the token for a code and completes with it', async () => {
      const { auth } = mockStores();
      storeExternalNonce('nonce-1');
      auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/profile'));

      const { router } = await mountDone({}, '#access_token=tok-1&state=st-1&token_type=Bearer');

      expect(auth.exchangeExternalToken).toHaveBeenCalledWith('itch', 'tok-1', 'st-1');
      expect(auth.completeExternal).toHaveBeenCalledWith('c-itch', undefined);
      expect(router.currentRoute.value.hash).toBe('');
      expect(router.currentRoute.value.path).toBe('/profile');
    });

    it('decodes the fragment values', async () => {
      const { auth } = mockStores();
      auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
      auth.completeExternal = vi.fn().mockResolvedValue(signedIn('/profile'));

      await mountDone({}, '#access_token=a%2Bb%3D&state=s%2F1');

      expect(auth.exchangeExternalToken).toHaveBeenCalledWith('itch', 'a+b=', 's/1');
    });

    it('treats an access_denied in the fragment as the player cancelling', async () => {
      const { auth } = mockStores();
      storeExternalNonce('nonce-1');
      auth.exchangeExternalToken = vi.fn();

      const { wrapper } = await mountDone({}, '#error=access_denied&state=st-1');

      expect(auth.exchangeExternalToken).not.toHaveBeenCalled();
      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('The sign-in was cancelled.');
      expect(readExternalNonce()).toBeNull();
    });

    it('asks for a username like a callback login when the identity is new', async () => {
      const { auth } = mockStores();
      auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
      auth.completeExternal = vi
        .fn()
        .mockResolvedValue({ status: 'nameRequired', provider: 'itch', suggestedUserName: 'Ada' } satisfies ExternalCompleteResponse);

      const { wrapper } = await mountDone({}, '#access_token=tok-1&state=st-1');

      expect(wrapper.find('#externalUserName').exists()).toBe(true);
      expect((wrapper.find('#externalUserName').element as HTMLInputElement).value).toBe('Ada');
    });

    it.each([
      ['invalidState', 'The sign-in expired or was opened twice. Start it again.'],
      ['providerError', 'The provider reported a problem. Try again in a moment.'],
    ])('shows %s as the existing error and never completes', async (code, text) => {
      const { auth } = mockStores();
      storeExternalNonce('nonce-1');
      auth.exchangeExternalToken = vi.fn().mockRejectedValue(new ApiError(400, { error: code }));
      auth.completeExternal = vi.fn();

      const { wrapper, router } = await mountDone({}, '#access_token=tok-1&state=st-1');

      expect(wrapper.find('[data-testid=external-done-error]').text()).toBe(text);
      expect(wrapper.find('[data-testid=external-done-retry]').exists()).toBe(false);
      expect(auth.completeExternal).not.toHaveBeenCalled();
      expect(router.currentRoute.value.hash).toBe('');
    });

    describe('second factor', () => {
      const asked = (methods: ('password' | 'totp')[]): ExternalCompleteResponse => ({ status: 'secondFactorRequired', provider: 'itch', methods });

      it('asks a password-only account for its password and signs in with it', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi.fn().mockResolvedValueOnce(asked(['password'])).mockResolvedValueOnce(signedIn('/profile'));

        const { wrapper, router } = await mountDone({}, '#access_token=tok-1&state=st-1');

        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(true);
        expect(wrapper.find('[data-testid=external-done-method-switch]').exists()).toBe(false);
        expect(wrapper.text()).toContain('Enter your password to finish signing in with itch.io.');

        await wrapper.find('[data-testid=external-done-password]').setValue('correct-horse');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(auth.completeExternal).toHaveBeenLastCalledWith('c-itch', undefined, { password: 'correct-horse' });
        expect(router.currentRoute.value.path).toBe('/profile');
      });

      it('offers the code instead when the account has two-factor, with the recovery switch', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi.fn().mockResolvedValueOnce(asked(['password', 'totp'])).mockResolvedValueOnce(signedIn('/profile'));

        const { wrapper } = await mountDone({}, '#access_token=tok-1&state=st-1');
        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(true);

        await wrapper.find('[data-testid=external-done-method-switch]').trigger('click');
        await flushPromises();
        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(false);
        expect(wrapper.find('label[for=externalSecondCode]').text()).toBe('Code');

        await wrapper.find('[data-testid=external-done-recovery-switch]').trigger('click');
        await flushPromises();
        expect(wrapper.find('label[for=externalSecondCode]').text()).toBe('Recovery code');

        await wrapper.find('[data-testid=external-done-code]').setValue('ABCDE-FGHIJ');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(auth.completeExternal).toHaveBeenLastCalledWith('c-itch', undefined, { totpCode: 'ABCDE-FGHIJ' });
      });

      it('shows only the code for an account without a password', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi.fn().mockResolvedValue(asked(['totp']));

        const { wrapper } = await mountDone({}, '#access_token=tok-1&state=st-1');

        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(false);
        expect(wrapper.find('[data-testid=external-done-code]').exists()).toBe(true);
        expect(wrapper.find('[data-testid=external-done-method-switch]').exists()).toBe(false);
      });

      it('stays on the step after a wrong input, empties the field and sends the next try with the same code', async () => {
        const { auth } = mockStores();
        storeExternalNonce('nonce-1');
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi
          .fn()
          .mockResolvedValueOnce(asked(['password']))
          .mockRejectedValueOnce(new ApiError(400, { error: 'invalidSecondFactor' }))
          .mockResolvedValueOnce(signedIn('/profile'));

        const { wrapper, router } = await mountDone({}, '#access_token=tok-1&state=st-1');
        await wrapper.find('[data-testid=external-done-password]').setValue('wrong');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('The password or code is wrong.');
        expect((wrapper.find('[data-testid=external-done-password]').element as HTMLInputElement).value).toBe('');
        expect(readExternalNonce()).toBe('nonce-1');

        await wrapper.find('[data-testid=external-done-password]').setValue('correct-horse');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(auth.completeExternal).toHaveBeenLastCalledWith('c-itch', undefined, { password: 'correct-horse' });
        expect(router.currentRoute.value.path).toBe('/profile');
      });

      it('ends the flow when the code is burned by too many wrong inputs', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi
          .fn()
          .mockResolvedValueOnce(asked(['password']))
          .mockRejectedValueOnce(new ApiError(400, { error: 'invalidCode' }));

        const { wrapper } = await mountDone({}, '#access_token=tok-1&state=st-1');
        await wrapper.find('[data-testid=external-done-password]').setValue('wrong');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('This sign-in has expired. Start it again.');
        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(false);
        expect(wrapper.find('[data-testid=external-done-back]').exists()).toBe(true);
      });

      it('keeps the step and says so when the account is out of attempts', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi
          .fn()
          .mockResolvedValueOnce(asked(['password']))
          .mockRejectedValueOnce(new ApiError(429, { error: 'tooManyAttempts' }));

        const { wrapper } = await mountDone({}, '#access_token=tok-1&state=st-1');
        await wrapper.find('[data-testid=external-done-password]').setValue('x-long-enough');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(wrapper.find('[data-testid=external-done-error]').text()).toBe('Too many wrong attempts. Try again in 15 minutes.');
        expect(wrapper.find('[data-testid=external-done-password]').exists()).toBe(true);
      });

      it('asks a new itch identity for a password with the name and sends both', async () => {
        const { auth } = mockStores();
        auth.exchangeExternalToken = vi.fn().mockResolvedValue('c-itch');
        auth.completeExternal = vi
          .fn()
          .mockResolvedValueOnce({ status: 'nameRequired', provider: 'itch', suggestedUserName: 'Ada', passwordRequired: true } satisfies ExternalCompleteResponse)
          .mockResolvedValueOnce(signedIn('/profile'));

        const { wrapper, router } = await mountDone({}, '#access_token=tok-1&state=st-1');
        expect(wrapper.text()).toContain('Choose a password. It confirms every later sign-in with itch.io.');

        // Too short: not sent.
        await wrapper.find('[data-testid=external-done-new-password]').setValue('short');
        await wrapper.find('form').trigger('submit');
        await flushPromises();
        expect(auth.completeExternal).toHaveBeenCalledTimes(1);
        expect(wrapper.find('[data-testid=external-done-error]').exists()).toBe(true);

        await wrapper.find('[data-testid=external-done-new-password]').setValue('correct-horse');
        await wrapper.find('form').trigger('submit');
        await flushPromises();

        expect(auth.completeExternal).toHaveBeenLastCalledWith('c-itch', 'Ada', { password: 'correct-horse' });
        expect(router.currentRoute.value.path).toBe('/profile');
      });

      it('asks for no password when the provider does not need one', async () => {
        const { auth } = mockStores();
        auth.completeExternal = vi
          .fn()
          .mockResolvedValue({ status: 'nameRequired', provider: 'discord', suggestedUserName: 'Ada' } satisfies ExternalCompleteResponse);

        const { wrapper } = await mountDone({ code: 'c1' });

        expect(wrapper.find('[data-testid=external-done-new-password]').exists()).toBe(false);
      });
    });

    it('treats a fragment without a state as no login at all', async () => {
      const { auth } = mockStores();
      auth.exchangeExternalToken = vi.fn();

      const { wrapper } = await mountDone({}, '#access_token=tok-1');

      expect(auth.exchangeExternalToken).not.toHaveBeenCalled();
      expect(wrapper.find('[data-testid=external-done-error]').exists()).toBe(true);
    });
  });
});
