<script setup lang="ts">
// Where the provider's callback lands: `/auth/external/done?code=…` or `?error=…`. itch.io has no code exchange: its
// access token arrives in the URL fragment (`#access_token=…&state=…`), is posted to the API and answered with the
// same code. A code is traded for the result of
// the login: `signedIn` (the session is applied like a password login, then the shared login ending runs: realm restore
// and navigation), `nameRequired` (a first login: choose the account's username, then complete again with it) or
// `linked` (a settings link finished). itch.io's token cannot be bound to this game, so a known itch identity first
// gets `secondFactorRequired`: the account's password or an authenticator/recovery code confirms it; a new itch
// identity sets a password with its name.
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ApiError, isTransientFailure } from '../api/client';
import { useAuthStore } from '../stores/auth';
import { useLoginFlowStore } from '../stores/loginFlow';
import { useLoginForm } from '../composables/useLoginForm';
import { useLoginRestoreOverlay } from '../composables/useLoginRestoreOverlay';
import { useUnsavedInput } from '../composables/useUnsavedInput';
import { settingsLocation } from '../lib/modalRoute';
import { externalErrorKey } from '../lib/externalLoginErrors';
import { clearExternalNonce, readExternalOrigin } from '../lib/externalNonce';
import { localPath } from '../lib/externalReturnUrl';
import type { ExternalProviderInfo, ExternalSecondFactorInput, ExternalSecondFactorMethod } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import LocaleSwitcher from '../components/LocaleSwitcher.vue';
import UserNameField from '../components/auth/UserNameField.vue';
import TwoFactorCodeField from '../components/auth/TwoFactorCodeField.vue';
import AuthPrimaryButton from '../components/auth/AuthPrimaryButton.vue';
import MapStatusOverlay from '../components/map/MapStatusOverlay.vue';

/** The one provider without a code exchange; its authorize URL asks for `response_type=token`. */
const TOKEN_FLOW_PROVIDER = 'itch';

const auth = useAuthStore();
const flow = useLoginFlowStore();
const router = useRouter();
const route = useRoute();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const { loginSteps } = useLoginForm();
const overlay = useLoginRestoreOverlay();

// Read once: the query is stripped from the address bar right away, and the flow's end clears the stored origin.
const origin = readExternalOrigin();
// The fragment is read from the address bar, not `route.hash` (which the router has decoded).
const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
const fragmentToken = fragment.get('access_token');
const fragmentState = fragment.get('state');
const tokenFlow = Boolean(fragmentToken && fragmentState);
const code = ref(typeof route.query.code === 'string' ? route.query.code : null);
const rawCallbackError = typeof route.query.error === 'string' ? route.query.error : fragment.get('error');
// The OAuth `access_denied` is the player saying no.
const callbackError = rawCallbackError === 'access_denied' ? 'cancelled' : rawCallbackError;

const step = ref<'working' | 'name' | 'secondFactor' | 'failed'>(code.value || tokenFlow ? 'working' : 'failed');
const error = ref<string | null>(code.value || tokenFlow ? null : t(externalErrorKey(callbackError ?? '')));
const retryable = ref(false);
const providers = ref<ExternalProviderInfo[]>([]);
const provider = ref<string>('');
const suggestedName = ref('');
const userName = ref('');
const passwordRequired = ref(false);
const namePassword = ref('');
const methods = ref<ExternalSecondFactorMethod[]>([]);
const secondMode = ref<'password' | 'code'>('password');
const secondPassword = ref('');
const secondCode = ref('');
const recovery = ref(false);
const codeField = ref<InstanceType<typeof TwoFactorCodeField> | null>(null);
const submitting = ref(false);
useUnsavedInput(() => step.value === 'name' && userName.value !== suggestedName.value);

const providerName = computed(() => providers.value.find((p) => p.id === provider.value)?.name ?? provider.value);
const secondFactorHint = computed(() =>
  t(
    methods.value.length > 1
      ? 'externalLogin.done.secondFactor.hintBoth'
      : methods.value[0] === 'totp'
        ? 'externalLogin.done.secondFactor.hintCode'
        : 'externalLogin.done.secondFactor.hintPassword',
    { provider: providerName.value },
  ),
);

/** Failures after which the player corrects the input on the step they are on; the completion code stays usable. */
const CORRECTABLE = ['userNameTaken', 'invalidUserName', 'invalidPassword', 'invalidSecondFactor', 'tooManyAttempts'];

