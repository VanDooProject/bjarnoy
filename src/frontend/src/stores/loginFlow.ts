// State of one login attempt, from the credentials POST through the realm
// restore that follows it. It lives in a store (not in the form component)
// because the landing gate panel unmounts the moment `auth.isAuthenticated`
// flips, while the restore is still running: the progress and any restore
// error have to survive that, and a second submit must stay blocked until the
// whole flow is done. LoginView.vue and ReturningLoginPanel.vue both drive it
// through useLoginForm; an external login (ExternalDoneView.vue) joins at `finishSignIn`.
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import { ApiError } from '../api/client';
import { AuthNetworkError, useAuthStore } from './auth';
import { i18n } from '../i18n';

export type LoginPhase = 'idle' | 'auth' | 'restore';

// After this long in one phase the UI says the server is slow.
export const LOGIN_SLOW_MS = 3000;

export interface LoginSteps {
  /** Runs after a successful login (restores the account's realm). */
  restore: () => Promise<void>;
  /** Runs once the restore worked (navigation); the flow is busy until it finished. */
  done: () => Promise<void>;
}

export const useLoginFlowStore = defineStore('loginFlow', () => {
  const auth = useAuthStore();
  const t = (key: string) => i18n.global.t(key);

  const phase = ref<LoginPhase>('idle');
  const slow = ref(false);
  const error = ref<string | null>(null);
  const credentialsRejected = ref(false);
  const restoreError = shallowRef<unknown>(null);
  // Set once a restore found no realm of this account; bound to the world it
  // was found for so it can't leak into another world or screen.
  const noRealm = ref<{ worldId: string; worldName: string } | null>(null);
  const accountName = ref<string | null>(null);
  // Set once the password checked out but the account wants a code too: the form then shows the code step (see
  // LoginFields.vue) until `submitCode` finishes the login or `backToPassword` drops the challenge.
  const challenge = ref<string | null>(null);

  // Not state: a pending timer and the callbacks `retryRestore` re-runs.
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let steps: LoginSteps | null = null;
  let codeSteps: LoginSteps | null = null;

  function clearSlowTimer() {
    if (slowTimer !== undefined) {
      clearTimeout(slowTimer);
      slowTimer = undefined;
    }
  }

  function setPhase(next: LoginPhase) {
    clearSlowTimer();
    slow.value = false;
    phase.value = next;
    if (next !== 'idle') {
      slowTimer = setTimeout(() => {
        slow.value = true;
      }, LOGIN_SLOW_MS);
    }
  }

  function messageFor(err: unknown): string {
    if (err instanceof ApiError && err.status === 403) return t('login.errors.banned');
    if (err instanceof ApiError && err.status === 401) return t('login.errors.invalidCredentials');
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return t('login.errors.timeout');
    }
    if (err instanceof AuthNetworkError) return t('login.errors.network');
    console.error('login failed', err);
    return t('login.errors.generic');
  }

  async function runRestore() {
    if (!steps) return;
    restoreError.value = null;
    try {
      await steps.restore();
      await steps.done();
    } catch (err) {
      console.error('login restore failed', err);
      restoreError.value = err;
      // Nothing is "still trying" once the error is showing.
      clearSlowTimer();
      slow.value = false;
      return;
    }
    steps = null;
    setPhase('idle');
  }

  async function submit(userName: string, password: string, next: LoginSteps): Promise<void> {
    if (phase.value !== 'idle') return;
    error.value = null;
    credentialsRejected.value = false;
    restoreError.value = null;
    noRealm.value = null;
    challenge.value = null;
    accountName.value = userName;
    setPhase('auth');
    try {
      const pending = await auth.login(userName, password);
      if (pending) {
        challenge.value = pending.challenge;
        codeSteps = next;
        setPhase('idle');
        return;
      }
    } catch (err) {
      error.value = messageFor(err);
      credentialsRejected.value = err instanceof ApiError && err.status === 401;
      setPhase('idle');
      return;
    }
    await finishSignIn(next);
  }

  function codeMessageFor(err: unknown): string {
    const code = err instanceof ApiError ? err.problem?.error : undefined;
    if (code === 'invalidCode') return t('twoFactor.login.errors.invalidCode');
    if (code === 'invalidChallenge') return t('twoFactor.login.errors.invalidChallenge');
    if (code === 'tooManyAttempts') return t('twoFactor.login.errors.tooManyAttempts');
    return messageFor(err);
  }

  /** The login's second step: the code (authenticator or recovery) for the challenge `submit` got. */
  async function submitCode(code: string): Promise<void> {
    if (phase.value !== 'idle' || challenge.value === null || codeSteps === null) return;
    const next = codeSteps;
    error.value = null;
    setPhase('auth');
    try {
      await auth.loginTwoFactor(challenge.value, code);
    } catch (err) {
      error.value = codeMessageFor(err);
      // A challenge the server no longer takes (expired, burned) sends the player back to the password.
      if (err instanceof ApiError && err.problem?.error === 'invalidChallenge') challenge.value = null;
      setPhase('idle');
      return;
    }
    challenge.value = null;
    codeSteps = null;
    await finishSignIn(next);
  }

  /** Leaves the code step for the password form; the challenge is dropped. */
  function backToPassword() {
    if (phase.value !== 'idle') return;
    challenge.value = null;
    codeSteps = null;
    error.value = null;
    credentialsRejected.value = false;
  }

  /**
   * The session is already applied (a password login just did, or an external login's completion): run the account's
   * realm restore and the navigation after it. The one ending of every login, so progress, a failed restore with its
   * retry and the no-realm notice behave the same wherever the login started.
   */
  async function finishSignIn(next: LoginSteps, name?: string): Promise<void> {
    if (name !== undefined) {
      accountName.value = name;
      noRealm.value = null;
    }
    restoreError.value = null;
    steps = next;
    setPhase('restore');
    await runRestore();
  }

  // Re-runs the realm restore only: the login itself already succeeded.
  async function retryRestore(): Promise<void> {
    if (phase.value !== 'restore' || restoreError.value === null) return;
    setPhase('restore');
    await runRestore();
  }

  function clearError() {
    error.value = null;
    credentialsRejected.value = false;
  }

  function reset() {
    clearSlowTimer();
    steps = null;
    codeSteps = null;
    challenge.value = null;
    phase.value = 'idle';
    slow.value = false;
    error.value = null;
    credentialsRejected.value = false;
    restoreError.value = null;
    noRealm.value = null;
    accountName.value = null;
  }

  return {
    phase,
    slow,
    error,
    credentialsRejected,
    restoreError,
    noRealm,
    accountName,
    challenge,
    submit,
    submitCode,
    backToPassword,
    finishSignIn,
    retryRestore,
    clearError,
    reset,
  };
});
