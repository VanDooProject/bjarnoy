<script setup lang="ts">
// The second-factor code input: an authenticator code (6 digits) or, switched by `recovery`, a recovery code, with its
// hint and label. Shared by the login form (LoginFields) and the external login's confirm step (ExternalDoneView); the
// owner keeps the recovery switch and the submit, this only draws the field.
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{
  id: string;
  recovery: boolean;
  /** Marks the field wrong (after a rejected code). */
  invalid?: boolean;
  /** The id of the error text that explains `invalid`. */
  describedby?: string;
  testid?: string;
}>();
const code = defineModel<string>({ required: true });

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const input = ref<HTMLInputElement | null>(null);

defineExpose({
  focus: () => input.value?.focus(),
  select: () => input.value?.select(),
});
</script>

<template>
  <div class="code-field">
    <p class="hint">{{ recovery ? t('twoFactor.login.recoveryHint') : t('twoFactor.login.hint') }}</p>
    <label :for="id">{{ recovery ? t('twoFactor.login.recoveryLabel') : t('twoFactor.login.codeLabel') }}</label>
    <input
      v-if="!recovery"
      :id="id"
      ref="input"
      v-model="code"
      type="text"
      autocomplete="one-time-code"
      inputmode="numeric"
      pattern="[0-9 ]*"
      maxlength="8"
      required
      :aria-invalid="invalid || undefined"
      :aria-describedby="describedby"
      :data-testid="testid"
    />
    <input
      v-else
      :id="id"
      ref="input"
      v-model="code"
      type="text"
      autocomplete="off"
      autocapitalize="characters"
      spellcheck="false"
      maxlength="16"
      required
      :aria-invalid="invalid || undefined"
      :aria-describedby="describedby"
      :data-testid="testid"
    />
  </div>
</template>

<style scoped>
.code-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--muted);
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
</style>
