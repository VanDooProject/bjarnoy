<script setup lang="ts">
// The jarl-name input of RegisterView.vue and the external login's name step (ExternalDoneView.vue): one field, one
// validation (3-50 characters), one label.
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{ id: string }>();
const userName = defineModel<string>({ required: true });
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <label :for="id">{{ t('register.usernameLabel') }}</label>
  <input :id="id" v-model="userName" type="text" autocomplete="username" minlength="3" maxlength="50" required />
</template>

<style scoped>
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
</style>
