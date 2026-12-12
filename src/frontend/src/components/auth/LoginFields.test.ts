// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginFields from './LoginFields.vue';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { useLoginFlowStore } from '../../stores/loginFlow';
import { createTestI18n } from '../../test/i18n';
import enLogin from '../../i18n/locales/en/login.json';
import enTwoFactor from '../../i18n/locales/en/twoFactor.json';

const steps = () => ({ restore: vi.fn().mockResolvedValue(undefined), done: vi.fn().mockResolvedValue(undefined) });

function mountFields() {
  const auth = useAuthStore();
  const flow = useLoginFlowStore();
  const onSubmit = vi.fn();
  const wrapper = mount(LoginFields, {
    props: { userName: 'ragnar', password: 'pw', userNameId: 'u', passwordId: 'p', codeTestid: 'code', onSubmit },
    global: { plugins: [createTestI18n({ login: enLogin, twoFactor: enTwoFactor })] },
  });
  return { auth, flow, wrapper, onSubmit };
}

async function toCodeStep() {
  const ctx = mountFields();
  ctx.auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
  ctx.auth.loginTwoFactor = vi.fn().mockResolvedValue(undefined);
  const next = steps();
  await ctx.flow.submit('ragnar', 'pw', next);
  await flushPromises();
  return { ...ctx, next };
}

describe('LoginFields two-factor step', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('shows the password fields until the login asks for a code', async () => {
    const { wrapper } = mountFields();

    expect(wrapper.find('#p').exists()).toBe(true);
    expect(wrapper.find('[data-testid=code]').exists()).toBe(false);
  });

  it('swaps in a numeric one-time-code field with a recovery switch and a way back', async () => {
    const { wrapper } = await toCodeStep();

    expect(wrapper.find('#p').exists()).toBe(false);
    const code = wrapper.find('[data-testid=code]');
    expect(code.attributes('autocomplete')).toBe('one-time-code');
    expect(code.attributes('inputmode')).toBe('numeric');
    // Room for a pasted "123 456".
    expect(code.attributes('maxlength')).toBe('8');
    expect(wrapper.find('[data-testid=two-factor-switch]').text()).toBe('Use a recovery code');
    expect(wrapper.find('[data-testid=two-factor-back]').exists()).toBe(true);
  });

  it('submits the code through the flow and finishes the sign-in', async () => {
    const { wrapper, auth, next, onSubmit } = await toCodeStep();

    await wrapper.find('[data-testid=code]').setValue('123456');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.loginTwoFactor).toHaveBeenCalledWith('ch-1', '123456');
    expect(next.restore).toHaveBeenCalledOnce();
    expect(next.done).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('switches to a recovery code, which takes text and no digit hints', async () => {
    const { wrapper, auth } = await toCodeStep();

    await wrapper.find('[data-testid=two-factor-switch]').trigger('click');
    const code = wrapper.find('[data-testid=code]');
    expect(code.attributes('inputmode')).toBeUndefined();
    expect(wrapper.find('[data-testid=two-factor-switch]').text()).toBe('Use an authenticator code');

    await code.setValue('ABCDE-FGHIJ');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(auth.loginTwoFactor).toHaveBeenCalledWith('ch-1', 'ABCDE-FGHIJ');
  });

  it('shows a wrong code and stays on the step', async () => {
    const { wrapper, auth } = await toCodeStep();
    auth.loginTwoFactor = vi.fn().mockRejectedValue(new ApiError(401, { error: 'invalidCode' }));

    await wrapper.find('[data-testid=code]').setValue('000000');
    await wrapper.find('form').trigger('submit');
    await flushPromises();

    expect(wrapper.find('.error').text()).toBe('That code is wrong.');
    expect(wrapper.find('[data-testid=code]').exists()).toBe(true);
  });

  it('goes back to the password form', async () => {
    const { wrapper } = await toCodeStep();

    await wrapper.find('[data-testid=two-factor-back]').trigger('click');

    expect(wrapper.find('#p').exists()).toBe(true);
    expect(wrapper.find('[data-testid=code]').exists()).toBe(false);
  });
});
