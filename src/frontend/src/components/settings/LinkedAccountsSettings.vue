<script setup lang="ts">
// Settings → "Linked accounts": which external providers (Discord, Steam, itch.io) are linked to this account, linking
// another one, unlinking, and setting or changing the password (a provider-only account has none). Linking happens only
// here, while logged in: the server never links by email.
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '../../stores/auth';
import { externalErrorKey } from '../../lib/externalLoginErrors';
import type { ExternalLinksResponse, ExternalProviderInfo } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';

const auth = useAuthStore();
const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const providers = ref<ExternalProviderInfo[]>([]);
const links = ref<ExternalLinksResponse | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const confirming = ref<string | null>(null);

const currentPassword = ref('');
const newPassword = ref('');
const passwordSaved = ref(false);

const linkedIds = computed(() => new Set(links.value?.links.map((l) => l.provider)));
const linkable = computed(() => providers.value.filter((p) => !linkedIds.value.has(p.id)));
// A linked provider stays listed even if the server no longer offers it (credentials removed), so it can be unlinked.
function providerName(id: string): string {
  return providers.value.find((p) => p.id === id)?.name ?? id;
}

async function load() {
  try {
    [providers.value, links.value] = await Promise.all([auth.externalProviders(), auth.fetchExternalLinks()]);
  } catch (err) {
    error.value = t(externalErrorKey(err));
  }
}
onMounted(load);

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await action();
  } catch (err) {
    error.value = t(externalErrorKey(err));
  } finally {
    busy.value = false;
  }
}

function link(provider: ExternalProviderInfo) {
  // Returns to this settings page: the done route sends a finished link back to settings.
  return run(() => auth.startExternal(provider.id, 'link', { returnUrl: '/settlement?settings' }));
}

function unlink(provider: string) {
  return run(async () => {
    await auth.unlinkExternal(provider);
    confirming.value = null;
    links.value = await auth.fetchExternalLinks();
  });
}

function savePassword() {
  passwordSaved.value = false;
  return run(async () => {
    await auth.setPassword(newPassword.value, links.value?.hasPassword ? currentPassword.value : undefined);
    currentPassword.value = '';
    newPassword.value = '';
    passwordSaved.value = true;
    links.value = await auth.fetchExternalLinks();
  });
}
</script>

<template>
  <section class="linked-accounts" data-testid="linked-accounts">
    <h3>{{ t('externalLogin.linked.title') }}</h3>
    <p class="hint">{{ t('externalLogin.linked.hint') }}</p>

    <template v-if="links">
    <ul v-if="links.links.length > 0" class="list">
      <li v-for="link in links.links" :key="link.provider" class="row" :data-testid="`linked-${link.provider}`">
        <span class="who">
          <strong>{{ providerName(link.provider) }}</strong>
          <span class="meta">
            {{ link.displayName }} ·
            {{ t('externalLogin.linked.linkedSince', { date: d(new Date(link.linkedAt), { dateStyle: 'medium' }) }) }}
          </span>
        </span>
        <span v-if="confirming === link.provider" class="confirm">
          <span>{{ t('externalLogin.linked.unlinkConfirm', { provider: providerName(link.provider) }) }}</span>
          <button type="button" :disabled="busy" :data-testid="`unlink-confirm-${link.provider}`" @click="unlink(link.provider)">
            {{ t('externalLogin.linked.unlinkYes') }}
          </button>
          <button type="button" :disabled="busy" @click="confirming = null">{{ t('externalLogin.linked.unlinkNo') }}</button>
        </span>
        <button v-else type="button" :disabled="busy" :data-testid="`unlink-${link.provider}`" @click="confirming = link.provider">
          {{ t('externalLogin.linked.unlink') }}
        </button>
      </li>
    </ul>
    <p v-else class="hint">{{ t('externalLogin.linked.empty') }}</p>

    <div v-if="linkable.length > 0" class="link-buttons">
      <button v-for="provider in linkable" :key="provider.id" type="button" :disabled="busy" :data-testid="`link-${provider.id}`" @click="link(provider)">
        {{ t('externalLogin.linked.link', { provider: provider.name }) }}
      </button>
    </div>

    <h4>{{ t('externalLogin.linked.passwordTitle') }}</h4>
    <p class="hint">{{ links.hasPassword ? t('externalLogin.linked.passwordSet') : t('externalLogin.linked.passwordNone') }}</p>
    <form class="password-form" @submit.prevent="savePassword">
      <template v-if="links.hasPassword">
        <label for="linked-current-password">{{ t('externalLogin.linked.currentPassword') }}</label>
        <input id="linked-current-password" v-model="currentPassword" type="password" autocomplete="current-password" required />
      </template>
      <label for="linked-new-password">{{ t('externalLogin.linked.newPassword') }}</label>
      <input id="linked-new-password" v-model="newPassword" type="password" autocomplete="new-password" minlength="8" maxlength="200" required />
      <button type="submit" :disabled="busy" data-testid="password-submit">{{ t('externalLogin.linked.passwordSubmit') }}</button>
    </form>
    <p v-if="passwordSaved" class="ok" role="status" data-testid="password-saved">{{ t('externalLogin.linked.passwordSaved') }}</p>
    </template>
    <p v-if="error" class="error" role="alert" data-testid="linked-error">{{ error }}</p>
  </section>
</template>

<style scoped>
h3 {
  margin: 0 0 4px;
  font-size: 16px;
}
h4 {
  margin: 16px 0 4px;
  font-size: 14px;
}
.hint {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--muted);
}
.list {
  list-style: none;
  margin: 0 0 10px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.meta {
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.link-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button {
  background: transparent;
  border: 1px solid var(--panel-border);
  color: var(--text);
  padding: 6px 14px;
  border-radius: 6px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
.password-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 320px;
}
label {
  font-size: 13px;
  color: var(--muted);
}
input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  font: inherit;
}
.password-form button {
  align-self: flex-start;
  margin-top: 6px;
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 8px 0 0;
}
.ok {
  color: var(--muted);
  font-size: 13px;
  margin: 8px 0 0;
}
@media (max-width: 768px), (max-height: 500px) {
  button {
    min-height: 44px;
  }
}
</style>
