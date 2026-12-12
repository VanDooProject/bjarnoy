import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { i18n } from '../i18n';
import { LOGIN_SLOW_MS, useLoginFlowStore } from './loginFlow';
import { AuthNetworkError, useAuthStore } from './auth';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup() {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  auth.login = vi.fn().mockResolvedValue(null);
  return { auth, flow: useLoginFlowStore() };
}

const t = (key: string) => i18n.global.t(key);

describe('loginFlow store', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stays busy through the login and the whole restore, idle only after done', async () => {
    const { flow } = setup();
    const restore = deferred();
    const done = vi.fn().mockResolvedValue(undefined);

    const p = flow.submit('ragnar', 'pw', { restore: () => restore.promise, done });
    expect(flow.phase).toBe('auth');
    await vi.waitFor(() => expect(flow.phase).toBe('restore'));
    expect(done).not.toHaveBeenCalled();

    restore.resolve();
    await p;
    expect(done).toHaveBeenCalledOnce();
    expect(flow.phase).toBe('idle');
  });

  it('ignores a second submit while busy', async () => {
    const { auth, flow } = setup();
    const restore = deferred();
    const p = flow.submit('ragnar', 'pw', { restore: () => restore.promise, done: async () => {} });
    await flow.submit('ragnar', 'pw', { restore: async () => {}, done: async () => {} });
    await vi.waitFor(() => expect(flow.phase).toBe('restore'));
    await flow.submit('ragnar', 'pw', { restore: async () => {}, done: async () => {} });
    expect(auth.login).toHaveBeenCalledTimes(1);
    restore.resolve();
    await p;
  });

  it('keeps a failing restore visible without an unhandled rejection and stays busy', async () => {
    const { flow } = setup();
    const boom = new Error('boom');
    const done = vi.fn();
    await flow.submit('ragnar', 'pw', {
      restore: () => Promise.reject(boom),
      done,
    });
    expect(flow.restoreError).toBe(boom);
    expect(flow.phase).toBe('restore');
    expect(done).not.toHaveBeenCalled();
  });

  it('retryRestore re-runs restore and done without logging in again', async () => {
    const { auth, flow } = setup();
    const restore = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const done = vi.fn().mockResolvedValue(undefined);
    await flow.submit('ragnar', 'pw', { restore, done });

    await flow.retryRestore();

    expect(restore).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledOnce();
    expect(auth.login).toHaveBeenCalledTimes(1);
    expect(flow.restoreError).toBeNull();
    expect(flow.phase).toBe('idle');
  });

  it.each([
    ['403', new ApiError(403, undefined), 'login.errors.banned', false],
    ['401', new ApiError(401, undefined), 'login.errors.invalidCredentials', true],
    ['timeout', new DOMException('t', 'TimeoutError'), 'login.errors.timeout', false],
    ['abort', new DOMException('a', 'AbortError'), 'login.errors.timeout', false],
    ['network', new AuthNetworkError(new TypeError('Failed to fetch')), 'login.errors.network', false],
    ['unknown', new TypeError('bug in our code'), 'login.errors.generic', false],
    ['500', new ApiError(500, undefined), 'login.errors.generic', false],
  ])('maps a %s login failure to its message', async (_name, err, key, rejected) => {
    const { auth, flow } = setup();
    auth.login = vi.fn().mockRejectedValue(err);
    const restore = vi.fn();

    await flow.submit('ragnar', 'pw', { restore, done: async () => {} });

    expect(flow.error).toBe(t(key));
    expect(flow.credentialsRejected).toBe(rejected);
    expect(flow.phase).toBe('idle');
    expect(restore).not.toHaveBeenCalled();
  });

  it('flips slow after 3 s in a phase and resets on phase change and finish', async () => {
    vi.useFakeTimers();
    const { auth, flow } = setup();
    const login = deferred();
    auth.login = vi.fn(async () => {
      await login.promise;
      return null;
    });
    const restore = deferred();

    const p = flow.submit('ragnar', 'pw', { restore: () => restore.promise, done: async () => {} });
    expect(flow.slow).toBe(false);
    await vi.advanceTimersByTimeAsync(LOGIN_SLOW_MS);
    expect(flow.slow).toBe(true);

    login.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(flow.phase).toBe('restore');
    expect(flow.slow).toBe(false);

    await vi.advanceTimersByTimeAsync(LOGIN_SLOW_MS);
    expect(flow.slow).toBe(true);

    restore.resolve();
    await p;
    expect(flow.slow).toBe(false);
    await vi.advanceTimersByTimeAsync(LOGIN_SLOW_MS * 2);
    expect(flow.slow).toBe(false);
  });

  it('clears slow when the restore fails and restarts the timer on retry', async () => {
    vi.useFakeTimers();
    const { flow } = setup();
    const restore = vi.fn().mockRejectedValueOnce(new Error('boom')).mockReturnValue(new Promise(() => {}));
    await flow.submit('ragnar', 'pw', { restore, done: async () => {} });
    await vi.advanceTimersByTimeAsync(LOGIN_SLOW_MS);
    expect(flow.slow).toBe(false);

    void flow.retryRestore();
    await vi.advanceTimersByTimeAsync(LOGIN_SLOW_MS);
    expect(flow.slow).toBe(true);
  });
  describe('finishSignIn (the session is already applied, as after an external login)', () => {
    it('runs restore and done without a credentials step, naming the account for the restore progress', async () => {
      const { flow, auth } = setup();
      const order: string[] = [];

      await flow.finishSignIn(
        { restore: async () => void order.push('restore'), done: async () => void order.push('done') },
        'ragnar',
      );

      expect(auth.login).not.toHaveBeenCalled();
      expect(order).toEqual(['restore', 'done']);
      expect(flow.accountName).toBe('ragnar');
      expect(flow.phase).toBe('idle');
    });

    it('keeps a failed restore retryable, like after a password login', async () => {
      const { flow } = setup();
      const restore = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
      const done = vi.fn().mockResolvedValue(undefined);

      await flow.finishSignIn({ restore, done }, 'ragnar');
      expect(flow.phase).toBe('restore');
      expect(flow.restoreError).not.toBeNull();
      expect(done).not.toHaveBeenCalled();

      await flow.retryRestore();
      expect(restore).toHaveBeenCalledTimes(2);
      expect(done).toHaveBeenCalledOnce();
      expect(flow.phase).toBe('idle');
    });
  });

  describe('two-factor second step', () => {
    const steps = () => ({ restore: vi.fn().mockResolvedValue(undefined), done: vi.fn().mockResolvedValue(undefined) });

    it('stops at the code step when the account asks for a code, and finishes the sign-in after it', async () => {
      const { auth, flow } = setup();
      auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
      auth.loginTwoFactor = vi.fn().mockResolvedValue(undefined);
      const next = steps();

      await flow.submit('ragnar', 'pw', next);

      expect(flow.challenge).toBe('ch-1');
      expect(flow.phase).toBe('idle');
      expect(next.restore).not.toHaveBeenCalled();

      await flow.submitCode('123456');

      expect(auth.loginTwoFactor).toHaveBeenCalledWith('ch-1', '123456');
      expect(next.restore).toHaveBeenCalledOnce();
      expect(next.done).toHaveBeenCalledOnce();
      expect(flow.challenge).toBeNull();
      expect(flow.phase).toBe('idle');
    });

    it('keeps the code step on a wrong code and says so', async () => {
      const { auth, flow } = setup();
      auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
      auth.loginTwoFactor = vi.fn().mockRejectedValue(new ApiError(401, { error: 'invalidCode' }));
      const next = steps();
      await flow.submit('ragnar', 'pw', next);

      await flow.submitCode('000000');

      expect(flow.error).toBe(t('twoFactor.login.errors.invalidCode'));
      expect(flow.challenge).toBe('ch-1');
      expect(flow.phase).toBe('idle');
      expect(next.restore).not.toHaveBeenCalled();
    });

    it('falls back to the password step when the server no longer takes the challenge', async () => {
      const { auth, flow } = setup();
      auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
      auth.loginTwoFactor = vi.fn().mockRejectedValue(new ApiError(401, { error: 'invalidChallenge' }));
      await flow.submit('ragnar', 'pw', steps());

      await flow.submitCode('123456');

      expect(flow.error).toBe(t('twoFactor.login.errors.invalidChallenge'));
      expect(flow.challenge).toBeNull();
    });

    it('reports too many attempts', async () => {
      const { auth, flow } = setup();
      auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
      auth.loginTwoFactor = vi.fn().mockRejectedValue(new ApiError(429, { error: 'tooManyAttempts' }));
      await flow.submit('ragnar', 'pw', steps());

      await flow.submitCode('123456');

      expect(flow.error).toBe(t('twoFactor.login.errors.tooManyAttempts'));
    });

    it('goes back to the password and ignores a code without a challenge', async () => {
      const { auth, flow } = setup();
      auth.login = vi.fn().mockResolvedValue({ challenge: 'ch-1' });
      auth.loginTwoFactor = vi.fn();
      await flow.submit('ragnar', 'pw', steps());

      flow.backToPassword();
      await flow.submitCode('123456');

      expect(flow.challenge).toBeNull();
      expect(auth.loginTwoFactor).not.toHaveBeenCalled();
    });
  });
});