async function complete(name?: string, input?: ExternalSecondFactorInput) {
  if (!code.value || submitting.value) return;
  const trimmed = name?.trim();
  if (trimmed !== undefined && (trimmed.length < 3 || trimmed.length > 50)) {
    error.value = t('externalLogin.errors.invalidUserName');
    return;
  }
  submitting.value = true;
  error.value = null;
  retryable.value = false;
  try {
    const result = await (input ? auth.completeExternal(code.value, trimmed, input) : auth.completeExternal(code.value, trimmed));
    if (result.status === 'nameRequired') {
      provider.value = result.provider;
      suggestedName.value = result.suggestedUserName;
      passwordRequired.value = result.passwordRequired === true;
      if (userName.value === '') userName.value = result.suggestedUserName;
      step.value = 'name';
    } else if (result.status === 'secondFactorRequired') {
      provider.value = result.provider;
      methods.value = result.methods;
      if (step.value !== 'secondFactor') secondMode.value = result.methods.includes('password') ? 'password' : 'code';
      step.value = 'secondFactor';
    } else if (result.status === 'linked') {
      await router.replace(settingsLocation(router));
    } else {
      // Where the login was started from: a linked world is joined, anything else is a path inside the app. A login
      // started on the landing page's returning-login panel ends like that panel's own (`origin.gate`).
      const returnPath = localPath(result.returnUrl);
      const resolved = router.resolve(returnPath);
      const worldId = typeof resolved.query.worldId === 'string' ? resolved.query.worldId : null;
      const gate = worldId === null && origin?.gate === true;
      await flow.finishSignIn(loginSteps({ worldId, redirect: returnPath, gate }), result.auth.user.userName);
    }
  } catch (err) {
    // A taken or invalid name, a short password or a wrong second factor leaves the code valid: stay on the step and
    // let the player correct it (a code burned by too many wrong inputs answers `invalidCode` and ends the flow).
    const problem = err instanceof ApiError ? err.problem?.error : undefined;
    const correctable = problem !== undefined && CORRECTABLE.includes(problem);
    error.value = t(externalErrorKey(err));
    retryable.value = isTransientFailure(err);
    const onInputStep = step.value === 'name' || step.value === 'secondFactor';
    if (step.value === 'secondFactor' && problem === 'invalidSecondFactor') {
      secondPassword.value = '';
      secondCode.value = '';
    }
    // A failure of the connection or the server leaves the step as it is, with what was typed: pressing Continue
    // again sends it with the same code.
    if (!(onInputStep && (correctable || retryable.value))) step.value = 'failed';
  } finally {
    submitting.value = false;
  }
}

function submitName() {
  if (passwordRequired.value && (namePassword.value.length < 8 || namePassword.value.length > 200)) {
    error.value = t('externalLogin.errors.invalidPassword');
    return;
  }
  void complete(userName.value, passwordRequired.value ? { password: namePassword.value } : undefined);
}

function confirmSecondFactor() {
  void complete(undefined, secondMode.value === 'code' ? { totpCode: secondCode.value } : { password: secondPassword.value });
}

function switchMethod() {
  secondMode.value = secondMode.value === 'password' ? 'code' : 'password';
  recovery.value = false;
  error.value = null;
  if (secondMode.value === 'code') void nextTick(() => codeField.value?.focus());
}

function switchRecovery() {
  recovery.value = !recovery.value;
  secondCode.value = '';
  error.value = null;
  void nextTick(() => codeField.value?.focus());
}

/** Back to the screen the flow started from; /register when it is not known. */
function cancelInputStep() {
  clearExternalNonce();
  void router.replace(origin ? localPath(origin.from) : '/register');
}

onMounted(async () => {
  // The code and the token are single-use secrets: don't keep them in the address bar or the history.
  void router.replace({ path: route.path });
  if (tokenFlow) {
    try {
      code.value = await auth.exchangeExternalToken(TOKEN_FLOW_PROVIDER, fragmentToken!, fragmentState!);
    } catch (err) {
      // Nothing to retry: the token is gone from the address bar and the state is spent.
      error.value = t(externalErrorKey(err));
      step.value = 'failed';
      return;
    }
  }
  if (!code.value) {
    // A callback error ends the flow: the browser nonce of its start is of no use any more.
    clearExternalNonce();
    return;
  }
  void auth.externalProviders().then((list) => (providers.value = list));
  await complete();
});
</script>

