<script setup lang="ts">
// What a conversation's avatar shows, by kind: guild chat a blue rounded square with a shield, a group two stacked initials
// circles, a direct chat the other player's initials circle. The one avatar every list row and thread header uses.
import { computed } from 'vue';
import type { ConversationItemResponse } from '../../api/types';
import { initialsOf } from '../../lib/initials';
import { userLabel } from '../../lib/messages/conversation';

const props = defineProps<{ conversation: ConversationItemResponse; highlight?: boolean; large?: boolean }>();

const direct = computed(() => (props.conversation.otherUser ? initialsOf(userLabel(props.conversation.otherUser)) : ''));
const pair = computed(() => {
  const preview = props.conversation.membersPreview;
  return [preview[0], preview[1] ?? preview[0]].map((u) => (u ? initialsOf(userLabel(u)) : ''));
});
</script>

<template>
  <span class="avatar" :class="[conversation.kind, { large, highlight }]" aria-hidden="true" :data-kind="conversation.kind" data-testid="conversation-avatar">
    <svg v-if="conversation.kind === 'guild'" viewBox="0 0 24 24" class="shield" focusable="false">
      <path d="M12 3 19 5.8V11.5C19 16 16 19.4 12 21 8 19.4 5 16 5 11.5V5.8Z" />
      <path d="M12 3V21" />
    </svg>
    <template v-else-if="conversation.kind === 'group'">
      <span class="dot first">{{ pair[0] }}</span>
      <span class="dot second">{{ pair[1] }}</span>
    </template>
    <template v-else>{{ direct }}</template>
  </span>
</template>

<style scoped>
.avatar {
  position: relative;
  flex: none;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
}
.avatar.large {
  width: 40px;
  height: 40px;
}
.avatar.direct {
  border-radius: 50%;
  background: var(--panel-border);
  color: var(--text);
}
.avatar.direct.highlight {
  background: var(--gold);
  color: #20160a;
}
.avatar.guild {
  border-radius: 8px;
  background: #3f7fe8;
  color: #fff;
}
.shield {
  width: 55%;
  height: 55%;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.dot {
  position: absolute;
  width: 65%;
  height: 65%;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  background: var(--panel-border);
  color: var(--text);
}
.dot.first {
  left: 0;
  top: 0;
}
.dot.second {
  right: 0;
  bottom: 0;
  background: #e8c27a;
  color: #20160a;
  outline: 2px solid var(--panel-bg, #0a141b);
}
</style>
