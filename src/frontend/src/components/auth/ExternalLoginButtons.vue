<script setup lang="ts">
// "Continue with Discord / Steam / itch.io" above the username/password form of RegisterView.vue and of the login
// surfaces (LoginView.vue, ReturningLoginPanel.vue). Only providers the server lists get a button; with none, nothing
// renders at all. The guest `player.id` rides along as `existingOwnerId`, like on register, and the player returns to
// where the password form would send them (externalReturnUrl).
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '../../stores/auth';
import { usePlayerStore } from '../../stores/player';
import { useLoginFlowStore } from '../../stores/loginFlow';
import { externalErrorKey } from '../../lib/externalLoginErrors';
import { externalReturnUrl } from '../../lib/externalReturnUrl';
import type { ExternalProviderInfo } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';

// `gate`: used on the landing page's returning-login panel, which ends a login differently than a page does.
const props = withDefaults(defineProps<{ gate?: boolean }>(), { gate: false });

const auth = useAuthStore();
const player = usePlayerStore();
// Hidden while the login asks for its two-factor code: the provider buttons are no way on from there.
const flow = useLoginFlowStore();
const route = useRoute();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const providers = ref<ExternalProviderInfo[]>([]);
const starting = ref<string | null>(null);
const error = ref<string | null>(null);

onMounted(async () => {
  providers.value = await auth.externalProviders();
});

async function start(provider: ExternalProviderInfo) {
  if (starting.value) return;
  error.value = null;
  starting.value = provider.id;
  try {
    await auth.startExternal(provider.id, 'login', { returnUrl: externalReturnUrl(route),
      existingOwnerId: player.id,
      origin: { gate: props.gate, from: route.fullPath },
    });
    // The page is being replaced by the provider's: keep the buttons busy until it is.
  } catch (err) {
    starting.value = null;
    error.value = t(externalErrorKey(err));
  }
}
</script>

<template>
  <div v-if="providers.length > 0 && flow.challenge === null" class="external-login" data-testid="external-login">
    <button
      v-for="provider in providers"
      :key="provider.id"
      type="button"
      class="provider"
      :disabled="starting !== null"
      :data-testid="`external-login-${provider.id}`"
      @click="start(provider)"
    >
      {{
        starting === provider.id
          ? t('externalLogin.redirecting', { provider: provider.name })
          : t('externalLogin.continueWith', { provider: provider.name })
      }}
    </button>
    <p v-if="error" class="error" role="alert" data-testid="external-login-error">{{ error }}</p>
    <p class="or" aria-hidden="true">{{ t('externalLogin.or') }}</p>
  </div>
</template>

<style scoped>
.external-login {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 20px;
}
.provider {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 10px 16px;
  color: var(--text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.provider:disabled {
  opacity: 0.6;
  cursor: default;
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 0;
}
.or {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
@media (max-width: 768px), (max-height: 500px) {
  .provider {
    min-height: 44px;
  }
}
</style>
