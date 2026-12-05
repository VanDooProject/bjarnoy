// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TwoFactorSettings from './TwoFactorSettings.vue';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import enTwoFactor from '../../i18n/locales/en/twoFactor.json';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));

const setupResponse = { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Bjarn%C3%B8y:ragnar?secret=JBSWY3DPEHPK3PXP' };
const codes = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];

async function mountSettings(opts: { enabled?: boolean; hasPassword?: boolean; left?: number } = {}) {
  const auth = useAuthStore();
  auth.fetchTwoFactorStatus = vi.fn().mockResolvedValue({ enabled: opts.enabled ?? false, recoveryCodesLeft: opts.left ?? 0 });
  auth.fetchExternalLinks = vi.fn().mockResolvedValue({ hasPassword: opts.hasPassword ?? true, links: [] });
  auth.setupTwoFactor = vi.fn().mockResolvedValue(setupResponse);
  auth.enableTwoFactor = vi.fn().mockResolvedValue({ recoveryCodes: codes });
  auth.disableTwoFactor = vi.fn().mockResolvedValue(undefined);
  auth.regenerateRecoveryCodes = vi.fn().mockResolvedValue({ recoveryCodes: codes });
  const wrapper = mount(TwoFactorSettings, { global: { plugins: [createTestI18n({ twoFactor: enTwoFactor })] } });
  await flushPromises();
  return { wrapper, auth };
}

const tid = (id: string) => `[data-testid=${id}]`;

describe('TwoFactorSettings', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('walks through setup: password, QR code and key, code, recovery codes, saved', async () => {
    const { wrapper, auth } = await mountSettings({ enabled: false, hasPassword: true });
    expect(wrapper.find(tid('two-factor-status')).text()).toBe('Two-factor authentication is off.');

    await wrapper.find(tid('two-factor-enable')).trigger('click');
    expect(auth.setupTwoFactor).not.toHaveBeenCalled();
    await wrapper.find(tid('two-factor-password')).setValue('correct-horse');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.setupTwoFactor).toHaveBeenCalledWith('correct-horse');
    expect(wrapper.find('img.qr').attributes('src')).toBe('data:image/png;base64,QR');
    expect(wrapper.find(tid('two-factor-secret')).text()).toBe(setupResponse.secret);
    const codeInput = wrapper.find(tid('two-factor-code'));
    expect(codeInput.attributes('autocomplete')).toBe('one-time-code');
    expect(codeInput.attributes('inputmode')).toBe('numeric');
    // Room for a pasted "123 456".
    expect(codeInput.attributes('maxlength')).toBe('8');
    expect(wrapper.find(tid('two-factor-secret')).attributes('aria-labelledby')).toBe('two-factor-secret-label');
    expect(wrapper.find('#two-factor-secret-label').exists()).toBe(true);

    await codeInput.setValue('123456');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.enableTwoFactor).toHaveBeenCalledWith('123456');
    expect(wrapper.find(tid('two-factor-recovery')).text()).toContain('AAAAA-BBBBB');
    // Still on the codes until confirmed: nothing else offered, the status is not shown.
    expect(wrapper.find(tid('two-factor-status')).exists()).toBe(false);

    (auth.fetchTwoFactorStatus as ReturnType<typeof vi.fn>).mockResolvedValue({ enabled: true, recoveryCodesLeft: 10 });
    await wrapper.find(tid('two-factor-saved')).trigger('click');
    await flushPromises();

    expect(wrapper.find(tid('two-factor-recovery')).exists()).toBe(false);
    expect(wrapper.find(tid('two-factor-status')).text()).toBe('Two-factor authentication is on.');
    expect(wrapper.find(tid('two-factor-codes-left')).text()).toBe('Recovery codes left: 10');
  });

  it('asks for no password when the account has none', async () => {
    const { wrapper, auth } = await mountSettings({ enabled: false, hasPassword: false });

    await wrapper.find(tid('two-factor-enable')).trigger('click');
    await flushPromises();

    expect(auth.setupTwoFactor).toHaveBeenCalledWith(undefined);
    expect(wrapper.find(tid('two-factor-password')).exists()).toBe(false);
    expect(wrapper.find(tid('two-factor-secret')).exists()).toBe(true);
  });

  it('shows a wrong password and a wrong code, and stays where it is', async () => {
    const { wrapper, auth } = await mountSettings({ enabled: false, hasPassword: true });
    auth.setupTwoFactor = vi.fn().mockRejectedValueOnce(new ApiError(400, { error: 'invalidPassword' })).mockResolvedValue(setupResponse);

    await wrapper.find(tid('two-factor-enable')).trigger('click');
    await wrapper.find(tid('two-factor-password')).setValue('nope');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find(tid('two-factor-error')).text()).toBe('The password is wrong.');
    expect(wrapper.find(tid('two-factor-password')).exists()).toBe(true);

    await wrapper.find('form').trigger('submit');
    await flushPromises();
    auth.enableTwoFactor = vi.fn().mockRejectedValue(new ApiError(400, { error: 'invalidCode' }));
    await wrapper.find(tid('two-factor-code')).setValue('000000');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find(tid('two-factor-error')).text()).toBe('That code is wrong.');
    expect(wrapper.find(tid('two-factor-recovery')).exists()).toBe(false);
  });

  it('turns two-factor off with a code', async () => {
    const { wrapper, auth } = await mountSettings({ enabled: true, left: 7 });
    expect(wrapper.find(tid('two-factor-codes-left')).text()).toBe('Recovery codes left: 7');

    await wrapper.find(tid('two-factor-disable')).trigger('click');
    await wrapper.find(tid('two-factor-manage-code')).setValue('123456');
    (auth.fetchTwoFactorStatus as ReturnType<typeof vi.fn>).mockResolvedValue({ enabled: false, recoveryCodesLeft: 0 });
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.disableTwoFactor).toHaveBeenCalledWith('123456');
    expect(wrapper.find(tid('two-factor-status')).text()).toBe('Two-factor authentication is off.');
  });

  it('replaces the recovery codes with a code and shows the new ones once', async () => {
    const { wrapper, auth } = await mountSettings({ enabled: true, left: 3 });

    await wrapper.find(tid('two-factor-regenerate')).trigger('click');
    await wrapper.find(tid('two-factor-manage-code')).setValue('ABCDE-FGHIJ');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.regenerateRecoveryCodes).toHaveBeenCalledWith('ABCDE-FGHIJ');
    expect(wrapper.find(tid('two-factor-recovery')).text()).toContain('CCCCC-DDDDD');
  });

  it('copies the recovery codes', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { wrapper } = await mountSettings({ enabled: false, hasPassword: false });
    await wrapper.find(tid('two-factor-enable')).trigger('click');
    await flushPromises();
    await wrapper.find(tid('two-factor-code')).setValue('123456');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    await wrapper.find(tid('two-factor-copy')).trigger('click');

    expect(writeText).toHaveBeenCalledWith('AAAAA-BBBBB\nCCCCC-DDDDD');
    vi.unstubAllGlobals();
  });
});
