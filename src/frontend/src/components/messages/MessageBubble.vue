<script setup lang="ts">
// One message of a thread: the body and its time, the player's own right-aligned in a gold tint. The one bubble the Messages
// window and the docked Messages panel draw; the default slot adds to the meta line (the window's read status and report action).
import { useI18n } from 'vue-i18n';
import type { MessageResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{ message: MessageResponse; mine: boolean; compact?: boolean }>();
const { d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <li class="bubble-row" :class="{ mine, compact }" data-testid="message-bubble">
    <div class="bubble">
      <p class="body">{{ message.body }}</p>
      <div class="meta">
        <span>{{ d(new Date(message.sentAt), compact ? 'dayTime' : 'long') }}</span>
        <slot />
      </div>
    </div>
  </li>
</template>

<style scoped>
.bubble-row {
  display: flex;
  list-style: none;
}
.bubble-row.mine {
  justify-content: flex-end;
}
.bubble {
  max-width: 75%;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  padding: 8px 12px;
}
.compact .bubble {
  max-width: 85%;
  padding: 6px 10px;
}
.bubble-row.mine .bubble {
  background: rgba(255, 197, 92, 0.16);
  border-color: rgba(255, 197, 92, 0.45);
}
.body {
  margin: 0 0 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 11px;
  color: var(--muted);
}
</style>