<template>
  <div class="done">
    <header class="topbar">
      <span class="brand">{{ t('login.brand') }}</span>
      <LocaleSwitcher />
    </header>
    <main class="body" data-testid="external-done">
      <p v-if="step === 'working'" class="status" role="status">{{ t('externalLogin.done.working') }}</p>
      <template v-else-if="step === 'name'">
        <h1>{{ t('externalLogin.done.nameTitle') }}</h1>
        <p class="hint">{{ t('externalLogin.done.nameHint', { provider: providerName }) }}</p>
        <form class="form" @submit.prevent="submitName">
          <UserNameField id="externalUserName" v-model="userName" />
          <template v-if="passwordRequired">
            <p class="hint">{{ t('externalLogin.done.passwordHint', { provider: providerName }) }}</p>
            <label for="externalNewPassword">{{ t('register.passwordLabel') }}</label>
            <input
              id="externalNewPassword"
              v-model="namePassword"
              type="password"
              autocomplete="new-password"
              minlength="8"
              maxlength="200"
              required
              data-testid="external-done-new-password"
            />
          </template>
          <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
          <AuthPrimaryButton class="submit" type="submit" :disabled="submitting" data-testid="external-done-name-submit">
            {{ submitting ? t('externalLogin.done.nameSubmitting') : t('externalLogin.done.nameSubmit') }}
          </AuthPrimaryButton>
        </form>
        <button class="back" type="button" data-testid="external-done-cancel" @click="cancelInputStep">
          {{ t('externalLogin.done.cancel') }}
        </button>
      </template>
      <template v-else-if="step === 'secondFactor'">
        <h1>{{ t('externalLogin.done.secondFactor.title') }}</h1>
        <p class="hint">{{ secondFactorHint }}</p>
        <form class="form" @submit.prevent="confirmSecondFactor">
          <template v-if="secondMode === 'password'">
            <label for="externalSecondPassword">{{ t('login.passwordLabel') }}</label>
            <input
              id="externalSecondPassword"
              v-model="secondPassword"
              type="password"
              autocomplete="current-password"
              maxlength="200"
              required
              :aria-invalid="!!error || undefined"
              data-testid="external-done-password"
            />
          </template>
          <TwoFactorCodeField
            v-else
            id="externalSecondCode"
            ref="codeField"
            v-model="secondCode"
            :recovery="recovery"
            :invalid="!!error"
            testid="external-done-code"
          />
          <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
          <AuthPrimaryButton class="submit" type="submit" :disabled="submitting" data-testid="external-done-second-submit">
            {{ submitting ? t('login.checking') : t('login.submit') }}
          </AuthPrimaryButton>
        </form>
        <button v-if="secondMode === 'code'" class="back" type="button" data-testid="external-done-recovery-switch" @click="switchRecovery">
          {{ recovery ? t('twoFactor.login.useCode') : t('twoFactor.login.useRecovery') }}
        </button>
        <button v-if="methods.length > 1" class="back" type="button" data-testid="external-done-method-switch" @click="switchMethod">
          {{ secondMode === 'password' ? t('externalLogin.done.secondFactor.useCode') : t('externalLogin.done.secondFactor.usePassword') }}
        </button>
        <button class="back" type="button" data-testid="external-done-cancel" @click="cancelInputStep">
          {{ t('externalLogin.done.cancel') }}
        </button>
      </template>
      <template v-else>
        <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
        <button v-if="retryable" class="back" type="button" data-testid="external-done-retry" @click="complete()">
          {{ t('externalLogin.done.retry') }}
        </button>
        <!-- A signed-in player got here from settings (a failed link): back there, never to the login. -->
        <button v-if="auth.isAuthenticated" class="back" type="button" data-testid="external-done-back" @click="router.replace(settingsLocation(router))">
          {{ t('externalLogin.done.backToSettings') }}
        </button>
        <button v-else class="back" type="button" data-testid="external-done-back" @click="router.replace('/login')">
          {{ t('externalLogin.done.back') }}
        </button>
      </template>
    </main>
    <MapStatusOverlay
      :step="overlay.step.value"
      :error="overlay.error.value"
      :error-title="overlay.errorTitle.value"
      @retry="overlay.retry"
    />
  </div>
</template>

<style scoped>
.done {
  position: relative;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: auto;
  background: var(--shell);
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 28px;
}
.brand {
  font-weight: 600;
  font-size: 20px;
  color: var(--text);
}
.body {
  max-width: 40ch;
  margin: 0 auto;
  padding: 24px 28px 60px;
  color: var(--text);
}
.status,
.hint {
  color: var(--muted);
  font-size: 13px;
  margin: 8px 0 0;
}
.form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 20px;
}
label {
  font-size: 13px;
  color: var(--muted);
  margin-top: 8px;
}
input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 10px 12px;
  color: var(--text);
  font: inherit;
}
input[aria-invalid='true'] {
  border-color: var(--rival);
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 4px 0 0;
}
.submit {
  margin-top: 16px;
}
.back {
  display: block;
  margin-top: 12px;
  background: none;
  border: none;
  color: var(--gold);
  cursor: pointer;
  padding: 0;
  font: inherit;
}
@media (max-width: 768px), (max-height: 500px) {
  .back {
    min-height: 44px;
    display: flex;
    align-items: center;
  }
}
</style>
