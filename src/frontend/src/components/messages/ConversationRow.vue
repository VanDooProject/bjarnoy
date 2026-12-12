<script setup lang="ts">
// One conversation in a list: the other player's initials circle, their name, the last message on one line and an unread pill.
// The one row the docked Messages panel (`compact`) and the Messages window's list use; the window's row also shows when the
// last message was sent and marks the open conversation (`selected`).
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ConversationResponse } from '../../api/types';
import { initialsOf } from '../../lib/initials';
import { conversationName } from '../../lib/messages/conversation';
import type { MessageSchema } from '../../i18n/schema';

const props = defineProps<{ conversation: ConversationResponse; compact?: boolean; selected?: boolean }>();
defineEmits<{ open: [] }>();

const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const name = computed(() => conversationName(props.conversation));
const initials = computed(() => initialsOf(name.value));
const when = computed(() => d(new Date(props.conversation.lastMessage.sentAt), 'dayTime'));
</script>

<template>
  <button
    type="button"
    class="conversation-row"
    :class="{ compact, selected, unread: conversation.unreadCount > 0 }"
    :aria-current="selected ? 'true' : undefined"
    data-testid="conversation-row"
    @click="$emit('open')"
  >
    <span class="avatar" aria-hidden="true">{{ initials }}</span>
    <span class="text">
      <span class="name">{{ name }}</span>
      <span class="preview">{{ conversation.lastMessage.body }}</span>
    </span>
    <span class="trail">
      <span v-if="!compact" class="when">{{ when }}</span>
      <span v-if="conversation.unreadCount > 0" class="pill" data-testid="conversation-unread">
        {{ conversation.unreadCount }}
        <span class="visually-hidden">{{ t('messages.unread') }}</span>
      </span>
    </span>
  </button>
</template>

<style scoped>
.conversation-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.07);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.conversation-row:hover {
  background: rgba(255, 255, 255, 0.05);
}
.conversation-row.selected {
  background: rgba(255, 197, 92, 0.1);
  border-color: var(--gold);
}
.avatar {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-border);
  color: var(--text);
  font-size: 12px;
  font-weight: 700;
}
.unread .avatar {
  background: var(--gold);
  color: #20160a;
}
.text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
}
.name {
  font-size: 13px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview {
  color: var(--muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trail {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex: none;
}
.compact .trail {
  flex-direction: row;
}
.when {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
.pill {
  min-width: 18px;
  box-sizing: border-box;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--gold);
  color: #1a1208;
  font-size: 11px;
  font-weight: 700;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
