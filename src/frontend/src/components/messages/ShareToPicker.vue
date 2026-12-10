<script setup lang="ts">
// "Share to": the dialog both share entry points open (the Reports window's selection and the docked Reports panel's row button).
// Pick a chat from the mixed conversation list, see what will be sent (one report, or several as one collapsed group that
// expands), add an optional note and send. Then the Messages window opens on that chat.
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { api } from '../../api/client';
import { useUnsavedInput } from '../../composables/useUnsavedInput';
import { usePhoneLayer, vPhoneHidden } from '../../composables/usePhoneLayer';
import type { MessageSchema } from '../../i18n/schema';
import { shareRequestOf } from '../../lib/messages/reportCards';
import { messagesLocation } from '../../lib/modalRoute';
import type { ReportAttachmentSummary } from '../../api/types';
import type { InboxItem } from '../../lib/units/inbox';
import { useMessagesStore } from '../../stores/messages';
import { useWorldStore } from '../../stores/world';
import { MESSAGE_BODY_MAX } from '../../composables/useConversation';
import ConversationRow from './ConversationRow.vue';
import ReportCard from './ReportCard.vue';
import ReportCardGroup from './ReportCardGroup.vue';

const props = defineProps<{ items: InboxItem[] }>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();
const messages = useMessagesStore();
const world = useWorldStore();

// What will be sent, as the server builds the cards (the same code that builds them in the chat once sent).
const cards = ref<ReportAttachmentSummary[] | null>(null);
const previewFailed = ref(false);
const shares = computed(() => (world.worldId ? props.items.map((item) => shareRequestOf(item, world.worldId!)) : []));
async function loadPreview() {
  previewFailed.value = false;
  try {
    cards.value = await api.previewSharedReports(shares.value);
  } catch {
    previewFailed.value = true;
  }
}
onMounted(loadPreview);
const targetId = ref<string | null>(null);
const note = ref('');
const sending = ref(false);
const error = ref<string | null>(null);
useUnsavedInput(() => note.value.trim() !== '');
// A layer on the phone stack: whatever is below hides (inert) while the dialog is open.
const layer = usePhoneLayer(computed(() => true));

if (!messages.loaded) void messages.load();

async function send() {
  if (sending.value || !targetId.value || !world.worldId) return;
  sending.value = true;
  error.value = null;
  try {
    await api.sendConversationMessage(targetId.value, {
      body: note.value.trim() || undefined,
      reports: shares.value,
    });
    void messages.load();
    const id = targetId.value;
    emit('close');
    void router.push(messagesLocation(router, id));
  } catch {
    error.value = t('messages.share.error');
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-phone-hidden="layer.hidden.value" class="share-backdrop" @click.self="emit('close')">
      <div class="share-dialog" role="dialog" :aria-label="t('messages.share.title')" data-testid="share-picker" @keydown.esc.stop="emit('close')">
        <h2>{{ t('messages.share.title') }}</h2>
        <div class="chats" data-testid="share-chats">
          <p v-if="!messages.loaded" class="note">{{ t('common.states.loading') }}</p>
          <p v-else-if="messages.items.length === 0" class="note">{{ t('messages.share.noChats') }}</p>
          <ConversationRow
            v-for="conversation in messages.items"
            :key="conversation.id"
            :conversation="conversation"
            compact
            :selected="conversation.id === targetId"
            @open="targetId = conversation.id"
          />
        </div>
        <div class="preview" data-testid="share-preview">
          <p v-if="previewFailed" class="note error">
            {{ t('messages.share.previewError') }}
            <button type="button" class="retry" data-testid="share-preview-retry" @click="loadPreview">{{ t('messages.newGroup.retry') }}</button>
          </p>
          <p v-else-if="!cards" class="note">{{ t('common.states.loading') }}</p>
          <ReportCard v-else-if="cards.length === 1" :summary="cards[0]!" preview />
          <ReportCardGroup v-else-if="cards.length > 1" :summaries="cards" preview />
        </div>
        <div class="note-row">
          <input v-model="note" type="text" :maxlength="MESSAGE_BODY_MAX" :placeholder="t('messages.share.notePlaceholder')" :aria-label="t('messages.share.notePlaceholder')" data-testid="share-note" @keydown.enter.prevent="send" />
          <button type="button" class="send" :disabled="!targetId || sending" data-testid="share-send" @click="send">{{ t('messages.conversation.send') }}</button>
        </div>
        <p v-if="error" class="note error" data-testid="share-error">{{ error }}</p>
        <button type="button" class="cancel" @click="emit('close')">{{ t('common.buttons.cancel') }}</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.share-backdrop {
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
.share-dialog {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  padding: 18px;
  width: min(420px, 100%);
  max-height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  color: var(--text);
}
h2 {
  margin: 0;
  font-size: 17px;
}
.chats {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
}
.note {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
}
.error {
  color: var(--rival);
}
.retry {
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 3px 8px;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.note-row {
  display: flex;
  gap: 6px;
}
.note-row input {
  flex: 1 1 auto;
  min-width: 0;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  font: inherit;
}
.send {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 8px 14px;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.send:disabled {
  opacity: 0.5;
  cursor: default;
}
.cancel {
  align-self: flex-start;
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 6px 12px;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
</style>
