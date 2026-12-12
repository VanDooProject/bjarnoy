<script setup lang="ts">
// The right pane of the Messages window: one conversation of any kind. The header (guild name and tag, group name with its
// player count and "Leave group", or the other player's name linking to their profile window), the thread oldest-first with the
// player's own messages on the right and the sender's name above everyone else's in guild and group chats, read status on the
// own ones in a direct chat, a per-message report action and the composer. Opening it marks the conversation read (stores/messages.ts refreshes the unread count); sending refreshes the
// list's last-message preview.
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/client';
import type { ConversationMessageResponse } from '../../api/types';
import { useConversation } from '../../composables/useConversation';
import { useConversationGone } from '../../composables/useConversationGone';
import { useUnsavedInput } from '../../composables/useUnsavedInput';
import { usePhoneLayer, vPhoneHidden } from '../../composables/usePhoneLayer';
import { conversationName } from '../../lib/messages/conversation';
import { profileLocation } from '../../lib/modalRoute';
import { useMessagesStore } from '../../stores/messages';
import type { MessageSchema } from '../../i18n/schema';
import ConversationAvatar from './ConversationAvatar.vue';
import ConversationSubtitle from './ConversationSubtitle.vue';
import LoadOlder from './LoadOlder.vue';
import MessageBubble from './MessageBubble.vue';
import MessageComposer from './MessageComposer.vue';

const props = defineProps<{ conversationId: string }>();
const emit = defineEmits<{ left: [] }>();

const router = useRouter();
const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const threadEl = ref<HTMLElement | null>(null);
const messagesStore = useMessagesStore();
const { conversation, showSenders, hasOlder, loadingOlder, loadOlder, ordered: orderedMessages, loading, loadError, draft, sending, sendError, send, isMine } = useConversation(
  () => props.conversationId,
  threadEl,
);
// Left here or on another device: back to the list.
useConversationGone(() => props.conversationId, () => emit('left'));

const title = computed(() => (conversation.value ? conversationName(conversation.value) : ''));
// Opens the other player's profile as a window over this one — see lib/modalRoute.ts.
const otherProfileLink = computed(() => {
  const other = conversation.value?.kind === 'direct' ? conversation.value.otherUser : null;
  return other ? profileLocation(router, other.userName) : null;
});

// --- Leaving a group ---

const confirmingLeave = ref(false);
const leaving = ref(false);
const leaveError = ref<string | null>(null);

async function leave() {
  if (leaving.value) return;
  leaving.value = true;
  leaveError.value = null;
  try {
    await api.leaveConversation(props.conversationId);
    // Removing it from the store is what closes the thread (useConversationGone above).
    messagesStore.remove(props.conversationId);
    void messagesStore.load();
  } catch (err) {
    leaveError.value = t('messages.conversation.leaveError');
    confirmingLeave.value = false;
  } finally {
    leaving.value = false;
  }
}

// --- Reporting ---

const reportingId = ref<string | null>(null);
const reportReason = ref('');
const reportSending = ref(false);
const reportError = ref<string | null>(null);
const reportedIds = ref(new Set<string>());
// A layer on the phone stack: the Messages window hides (inert) while this dialog is open above it.
useUnsavedInput(() => reportReason.value.trim() !== '');
const reportLayer = usePhoneLayer(computed(() => reportingId.value !== null));

function openReport(messageId: string) {
  reportingId.value = messageId;
  reportReason.value = '';
  reportError.value = null;
}

async function sendReport() {
  if (reportSending.value || !reportingId.value) return;
  if (!reportReason.value.trim()) {
    reportError.value = t('messages.conversation.reportDialog.reasonRequired');
    return;
  }
  reportSending.value = true;
  reportError.value = null;
  try {
    await api.reportMessage(reportingId.value, { reason: reportReason.value.trim() });
    reportedIds.value.add(reportingId.value);
    reportingId.value = null;
  } catch (err) {
    reportError.value = t('messages.conversation.reportDialog.sendError');
  } finally {
    reportSending.value = false;
  }
}

function readStatus(message: ConversationMessageResponse): string | null {
  if (!isMine(message)) return null;
  if (!message.readReceiptVisible) return null;
  return message.readAt
    ? t('messages.conversation.read', { date: d(new Date(message.readAt), 'long') })
    : t('messages.conversation.unread');
}
</script>

