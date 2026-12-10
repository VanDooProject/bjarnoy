// One conversation with another player: the profile, the messages (loaded, sent, marked read). The one implementation behind
// the Messages window's thread (components/messages/ConversationThread.vue) and the docked Messages panel's thread
// (components/hud/MessagesPanel.vue). Opening a conversation marks it read through stores/messages.ts, which refreshes the
// unread count; sending refreshes the list's last-message preview.
import { computed, nextTick, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../api/client';
import type { MessageResponse, ProfileResponse } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';
import { useUnsavedInput } from './useUnsavedInput';

/** The most a message may hold (the composer's maxlength). */
export const MESSAGE_BODY_MAX = 2000;

/** `scrollEl` is the thread's scroll container (a template ref of the caller): kept at the newest message. */
export function useConversation(userId: MaybeRefOrGetter<string>, scrollEl: Ref<HTMLElement | null>) {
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

  // The newest page again, without clearing the thread: the other player wrote while it is open (the messages store's poll
  // brings their message into this conversation's row), so the reply shows up and is marked read.
  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    const id = toValue(userId);
    try {
      const page = await api.getConversation(id, { page: 1, pageSize: 50 });
      if (id === toValue(userId)) {
        messages.value = page.items;
        void messagesStore.markRead(id);
      }
    } catch {
      // The next poll tries again.
    } finally {
      refreshing = false;
    }
  }
  const row = computed(() => messagesStore.items.find((c) => c.otherUserId === toValue(userId)));
  watch(
    () => [row.value?.lastMessage?.id, row.value?.unreadCount],
    () => {
      const r = row.value;
      if (!r || loading.value || loadError.value) return;
      if (r.unreadCount > 0 || (r.lastMessage && r.lastMessage.id !== messages.value[0]?.id)) void refresh();
    },
  );

  // Kept at the newest message when the thread loads, grows or a message goes out.
  async function scrollToEnd() {
    await nextTick();
    if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
  }
  watch([loading, () => messages.value.length], scrollToEnd);

  const draft = ref('');
  const sending = ref(false);
  const sendError = ref<string | null>(null);
  useUnsavedInput(() => draft.value.trim() !== '');

  /** Sends the draft and scrolls to it; true when it went out. */
  async function send(): Promise<boolean> {
    const sent = await sendDraft();
    if (sent) void scrollToEnd();
    return sent;
  }
  async function sendDraft(): Promise<boolean> {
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
