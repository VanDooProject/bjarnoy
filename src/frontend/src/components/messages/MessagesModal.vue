<script setup lang="ts">
// Messages as a modal over the current page (`?messages` / `?messages=<conversationId>` / `?messages=new` for the new-group screen) — see lib/modalRoute.ts and App.vue.
// RouteModal.vue owns the dialog chrome; ConversationList.vue is the left pane and ConversationThread.vue (or NewGroupForm.vue) the
// right one. "New group" sits in the list pane's header (desktop) or under the list (phone).
// Desktop shows both panes side by side; on a phone the list comes first and picking a conversation shows its thread, with
// the header's back chevron stepping from the thread back to the list (and only from the list closing the window).
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import RouteModal from '../modal/RouteModal.vue';
import ConversationList from './ConversationList.vue';
import ConversationThread from './ConversationThread.vue';
import NewGroupForm from './NewGroupForm.vue';
import { useMediaQuery } from '../../composables/useMediaQuery';
import { MOBILE_MODAL_QUERY } from '../../lib/breakpoints';
import { useMessagesStore } from '../../stores/messages';
import { NEW_GROUP_ID, messagesLocation, newGroupLocation, openWindow } from '../../lib/modalRoute';
import type { MessageSchema } from '../../i18n/schema';

const route = useRoute();
const router = useRouter();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const isMobile = useMediaQuery(MOBILE_MODAL_QUERY);

const modal = ref<InstanceType<typeof RouteModal> | null>(null);

// A player in no guild can only start a group with nobody: the button is for guild members, hidden once the list shows there is
// no guild chat (it stays while the guild chat may still be on an older page).
const messages = useMessagesStore();
const canStartGroup = computed(() => messages.knownInGuild !== false);

const selected = computed(() => {
  const window = openWindow(route.query);
  return window?.kind === 'messages' ? window.conversationId : null;
});
const creating = computed(() => selected.value === NEW_GROUP_ID);
const conversationId = computed(() => (creating.value ? null : selected.value));

// Picking a conversation inside the window swaps the key in place rather than stacking history entries.
function open(id: string) {
  void router.replace(messagesLocation(router, id));
}

function newGroup() {
  void router.replace(newGroupLocation(router));
}

function onLeft() {
  void router.replace(messagesLocation(router));
}

function onBack() {
  if (isMobile.value && selected.value) void router.replace(messagesLocation(router));
  else modal.value?.close();
}
</script>

<template>
  <RouteModal ref="modal" :title="t('messages.title')" size="wide" :on-back="onBack" testid="messages-modal">
    <div class="messages-window" :class="{ 'is-mobile': isMobile }" data-testid="messages-window">
      <aside v-show="!(isMobile && selected)" class="list-pane">
        <div v-if="!isMobile" class="list-head">
          <h2 class="title">{{ t('messages.title') }}</h2>
          <button v-if="canStartGroup" type="button" class="new-group" data-testid="new-group-button" @click="newGroup">{{ t('messages.newGroup.button') }}</button>
        </div>
        <ConversationList :selected-id="conversationId" @open="open" />
        <button v-if="isMobile && canStartGroup" type="button" class="new-group wide" data-testid="new-group-button" @click="newGroup">{{ t('messages.newGroup.button') }}</button>
      </aside>
      <section v-show="selected || !isMobile" class="thread-pane">
        <NewGroupForm v-if="creating" @created="open" />
        <ConversationThread v-else-if="conversationId" :key="conversationId" :conversation-id="conversationId" @left="onLeft" />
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
.list-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-right: 10px;
}
.new-group {
  background: none;
  border: 1px solid rgba(255, 197, 92, 0.5);
  border-radius: 6px;
  padding: 5px 10px;
  color: var(--gold);
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.new-group.wide {
  flex: none;
  margin: 8px 14px calc(14px + env(safe-area-inset-bottom));
  padding: 11px;
  font-size: 14px;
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
