<script setup lang="ts">
// The login form shared by LoginView.vue and ReturningLoginPanel.vue: inputs,
// submit button with per-phase label and spinner, slow-server hint and error
// block. Its state (phase, slow, error) comes from the login flow store, so
// the busy/slow/error behaviour is written once; the views only pass their
// element ids/test ids and wire `submit`. An account with two-factor on gets a second step in the same form: once the
// password checked out (`flow.challenge`), the fields swap for the code input, which finishes through
// `flow.submitCode`; there is a way back to the password and a switch to a recovery code.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import AuthPrimaryButton from './AuthPrimaryButton.vue';
import { useLoginFlowStore } from '../../stores/loginFlow';
import type { MessageSchema } from '../../i18n/schema';

const props = withDefaults(
  defineProps<{
    userNameId: string;
    passwordId: string;
    passwordTestid?: string;
    submitTestid?: string;
    errorTestid?: string;
    codeTestid?: string;
    /** `start` keeps the button at its natural width instead of stretching. */
    align?: 'stretch' | 'start';
  }>(),
  { passwordTestid: undefined, submitTestid: undefined, errorTestid: undefined, codeTestid: undefined, align: 'stretch' },
);
const userName = defineModel<string>('userName', { required: true });
const password = defineModel<string>('password', { required: true });
const emit = defineEmits<{ submit: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const flow = useLoginFlowStore();
const { phase, slow, error, credentialsRejected, challenge } = storeToRefs(flow);

const errorId = computed(() => `${props.passwordId}-error`);
const codeId = computed(() => `${props.passwordId}-code`);
const passwordInput = ref<HTMLInputElement | null>(null);
const codeInput = ref<HTMLInputElement | null>(null);
const code = ref('');
const recovery = ref(false);

function onSubmit() {
  if (challenge.value !== null) void flow.submitCode(code.value);
  else emit('submit');
}

function switchKind() {
  recovery.value = !recovery.value;
  code.value = '';
  flow.clearError();
  void nextTick(() => codeInput.value?.focus());
}

function backToPassword() {
  code.value = '';
  recovery.value = false;
  flow.backToPassword();
}

// The code step starts empty and focused; leaving it (back, or an expired challenge) forgets the typed code.
watch(
  challenge,
  (next) => {
    code.value = '';
    recovery.value = false;
    if (next !== null) void nextTick(() => codeInput.value?.focus());
  },
  { flush: 'post' },
);

// The store outlives the form: an error from an attempt on another screen is
// not this form's error.
onMounted(() => {
  if (phase.value === 'idle') flow.clearError();
});

// A new error sends the player straight back to the password to retype it.
watch(
  error,
  (next) => {
    if (!next) return;
    void nextTick(() => {
      if (challenge.value !== null) {
        codeInput.value?.focus();
        codeInput.value?.select();
      } else {
        passwordInput.value?.focus();
        passwordInput.value?.select();
      }
    });
  },
  { flush: 'post' },
);
</script>

<template>
  <form class="login-fields" @submit.prevent="onSubmit">
    <fieldset v-if="challenge !== null" class="fields" :disabled="phase !== 'idle'">
      <p class="hint">{{ recovery ? t('twoFactor.login.recoveryHint') : t('twoFactor.login.hint') }}</p>
      <label :for="codeId">{{ recovery ? t('twoFactor.login.recoveryLabel') : t('twoFactor.login.codeLabel') }}</label>
      <input
        v-if="!recovery"
        :id="codeId"
        ref="codeInput"
        v-model="code"
        type="text"
        autocomplete="one-time-code"
        inputmode="numeric"
        pattern="[0-9 ]*"
        maxlength="8"
        required
        :aria-invalid="!!error || undefined"
        :aria-describedby="error ? errorId : undefined"
        :data-testid="codeTestid"
      />
      <input
        v-else
        :id="codeId"
        ref="codeInput"
        v-model="code"
        type="text"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        maxlength="16"
        required
        :aria-invalid="!!error || undefined"
        :aria-describedby="error ? errorId : undefined"
        :data-testid="codeTestid"
      />
    </fieldset>
    <fieldset v-else class="fields" :disabled="phase !== 'idle'">
      <label :for="userNameId">{{ t('login.usernameLabel') }}</label>
      <input
        :id="userNameId"
        v-model="userName"
        type="text"
        autocomplete="username"
        required
        :aria-invalid="credentialsRejected || undefined"
        :aria-describedby="error ? errorId : undefined"
      />

      <label :for="passwordId">{{ t('login.passwordLabel') }}</label>
      <input
        :id="passwordId"
        ref="passwordInput"
        v-model="password"
        type="password"
        autocomplete="current-password"
        required
        :aria-invalid="credentialsRejected || undefined"
        :aria-describedby="error ? errorId : undefined"
        :data-testid="passwordTestid"
      />
    </fieldset>

    <p v-if="error" :id="errorId" class="error" role="alert" :data-testid="errorTestid">{{ error }}</p>

    <AuthPrimaryButton
      class="submit"
      :class="{ 'submit--start': align === 'start' }"
      type="submit"
      :disabled="phase !== 'idle'"
      :data-testid="submitTestid"
    >
      <span v-if="phase !== 'idle'" class="spinner" aria-hidden="true" />
      <template v-if="phase === 'auth'">{{ t('login.checking') }}</template>
      <template v-else-if="phase === 'restore'">{{ t('login.loadingRealm') }}</template>
      <template v-else>{{ t('login.submit') }}</template>
    </AuthPrimaryButton>
    <p class="slow" aria-live="polite">{{ slow ? t('login.slow') : '' }}</p>
    <div v-if="challenge !== null" class="code-actions">
      <button type="button" class="text-button" :disabled="phase !== 'idle'" data-testid="two-factor-switch" @click="switchKind">
        {{ recovery ? t('twoFactor.login.useCode') : t('twoFactor.login.useRecovery') }}
      </button>
      <button type="button" class="text-button" :disabled="phase !== 'idle'" data-testid="two-factor-back" @click="backToPassword">
        {{ t('twoFactor.login.backToPassword') }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.login-fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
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
.hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--muted);
}
.code-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  margin-top: 8px;
}
.text-button {
  background: none;
  border: none;
  padding: 0;
  color: var(--gold);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}
.text-button:disabled {
  opacity: 0.6;
  cursor: default;
}
@media (max-width: 768px), (max-height: 500px) {
  .text-button {
    min-height: 44px;
    display: flex;
    align-items: center;
  }
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 4px 0 0;
}
.submit {
  margin-top: 16px;
}
.submit--start {
  align-self: flex-start;
}
.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: login-spin 0.8s linear infinite;
}
html[data-hud-motion='reduced'] .spinner {
  animation: none;
}
@keyframes login-spin {
  to {
    transform: rotate(360deg);
  }
}
/* The live region stays in the DOM so screen readers announce its text when
   it appears; while empty it cancels the form's gap so it takes no room. */
.slow {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.slow:empty {
  margin-top: -6px;
}
</style>
