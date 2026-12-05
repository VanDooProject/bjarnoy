<script setup lang="ts">
// Where the provider's callback lands: `/auth/external/done?code=…` or `?error=…`. itch.io has no code exchange: its
// access token arrives in the URL fragment (`#access_token=…&state=…`), is posted to the API and answered with the
// same code. A code is traded for the result of
// the login: `signedIn` (the session is applied like a password login, then the shared login ending runs: realm restore
// and navigation), `nameRequired` (a first login: choose the account's username, then complete again with it) or
// `linked` (a settings link finished).
import { computed, onMounted, ref } from 'vue';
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
import type { ExternalProviderInfo } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import LocaleSwitcher from '../components/LocaleSwitcher.vue';
import UserNameField from '../components/auth/UserNameField.vue';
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
const fragment = new URLSearchParams(route.hash.replace(/^#/, ''));
const fragmentToken = fragment.get('access_token');
const fragmentState = fragment.get('state');
const tokenFlow = Boolean(fragmentToken && fragmentState);
const code = ref(typeof route.query.code === 'string' ? route.query.code : null);
const callbackError =
  typeof route.query.error === 'string' ? route.query.error : fragment.get('error');

const step = ref<'working' | 'name' | 'failed'>(code.value || tokenFlow ? 'working' : 'failed');
const error = ref<string | null>(code.value || tokenFlow ? null : t(externalErrorKey(callbackError ?? '')));
const retryable = ref(false);
const providers = ref<ExternalProviderInfo[]>([]);
const provider = ref<string>('');
const suggestedName = ref('');
const userName = ref('');
const submitting = ref(false);
useUnsavedInput(() => step.value === 'name' && userName.value !== suggestedName.value);

const providerName = computed(() => providers.value.find((p) => p.id === provider.value)?.name ?? provider.value);

async function complete(name?: string) {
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
    const result = await auth.completeExternal(code.value, trimmed);
    if (result.status === 'nameRequired') {
      provider.value = result.provider;
      suggestedName.value = result.suggestedUserName;
      if (userName.value === '') userName.value = result.suggestedUserName;
      step.value = 'name';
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
    // A taken or invalid name leaves the code valid: stay on the name step and let the player pick another.
    const problem = err instanceof ApiError ? err.problem?.error : undefined;
    const nameRejected = problem === 'userNameTaken' || problem === 'invalidUserName';
    error.value = t(externalErrorKey(err));
    retryable.value = isTransientFailure(err);
    // A failure of the connection or the server leaves the name step as it is, with the typed name: pressing Continue
    // again sends it with the same code.
    if (!nameRejected && !(step.value === 'name' && retryable.value)) step.value = 'failed';
  } finally {
    submitting.value = false;
  }
}

/** Back to the screen the flow started from; /register when it is not known. */
function cancelNameStep() {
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
        <form class="form" @submit.prevent="complete(userName)">
          <UserNameField id="externalUserName" v-model="userName" />
          <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
          <AuthPrimaryButton class="submit" type="submit" :disabled="submitting" data-testid="external-done-name-submit">
            {{ submitting ? t('externalLogin.done.nameSubmitting') : t('externalLogin.done.nameSubmit') }}
          </AuthPrimaryButton>
        </form>
        <button class="back" type="button" data-testid="external-done-cancel" @click="cancelNameStep">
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
