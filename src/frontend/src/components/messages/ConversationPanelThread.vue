<script setup lang="ts">
// The body of the docked Messages panel's open conversation: the messages (MessageBubble.vue) in a scrollable list and a
// one-line reply box (MessageComposer.vue). The loading, sending and marking read are composables/useConversation.ts, the same
// code the Messages window's thread runs. Report and read receipts are the window's. Tells the panel the conversation's name.
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useConversation } from '../../composables/useConversation';
import LoadOlder from './LoadOlder.vue';
import type { MessageSchema } from '../../i18n/schema';
import { conversationName } from '../../lib/messages/conversation';
import MessageBubble from './MessageBubble.vue';
import MessageComposer from './MessageComposer.vue';

const props = defineProps<{ conversationId: string }>();
const emit = defineEmits<{ name: [name: string] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const listEl = ref<HTMLElement | null>(null);
const { conversation, showSenders, hasOlder, loadingOlder, loadOlder, ordered, loading, loadError, draft, sending, sendError, send, isMine } = useConversation(
  () => props.conversationId,
  listEl,
);

watch(conversation, (c) => {
  if (c) emit('name', conversationName(c));
});
</script>

<template>
  <div class="panel-thread" data-testid="messages-panel-thread">
    <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
    <p v-else-if="loadError" class="note error" data-testid="messages-panel-error">{{ loadError }}</p>
    <template v-else>
      <ul ref="listEl" class="list">
        <LoadOlder v-if="hasOlder" :loading="loadingOlder" @load="loadOlder" />
        <MessageBubble v-for="message in ordered" :key="message.id" :message="message" :mine="isMine(message)" :show-sender="showSenders" compact />
      </ul>
      <MessageComposer v-model="draft" :sending="sending" compact @send="send" />
      <p v-if="sendError" class="note error">{{ sendError }}</p>
    </template>
  </div>
</template>

<style scoped>
.panel-thread {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1 1 auto;
}
.list {
  flex: 1 1 auto;
  min-height: 80px;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.note {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.error {
  color: var(--rival);
}
</style>
