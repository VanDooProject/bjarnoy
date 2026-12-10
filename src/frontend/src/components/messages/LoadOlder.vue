<script setup lang="ts">
// "Load older messages" at the top of a thread (the window's and the docked panel's): the newest page is what a thread opens with.
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{ loading: boolean }>();
defineEmits<{ load: [] }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <li class="load-older">
    <button type="button" :disabled="loading" data-testid="load-older" @click="$emit('load')">{{ t('messages.conversation.loadOlder') }}</button>
  </li>
</template>

<style scoped>
.load-older {
  list-style: none;
  display: flex;
  justify-content: center;
}
button {
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 5px 12px;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