<template>
  <div class="conversation-thread" data-testid="conversation-thread">
    <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
    <p v-else-if="loadError" class="note error" data-testid="conversation-error">{{ loadError }}</p>

    <template v-else>
      <header v-if="conversation" class="head">
        <ConversationAvatar :conversation="conversation" large />
        <div class="titles">
          <router-link v-if="otherProfileLink" class="who" :to="otherProfileLink">{{ title }}</router-link>
          <span v-else class="who static" data-testid="conversation-title">{{ title }}</span>
          <ConversationSubtitle :conversation="conversation" detailed class="sub" />
        </div>
        <template v-if="conversation.kind === 'group'">
          <span v-if="confirmingLeave" class="confirm" role="group" :aria-label="t('messages.conversation.leaveConfirm')">
            <span class="sub">{{ t('messages.conversation.leaveConfirm') }}</span>
            <button type="button" class="danger" :disabled="leaving" data-testid="leave-confirm" @click="leave">{{ t('messages.conversation.leave') }}</button>
            <button type="button" class="secondary" :disabled="leaving" @click="confirmingLeave = false">{{ t('common.buttons.cancel') }}</button>
          </span>
          <button v-else type="button" class="secondary" data-testid="leave-group" @click="confirmingLeave = true">{{ t('messages.conversation.leave') }}</button>
        </template>
      </header>
      <p v-if="leaveError" class="note error">{{ leaveError }}</p>

      <ul ref="threadEl" class="thread">
        <LoadOlder v-if="hasOlder" :loading="loadingOlder" @load="loadOlder" />
        <MessageBubble v-for="message in orderedMessages" :key="message.id" :message="message" :mine="isMine(message)" :show-sender="showSenders">
          <span v-if="readStatus(message)">· {{ readStatus(message) }}</span>
          <button v-if="!reportedIds.has(message.id)" class="report-link" type="button" @click="openReport(message.id)">
            {{ t('messages.conversation.report') }}
          </button>
          <span v-else class="reported">{{ t('messages.conversation.reported') }}</span>
        </MessageBubble>
      </ul>

      <MessageComposer v-model="draft" :sending="sending" @send="send" />
      <p v-if="sendError" class="note error">{{ sendError }}</p>

      <!-- Teleported so it is a sibling of the route modal: the modal hides (inert) while this layer is open on a phone. -->
      <Teleport to="body">
        <div v-if="reportingId" v-phone-hidden="reportLayer.hidden.value" class="report-backdrop" @click.self="reportingId = null">
          <div
            class="report-dialog"
            role="dialog"
            :aria-label="t('messages.conversation.reportDialog.ariaLabel')"
            @keydown.esc.stop="reportingId = null"
          >
            <h2>{{ t('messages.conversation.reportDialog.title') }}</h2>
            <p class="muted">{{ t('messages.conversation.reportDialog.hint') }}</p>
            <label>
              {{ t('messages.conversation.reportDialog.reason') }}
              <input
                v-model="reportReason"
                type="text"
                maxlength="500"
                :placeholder="t('messages.conversation.reportDialog.reasonPlaceholder')"
                @keyup.enter="sendReport"
              />
            </label>
            <p v-if="reportError" class="error">{{ reportError }}</p>
            <div class="row">
              <button type="button" :disabled="reportSending" @click="sendReport">{{ t('messages.conversation.reportDialog.send') }}</button>
              <button type="button" class="secondary" :disabled="reportSending" @click="reportingId = null">
                {{ t('common.buttons.cancel') }}
              </button>
            </div>
          </div>
        </div>
      </Teleport>
    </template>
  </div>
</template>

<style scoped>
.conversation-thread {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  height: 100%;
  padding: 0 16px 16px;
  box-sizing: border-box;
}
.head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  /* Clear of the window's close button at the top right. */
  padding: 14px 40px 12px 0;
  border-bottom: 1px solid var(--panel-border);
}
.titles {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}
.sub {
  color: var(--muted);
  font-size: 12px;
}
.confirm {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.head button {
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 5px 10px;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex: none;
}
.head button.danger {
  background: var(--rival);
  border-color: var(--rival);
  color: #1a1208;
}
.who {
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
  text-decoration: none;
}
.who:hover {
  color: var(--gold);
}
.thread {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.report-link {
  /* inside MessageBubble's meta line (slotted) */
  background: none;
  border: none;
  padding: 0;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
  font: inherit;
}
.reported {
  font-style: italic;
}
.note {
  margin: 0;
  padding: 16px 0;
  color: var(--muted);
  font-size: 13px;
}
.error {
  color: var(--rival);
  font-size: 13px;
}
.report-dialog button {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 8px 14px;
  font-family: inherit;
  font-weight: 600;
  cursor: pointer;
}
.report-dialog button.secondary {
  background: none;
  border: 1px solid var(--panel-border);
  color: var(--text);
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
.report-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  /* Above RouteModal's own backdrop (z-index 60). */
  z-index: 70;
}
.report-dialog {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  padding: 20px;
  width: min(420px, 100%);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.report-dialog h2 {
  margin: 0;
  font-size: 17px;
}
.report-dialog .muted {
  margin: 0;
  color: var(--muted);
}
.report-dialog label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--muted);
}
.report-dialog input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 6px 8px;
  color: var(--text);
  font-family: inherit;
}
.row {
  display: flex;
  gap: 8px;
}
</style>
