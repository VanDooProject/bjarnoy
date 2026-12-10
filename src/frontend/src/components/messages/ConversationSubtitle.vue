<script setup lang="ts">
// The small line after a conversation's name: a guild chat's tag, a group's "N players". `detailed` (the thread header) adds the
// guild's member count. The one place these are worded, for ConversationRow.vue and ConversationThread.vue.
import { useI18n } from 'vue-i18n';
import type { ConversationItemResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{ conversation: ConversationItemResponse; detailed?: boolean }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <span v-if="conversation.kind === 'guild' && conversation.guild" class="subtitle" data-testid="conversation-tag">
    [{{ conversation.guild.tag }}]<template v-if="detailed"> · {{ t('messages.members', { count: conversation.memberCount }) }}</template>
  </span>
  <span v-else-if="conversation.kind === 'group'" class="subtitle" data-testid="conversation-members">{{ t('messages.players', { count: conversation.memberCount }) }}</span>
</template>

<style scoped>
.subtitle {
  flex: none;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
</style>
