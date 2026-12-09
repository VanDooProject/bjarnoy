<script setup lang="ts">
// Desktop settlement view: the Messages panel in the dock (lib/hud/hudPanelDock.ts), the sibling of ReportsPanel.vue. The
// newest few conversations as shared rows (components/messages/ConversationRow.vue), unread ones marked; a row opens that
// conversation in the Messages window, and the expand button in the header opens the window with the whole list.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { MessageSchema } from '../../i18n/schema';
import { MESSAGES_PANEL_ROWS } from '../../lib/messages/conversation';
import { messagesLocation } from '../../lib/modalRoute';
import { useMessagesStore } from '../../stores/messages';
import ConversationRow from '../messages/ConversationRow.vue';
import HudPanelExpandButton from './HudPanelExpandButton.vue';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();
const messages = useMessagesStore();

const rows = computed(() => messages.items.slice(0, MESSAGES_PANEL_ROWS));
</script>

<template>
  <section class="status-card messages-panel" data-testid="messages-panel">
    <div class="status-card-header" data-dock-handle>
      <span class="status-card-title">{{ t('messages.title') }}</span>
      <span class="status-card-trail">
        <span v-if="messages.unreadCount > 0" class="status-card-count unread-count">{{ t('messages.panel.unread', { count: messages.unreadCount }) }}</span>
        <HudPanelExpandButton :label="t('messages.panel.open')" data-testid="messages-panel-expand" @click="router.push(messagesLocation(router))" />
      </span>
    </div>
    <div class="rows">
      <ConversationRow
        v-for="conversation in rows"
        :key="conversation.otherUserId"
        :conversation="conversation"
        compact
        @open="router.push(messagesLocation(router, conversation.otherUserId))"
      />
    </div>
  </section>
</template>

<style scoped>
.status-card {
  width: 280px;
  padding: 12px 14px 14px;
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
