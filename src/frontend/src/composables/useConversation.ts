// One conversation with another player: the profile, the messages (loaded, sent, marked read). The one implementation behind
// the Messages window's thread (components/messages/ConversationThread.vue) and the docked Messages panel's thread
// (components/hud/MessagesPanel.vue). Opening a conversation marks it read through stores/messages.ts, which refreshes the
// unread count; sending refreshes the list's last-message preview.
import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../api/client';
import type { MessageResponse, ProfileResponse } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';
import { useUnsavedInput } from './useUnsavedInput';

/** The most a message may hold (the composer's maxlength). */
export const MESSAGE_BODY_MAX = 2000;

export function useConversation(userId: MaybeRefOrGetter<string>) {
  const auth = useAuthStore();
  const messagesStore = useMessagesStore();
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

  const profile = ref<ProfileResponse | null>(null);
  const messages = ref<MessageResponse[]>([]);
  const loading = ref(true);
  const loadError = ref<string | null>(null);

  // Oldest-first for display — the API returns newest-first for paging.
  const ordered = computed(() => [...messages.value].reverse());

  async function load() {
    loading.value = true;
    loadError.value = null;
    profile.value = null;
    messages.value = [];
    const id = toValue(userId);
    try {
      const [other, page] = await Promise.all([api.getProfile(id), api.getConversation(id, { page: 1, pageSize: 50 })]);
      profile.value = other;
      messages.value = page.items;
      void messagesStore.markRead(id);
    } catch (err) {
      loadError.value =
        err instanceof ApiError && err.status === 404 ? t('messages.conversation.noSuchPlayer') : t('messages.conversation.loadError');
    } finally {
      loading.value = false;
    }
  }
  watch(() => toValue(userId), load, { immediate: true });

  const draft = ref('');
  const sending = ref(false);
  const sendError = ref<string | null>(null);
  useUnsavedInput(() => draft.value.trim() !== '');

  /** Sends the draft; true when it went out. */
  async function send(): Promise<boolean> {
    if (sending.value) return false;
    const body = draft.value.trim();
    if (!body) return false;
    sending.value = true;
    sendError.value = null;
    try {
      const message = await api.sendMessage({ recipientUserId: toValue(userId), body });
      messages.value = [message, ...messages.value];
      draft.value = '';
      void messagesStore.load();
      return true;
    } catch (err) {
      sendError.value = err instanceof ApiError ? err.message : t('messages.conversation.sendError');
      return false;
    } finally {
      sending.value = false;
    }
  }

  const isMine = (message: MessageResponse) => message.senderUserId === auth.user?.id;

  return { profile, messages, ordered, loading, loadError, draft, sending, sendError, load, send, isMine };
}
