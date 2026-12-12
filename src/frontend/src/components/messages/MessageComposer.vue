<script setup lang="ts">
// The reply box of a conversation: a textarea (the window) or a one-line input (`compact`, the docked panel) with a Send
// button. Enter sends. One component for both, so the limit and the keys cannot drift.
import { useI18n } from 'vue-i18n';
import { MESSAGE_BODY_MAX } from '../../composables/useConversation';
import type { MessageSchema } from '../../i18n/schema';

const draft = defineModel<string>({ required: true });
defineProps<{ sending: boolean; compact?: boolean }>();
defineEmits<{ send: [] }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <div class="composer" :class="{ compact }">
    <input
      v-if="compact"
      v-model="draft"
      type="text"
      :maxlength="MESSAGE_BODY_MAX"
      :placeholder="t('messages.conversation.composerPlaceholder')"
      :aria-label="t('messages.conversation.composerPlaceholder')"
      data-testid="message-input"
      @keydown.enter.exact.prevent="$emit('send')"
    />
    <textarea
      v-else
      v-model="draft"
      rows="2"
      :maxlength="MESSAGE_BODY_MAX"
      :placeholder="t('messages.conversation.composerPlaceholder')"
      data-testid="message-input"
      @keydown.enter.exact.prevent="$emit('send')"
    ></textarea>
    <button type="button" class="send" :disabled="sending || !draft.trim()" data-testid="message-send" @click="$emit('send')">
      {{ t('messages.conversation.send') }}
    </button>
  </div>
</template>

<style scoped>
.composer {
  flex: none;
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
.composer textarea,
.composer input {
  flex: 1;
  min-width: 0;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  font-family: inherit;
  resize: none;
}
.composer.compact {
  align-items: center;
}
.composer.compact input {
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 13px;
}
.send {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 8px 14px;
  font-family: inherit;
  font-weight: 600;
  cursor: pointer;
}
.compact .send {
  padding: 6px 10px;
  font-size: 13px;
}
.send:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
