<script setup lang="ts">
// The body of the docked Messages panel's open conversation: the messages (MessageBubble.vue) in a scrollable list and a
// one-line reply box (MessageComposer.vue). The loading, sending and marking read are composables/useConversation.ts, the same
// code the Messages window's thread runs. Report and read receipts are the window's. Tells the panel the other player's name.
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useConversation } from '../../composables/useConversation';
import type { MessageSchema } from '../../i18n/schema';
import MessageBubble from './MessageBubble.vue';
import MessageComposer from './MessageComposer.vue';

const props = defineProps<{ userId: string }>();
const emit = defineEmits<{ name: [name: string] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const { profile, ordered, loading, loadError, draft, sending, sendError, send: sendDraft, isMine } = useConversation(() => props.userId);
const listEl = ref<HTMLElement | null>(null);

watch(profile, (p) => {
  if (p) emit('name', p.displayName || p.userName);
});

async function scrollToEnd() {
  await nextTick();
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight;
}
watch([loading, () => ordered.value.length], scrollToEnd);

async function send() {
  if (await sendDraft()) void scrollToEnd();
}
</script>

<template>
  <div class="panel-thread" data-testid="messages-panel-thread">
    <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
    <p v-else-if="loadError" class="note error" data-testid="messages-panel-error">{{ loadError }}</p>
    <template v-else>
      <ul ref="listEl" class="list">
        <MessageBubble v-for="message in ordered" :key="message.id" :message="message" :mine="isMine(message)" compact />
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
