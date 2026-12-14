<script setup lang="ts">
// The left pane of the Messages window: every conversation of the player (guild chat, groups, direct chats in one list), newest
// message first (stores/messages.ts), with the open one highlighted and a "Load more" for older pages. A row opens that conversation; the caller decides how.
import { onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { useMessagesStore } from '../../stores/messages';
import ConversationRow from './ConversationRow.vue';

defineProps<{ selectedId: string | null }>();
defineEmits<{ open: [conversationId: string] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const messages = useMessagesStore();

// The HUD already polls; this makes sure a window opened by a link has the newest page at once.
onMounted(() => void messages.load());
</script>

<template>
  <div class="conversation-list" data-testid="conversation-list">
    <p v-if="!messages.loaded && messages.failed" class="note error">{{ t('messages.loadError') }}</p>
    <p v-else-if="!messages.loaded" class="note">{{ t('common.states.loading') }}</p>
    <p v-else-if="messages.items.length === 0" class="note">{{ t('messages.empty') }}</p>
    <template v-else>
      <ConversationRow
        v-for="conversation in messages.items"
        :key="conversation.id"
        :conversation="conversation"
        :selected="conversation.id === selectedId"
        @open="$emit('open', conversation.id)"
      />
      <p v-if="messages.failed" class="note error">{{ t('messages.loadError') }}</p>
      <button v-if="messages.hasMore" type="button" class="more" :disabled="messages.loadingMore" data-testid="conversation-load-more" @click="messages.loadMore()">
        {{ t('messages.loadMore') }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.conversation-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  min-height: 0;
  overflow-y: auto;
}
.note {
  margin: 0;
  padding: 16px 8px;
  color: var(--muted);
  font-size: 13px;
}
.note.error {
  color: var(--rival);
}
.more {
  align-self: center;
  margin: 6px 0;
  padding: 8px 14px;
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.more:hover:not(:disabled) {
  border-color: var(--gold);
  color: var(--gold);
}
.more:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
