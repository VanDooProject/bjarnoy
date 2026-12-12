// One conversation (guild chat, group or direct chat): the conversation itself, the messages (loaded, sent, marked read). The one implementation behind
// the Messages window's thread (components/messages/ConversationThread.vue) and the docked Messages panel's thread
// (components/hud/MessagesPanel.vue). Opening a conversation marks it read through stores/messages.ts, which refreshes the
// unread count; sending refreshes the list's last-message preview.
import { computed, nextTick, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../api/client';
import type { ConversationItemResponse, ConversationMessageResponse } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';
import { useUnsavedInput } from './useUnsavedInput';

/** The most a message may hold (the composer's maxlength). */
export const MESSAGE_BODY_MAX = 2000;

/** `scrollEl` is the thread's scroll container (a template ref of the caller): kept at the newest message. */
export function useConversation(conversationId: MaybeRefOrGetter<string>, scrollEl: Ref<HTMLElement | null>) {
  const auth = useAuthStore();
  const messagesStore = useMessagesStore();
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

  const conversation = ref<ConversationItemResponse | null>(null);
  /** Newest first: the newest page (kept fresh) plus the older pages `loadOlder` paged in. */
  const messages = ref<ConversationMessageResponse[]>([]);
  const olderPages = ref<ConversationMessageResponse[]>([]);
  const olderPage = ref(1);
  const totalCount = ref(0);
  const loadingOlder = ref(false);
  /** Other players' names go above their messages in guild chats and groups. */
  const showSenders = computed(() => conversation.value !== null && conversation.value.kind !== 'direct');
  const loading = ref(true);
  const loadError = ref<string | null>(null);

  // Oldest-first for display — the API returns newest-first for paging.
  const all = computed(() => {
    const seen = new Set<string>();
    return [...messages.value, ...olderPages.value].filter((m) => !seen.has(m.id) && seen.add(m.id));
  });
  const ordered = computed(() => [...all.value].reverse());
  const hasOlder = computed(() => all.value.length < totalCount.value);

  async function load() {
    loading.value = true;
    loadError.value = null;
    conversation.value = null;
    messages.value = [];
    olderPages.value = [];
    olderPage.value = 1;
    totalCount.value = 0;
    const id = toValue(conversationId);
    try {
      const [item, page] = await Promise.all([api.getConversation(id), api.getConversationMessages(id, { page: 1, pageSize: 50 })]);
      conversation.value = item;
      messages.value = page.items;
      totalCount.value = page.totalCount;
      void messagesStore.markRead(id);
    } catch (err) {
      loadError.value =
        err instanceof ApiError && err.status === 404 ? t('messages.conversation.noSuchConversation') : t('messages.conversation.loadError');
    } finally {
      loading.value = false;
    }
  }
  watch(() => toValue(conversationId), load, { immediate: true });

  // The newest page again, without clearing the thread: the other player wrote while it is open (the messages store's poll
  // brings their message into this conversation's row), so the reply shows up and is marked read.
  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    const id = toValue(conversationId);
    try {
      const page = await api.getConversationMessages(id, { page: 1, pageSize: 50 });
      if (id === toValue(conversationId)) {
        // New messages push the oldest of the newest page out of it: those stay, with the older pages.
        const freshIds = new Set(page.items.map((m) => m.id));
        const oldest = page.items.at(-1)?.sentAt;
        const pushedOut = messages.value.filter((m) => !freshIds.has(m.id) && oldest !== undefined && m.sentAt < oldest);
        if (pushedOut.length) olderPages.value = [...pushedOut, ...olderPages.value];
        messages.value = page.items;
        totalCount.value = page.totalCount;
        void messagesStore.markRead(id);
      }
    } catch {
      // The next poll tries again.
    } finally {
      refreshing = false;
    }
  }
  const row = computed(() => messagesStore.items.find((c) => c.id === toValue(conversationId)));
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

  /** The next older page, above the loaded ones; the view stays on the message it showed. */
  async function loadOlder() {
    if (loadingOlder.value || !hasOlder.value) return;
    loadingOlder.value = true;
    const id = toValue(conversationId);
    const el = scrollEl.value;
    const before = el?.scrollHeight ?? 0;
    try {
      const page = await api.getConversationMessages(id, { page: olderPage.value + 1, pageSize: 50 });
      if (id !== toValue(conversationId)) return;
      olderPage.value += 1;
      olderPages.value = [...olderPages.value, ...page.items];
      totalCount.value = page.totalCount;
      await nextTick();
      if (el) el.scrollTop += el.scrollHeight - before;
    } catch {
      // The button stays; pressing it again retries.
    } finally {
      loadingOlder.value = false;
    }
  }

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
      const message = await api.sendConversationMessage(toValue(conversationId), { body });
      messages.value = [message, ...messages.value];
      totalCount.value += 1;
      draft.value = '';
      void messagesStore.load();
      return true;
    } catch (err) {
      sendError.value = t('messages.conversation.sendError');
      return false;
    } finally {
      sending.value = false;
    }
  }

  const isMine = (message: ConversationMessageResponse) => message.senderUserId === auth.user?.id;

  return { conversation, showSenders, hasOlder, loadingOlder, loadOlder, messages, ordered, loading, loadError, draft, sending, sendError, load, send, isMine };
}
