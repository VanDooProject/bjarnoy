<script setup lang="ts">
// Where the provider's callback lands: `/auth/external/done?code=…` or `?error=…`. A code is traded for the result of
// the login: `signedIn` (tokens stored like a password login, then on to the route the player left from), `nameRequired`
// (a first login: pick the jarl's name, then complete again with it) or `linked` (a settings link finished).
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../api/client';
import { useAuthStore } from '../stores/auth';
import { useWorldStore } from '../stores/world';
import { useLoginForm } from '../composables/useLoginForm';
import { settingsLocation } from '../lib/modalRoute';
import { externalErrorKey, isLinkFailure } from '../lib/externalLoginErrors';
import type { ExternalProviderId } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import LocaleSwitcher from '../components/LocaleSwitcher.vue';
import UserNameField from '../components/auth/UserNameField.vue';
import AuthPrimaryButton from '../components/auth/AuthPrimaryButton.vue';

const auth = useAuthStore();
const world = useWorldStore();
const router = useRouter();
const route = useRoute();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const { restoreRealmIfAny } = useLoginForm();

const providerNames: Record<ExternalProviderId, string> = { discord: 'Discord', steam: 'Steam', itch: 'itch.io' };

const code = typeof route.query.code === 'string' ? route.query.code : null;
const callbackError = typeof route.query.error === 'string' ? route.query.error : null;

const step = ref<'working' | 'name' | 'failed'>(code ? 'working' : 'failed');
const error = ref<string | null>(code ? null : t(externalErrorKey(callbackError ?? '')));
const provider = ref<ExternalProviderId>('discord');
const userName = ref('');
const submitting = ref(false);
const linkFailed = ref(false);

/** Only a path inside the app: the server echoes what the client sent, and a link must not leave the site. */
function localPath(url: string): string {
  return url.startsWith('/') && !url.startsWith('//') ? url : '/';
}

async function complete(name?: string) {
  if (!code || submitting.value) return;
  submitting.value = true;
  error.value = null;
  try {
    const result = await auth.completeExternal(code, name);
    if (result.status === 'nameRequired') {
      provider.value = result.provider;
      if (userName.value === '') userName.value = result.suggestedUserName;
      step.value = 'name';
    } else if (result.status === 'linked') {
      await router.replace(settingsLocation(router));
    } else {
      await finishSignIn(localPath(result.returnUrl));
    }
  } catch (err) {
    // A taken or invalid name leaves the code valid: stay on the name step and let the player pick another.
    const code = err instanceof ApiError ? err.problem?.error : undefined;
    const nameRejected = code === 'userNameTaken' || code === 'invalidUserName';
    error.value = t(externalErrorKey(err));
    // A failed link has spent its code: back to settings to start over.
    linkFailed.value = isLinkFailure(err);
    if (!nameRejected) step.value = 'failed';
  } finally {
    submitting.value = false;
  }
}

/** Same ending as the password login (LoginView.vue): restore the account's realm, or join the world the login was started for. */
async function finishSignIn(returnPath: string) {
  const linkedWorldId = router.resolve(returnPath).query.worldId;
  try {
    if (typeof linkedWorldId === 'string') {
      await world.joinWorld(linkedWorldId);
      await router.replace('/');
    } else {
      await restoreRealmIfAny();
      await router.replace(returnPath);
    }
  } catch (err) {
    console.error('external login restore failed', err);
    step.value = 'failed';
    error.value = t('externalLogin.done.restoreFailed');
  }
}

onMounted(() => {
  // The code is single-use: don't keep it in the address bar or the history.
  void router.replace({ path: route.path });
  if (code) void complete();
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
        <p class="hint">{{ t('externalLogin.done.nameHint', { provider: providerNames[provider] }) }}</p>
        <form class="form" @submit.prevent="complete(userName)">
          <UserNameField id="externalUserName" v-model="userName" />
          <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
          <AuthPrimaryButton class="submit" type="submit" :disabled="submitting" data-testid="external-done-name-submit">
            {{ submitting ? t('externalLogin.done.nameSubmitting') : t('externalLogin.done.nameSubmit') }}
          </AuthPrimaryButton>
        </form>
      </template>
      <template v-else>
        <p v-if="error" class="error" role="alert" data-testid="external-done-error">{{ error }}</p>
        <button v-if="linkFailed" class="back" type="button" @click="router.replace(settingsLocation(router))">
          {{ t('externalLogin.done.backToSettings') }}
        </button>
        <button v-else class="back" type="button" @click="router.replace('/login')">{{ t('externalLogin.done.back') }}</button>
      </template>
    </main>
  </div>
</template>

<style scoped>
.done {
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
  }
}
</style>
