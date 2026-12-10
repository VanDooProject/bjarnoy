<script setup lang="ts">
// Desktop settlement view: the Messages panel in the dock (lib/hud/hudPanelDock.ts), the sibling of ReportsPanel.vue. It has two
// states, kept here and not in the URL: the newest few conversations as shared rows (components/messages/ConversationRow.vue),
// and one open conversation: its last messages (the shared MessageBubble.vue, loaded and sent by composables/useConversation.ts
// like the Messages window's thread) with a one-line reply box. The header's expand button opens the Messages window (on the
// open conversation, if there is one); the back arrow returns to the list. Collapsing the panel returns to the list too.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { MessageSchema } from '../../i18n/schema';
import { MESSAGES_PANEL_ROWS, conversationName } from '../../lib/messages/conversation';
import { messagesLocation } from '../../lib/modalRoute';
import { useConversationGone } from '../../composables/useConversationGone';
import { useHudPrefsStore } from '../../stores/hudPrefs';
import { useMessagesStore } from '../../stores/messages';
import ConversationRow from '../messages/ConversationRow.vue';
import ConversationPanelThread from '../messages/ConversationPanelThread.vue';
import HudPanelExpandButton from './HudPanelExpandButton.vue';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();
const messages = useMessagesStore();
const prefs = useHudPrefsStore();

const rows = computed(() => messages.items.slice(0, MESSAGES_PANEL_ROWS));
const openId = ref<string | null>(null);
const openName = ref('');

function open(id: string, name: string) {
  openId.value = id;
  openName.value = name;
}
function expand() {
  void router.push(messagesLocation(router, openId.value ?? undefined));
}
// A conversation that is gone (left on another device) takes its open thread with it.
useConversationGone(openId, () => (openId.value = null));
// Collapsing the panel to its header puts it back on the list.
watch(
  () => prefs.panels.messages.collapsed,
  (collapsed) => {
    if (collapsed) openId.value = null;
  },
);
</script>

<template>
  <section class="status-card messages-panel" :class="{ 'in-thread': openId }" data-testid="messages-panel">
    <div class="status-card-header" data-dock-handle>
      <span class="head-left">
        <button v-if="openId" type="button" class="back" :aria-label="t('messages.panel.back')" :title="t('messages.panel.back')" data-testid="messages-panel-back" @click="openId = null">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <span class="status-card-title" :class="{ 'player-name': openId }">{{ openId ? openName : t('messages.title') }}</span>
      </span>
      <span class="status-card-trail">
        <span v-if="!openId && messages.unreadCount > 0" class="status-card-count unread-count">{{ t('messages.panel.unread', { count: messages.unreadCount }) }}</span>
        <HudPanelExpandButton :label="t('messages.panel.open')" data-testid="messages-panel-expand" @click="expand" />
      </span>
    </div>
    <ConversationPanelThread v-if="openId" :key="openId" :conversation-id="openId" @name="openName = $event" />
    <div v-else class="rows">
      <ConversationRow
        v-for="conversation in rows"
        :key="conversation.id"
        :conversation="conversation"
        compact
        @open="open(conversation.id, conversationName(conversation))"
      />
    </div>
  </section>
</template>

<style scoped>
.status-card {
  width: 280px;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
}
.status-card.in-thread {
  max-height: 360px;
}
.head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.head-left .status-card-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.head-left .player-name {
  text-transform: none;
  letter-spacing: normal;
}
.back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.back:hover {
  color: var(--gold);
}
.back svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.unread-count {
  color: var(--gold);
}
.rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  overflow-y: auto;
}
</style>
