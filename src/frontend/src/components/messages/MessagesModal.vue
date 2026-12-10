<script setup lang="ts">
// Messages as a modal over the current page (`?messages` / `?messages=<userId>`) — see lib/modalRoute.ts and App.vue.
// RouteModal.vue owns the dialog chrome; ConversationList.vue is the left pane and ConversationThread.vue the right one.
// Desktop shows both panes side by side; on a phone the list comes first and picking a conversation shows its thread, with
// the header's back chevron stepping from the thread back to the list (and only from the list closing the window).
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import RouteModal from '../modal/RouteModal.vue';
import ConversationList from './ConversationList.vue';
import ConversationThread from './ConversationThread.vue';
import { useMediaQuery } from '../../composables/useMediaQuery';
import { MOBILE_MODAL_QUERY } from '../../lib/breakpoints';
import { messagesLocation, openWindow } from '../../lib/modalRoute';
import type { MessageSchema } from '../../i18n/schema';

const route = useRoute();
const router = useRouter();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const isMobile = useMediaQuery(MOBILE_MODAL_QUERY);

const modal = ref<InstanceType<typeof RouteModal> | null>(null);

const userId = computed(() => {
  const window = openWindow(route.query);
  return window?.kind === 'messages' ? window.userId : null;
});

// Picking a conversation inside the window swaps the key in place rather than stacking history entries.
function open(id: string) {
  void router.replace(messagesLocation(router, id));
}

function onBack() {
  if (isMobile.value && userId.value) void router.replace(messagesLocation(router));
  else modal.value?.close();
}
</script>

<template>
  <RouteModal ref="modal" :title="t('messages.title')" size="wide" :on-back="onBack" testid="messages-modal">
    <div class="messages-window" :class="{ 'is-mobile': isMobile }" data-testid="messages-window">
      <aside v-show="!(isMobile && userId)" class="list-pane">
        <h2 v-if="!isMobile" class="title">{{ t('messages.title') }}</h2>
        <ConversationList :selected-id="userId" @open="open" />
      </aside>
      <section v-show="userId || !isMobile" class="thread-pane">
        <ConversationThread v-if="userId" :key="userId" :user-id="userId" />
        <p v-else class="pick" data-testid="messages-pick">{{ t('messages.pickConversation') }}</p>
      </section>
    </div>
  </RouteModal>
</template>

<style scoped>
.messages-window {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
}
.list-pane {
  flex: none;
  width: 300px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--panel-border);
}
.title {
  flex: none;
  margin: 0;
  padding: 16px 16px 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text);
}
.thread-pane {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.pick {
  margin: auto;
  color: var(--muted);
  font-size: 14px;
}
.list-pane > .conversation-list {
  flex: 1 1 auto;
}
.is-mobile .list-pane {
  width: 100%;
  border-right: none;
}
</style>
