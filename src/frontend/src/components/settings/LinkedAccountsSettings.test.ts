// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LinkedAccountsSettings from './LinkedAccountsSettings.vue';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import enExternalLogin from '../../i18n/locales/en/externalLogin.json';
import type { ExternalLinksResponse } from '../../api/types';

const providers = [
  { id: 'discord', name: 'Discord' },
  { id: 'steam', name: 'Steam' },
];
const withDiscord: ExternalLinksResponse = {
  hasPassword: false,
  links: [{ provider: 'discord', displayName: 'ragnar#1234', linkedAt: '2026-12-01T10:00:00Z' }],
};

async function mountSettings(links: ExternalLinksResponse | Error) {
  const auth = useAuthStore();
  auth.externalProviders = vi.fn().mockResolvedValue(providers);
  auth.fetchExternalLinks = links instanceof Error ? vi.fn().mockRejectedValue(links) : vi.fn().mockResolvedValue(links);
  auth.startExternal = vi.fn().mockResolvedValue(undefined);
  auth.unlinkExternal = vi.fn().mockResolvedValue(undefined);
  auth.setPassword = vi.fn().mockResolvedValue(undefined);
  const wrapper = mount(LinkedAccountsSettings, { global: { plugins: [createTestI18n({ externalLogin: enExternalLogin })] } });
  await flushPromises();
  return { wrapper, auth };
}

describe('LinkedAccountsSettings', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('lists the linked account and offers only the providers not linked yet', async () => {
    const { wrapper } = await mountSettings(withDiscord);

    expect(wrapper.find('[data-testid=linked-discord]').text()).toContain('ragnar#1234');
    expect(wrapper.find('[data-testid=link-discord]').exists()).toBe(false);
    expect(wrapper.find('[data-testid=link-steam]').text()).toBe('Link Steam');
  });

  it('links a provider through the settings page', async () => {
    const { wrapper, auth } = await mountSettings(withDiscord);

    await wrapper.find('[data-testid=link-steam]').trigger('click');

    expect(auth.startExternal).toHaveBeenCalledWith('steam', 'link', { returnUrl: '/settlement?settings' });
  });

  it('asks before unlinking, then unlinks and reloads the list', async () => {
    const { wrapper, auth } = await mountSettings(withDiscord);

    await wrapper.find('[data-testid=unlink-discord]').trigger('click');
    expect(auth.unlinkExternal).not.toHaveBeenCalled();
    await wrapper.find('[data-testid=unlink-confirm-discord]').trigger('click');
    await flushPromises();

    expect(auth.unlinkExternal).toHaveBeenCalledWith('discord');
    expect(auth.fetchExternalLinks).toHaveBeenCalledTimes(2);
  });

  it('says why the last login method cannot be unlinked', async () => {
    const { wrapper, auth } = await mountSettings(withDiscord);
    auth.unlinkExternal = vi.fn().mockRejectedValue(new ApiError(409, { error: 'lastLoginMethod' }));

    await wrapper.find('[data-testid=unlink-discord]').trigger('click');
    await wrapper.find('[data-testid=unlink-confirm-discord]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid=linked-error]').text()).toContain('only way to log in');
  });

  it('sets a first password without asking for a current one', async () => {
    const { wrapper, auth } = await mountSettings(withDiscord);

    expect(wrapper.find('#linked-current-password').exists()).toBe(false);
    await wrapper.find('#linked-new-password').setValue('hunter22!');
    await wrapper.find('.password-form').trigger('submit.prevent');
    await flushPromises();

    expect(auth.setPassword).toHaveBeenCalledWith('hunter22!', undefined);
    expect(wrapper.find('[data-testid=password-saved]').exists()).toBe(true);
  });

  it('asks for the current password to change an existing one', async () => {
    const { wrapper, auth } = await mountSettings({ ...withDiscord, hasPassword: true });

    await wrapper.find('#linked-current-password').setValue('old-pass-1');
    await wrapper.find('#linked-new-password').setValue('new-pass-22');
    await wrapper.find('.password-form').trigger('submit.prevent');
    await flushPromises();

    expect(auth.setPassword).toHaveBeenCalledWith('new-pass-22', 'old-pass-1');
  });

  it('shows the error when the list cannot be loaded', async () => {
    const { wrapper } = await mountSettings(new ApiError(0, undefined));

    expect(wrapper.find('[data-testid=linked-error]').text()).toContain('No connection');
    expect(wrapper.find('.password-form').exists()).toBe(false);
  });
});
