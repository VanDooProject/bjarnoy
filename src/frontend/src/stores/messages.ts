import { defineStore } from 'pinia';
import { api, ApiError } from '../api/client';
import type { ConversationItemResponse } from '../api/types';
import { sortConversations } from '../lib/messages/conversation';

// How often the unread count and the conversation list re-poll while the HUD is mounted: other players write at unpredictable
// times, so this is a light poll like stores/reports.ts's.
const MESSAGE_POLL_MS = 15000;
/** Conversations per page (the Messages panel shows the newest few, the Messages window pages through the rest). */
export const CONVERSATIONS_PAGE_SIZE = 20;

/**
 * The signed-in player's conversations (guild chat, groups and direct chats in one list), newest message first: the first page,
 * polled while the HUD is mounted (HudNav.vue starts and stops it next to the reports store's), and any older pages the Messages
 * window loaded on top. `unreadCount` is the server's count over every conversation (not just the loaded rows) and drives the
 * Messages icon's badge and the phone chip's.
 */
export const useMessagesStore = defineStore('messages', {
  state: () => ({
    items: [] as ConversationItemResponse[],
    /** Whether the player is in a guild, as far as this client knows: null until it has been asked (guild chat in the list, or the group candidates). */
    inGuild: null as boolean | null,
    /** Ids of the rows the Messages window paged in below the newest page (`loadMore`); the poll keeps those. */
    olderIds: [] as string[],
    /** Conversations that were in the newest page and are not any more (a group left on another device): open threads close. */
    goneIds: [] as string[],
    /** The server's unread total over every conversation. */
    unread: 0,
    /** The newest page was fetched at least once (the empty list is then a real answer, not a pending one). */
    loaded: false,
    /** The last page fetched held a full page, so an older one may exist. */
    hasMore: false,
    /** The highest page fetched so far (the poll only refreshes page 1). */
    page: 1,
    loading: false,
    loadingMore: false,
    /** The last fetch failed (the Messages UI words it, see `messages.loadError`). */
    failed: false,
    /** Newest `load()` call; an older response arriving later is dropped. */
    loadSeq: 0,
    pollHandle: null as ReturnType<typeof setInterval> | null,
  }),
  getters: {
    unreadCount: (state): number => state.unread,
  },
  actions: {
    /**
     * Fetches the newest page and the unread total, and merges the page over the older pages already loaded (a conversation keeps
     * one row, the newest data wins). Only the newest call counts: a response that arrives after a later call started is dropped.
     */
    async load() {
      const seq = ++this.loadSeq;
      this.loading = true;
      try {
        const [result, unread] = await Promise.all([
          api.listConversations({ page: 1, pageSize: CONVERSATIONS_PAGE_SIZE }),
          api.getConversationsUnreadCount(),
        ]);
        if (seq !== this.loadSeq) return;
        const fresh = new Set(result.items.map((c) => c.id));
        // A row that is on neither the fresh newest page nor among the older pages the window paged in has either slid past the
        // newest page (busy chats above it) or is not the player's any more (a group left on another device): ask the server.
        const older = new Set(this.olderIds);
        const kept = this.items.filter((c) => !fresh.has(c.id) && older.has(c.id));
        const missing = this.items.filter((c) => !fresh.has(c.id) && !older.has(c.id));
        const checked = await Promise.all(
          missing.map(async (c) => {
            try {
              return { id: c.id, item: await api.getConversation(c.id), gone: false };
            } catch (err) {
              return { id: c.id, item: c, gone: err instanceof ApiError && err.status === 404 };
            }
          }),
        );
        if (seq !== this.loadSeq) return;
        const gone = checked.filter((c) => c.gone).map((c) => c.id);
        // Back in the newest page (a guild rejoined): not gone any more, or its chat would close the moment it reopens.
        this.goneIds = [...new Set([...this.goneIds, ...gone])].filter((id) => !fresh.has(id));
        const slid = checked.filter((c) => !c.gone);
        this.olderIds = [...this.olderIds, ...slid.map((c) => c.id)];
        this.items = sortConversations([...result.items, ...kept, ...slid.map((c) => c.item)]);
        if (this.items.some((c) => c.kind === 'guild')) this.inGuild = true;
        this.unread = unread.unread;
        if (this.page === 1) this.hasMore = result.items.length >= CONVERSATIONS_PAGE_SIZE;
        this.failed = false;
        this.loaded = true;
      } catch {
        if (seq === this.loadSeq) this.failed = true;
      } finally {
        if (seq === this.loadSeq) this.loading = false;
      }
    },
    /** The next older page, appended. */
    async loadMore() {
      if (this.loadingMore || !this.hasMore) return;
      this.loadingMore = true;
      try {
        const next = this.page + 1;
        const result = await api.listConversations({ page: next, pageSize: CONVERSATIONS_PAGE_SIZE });
        const known = new Set(this.items.map((c) => c.id));
        const added = result.items.filter((c) => !known.has(c.id));
        this.olderIds = [...this.olderIds, ...added.map((c) => c.id)];
        this.items = sortConversations([...this.items, ...added]);
        this.page = next;
        this.hasMore = result.items.length >= CONVERSATIONS_PAGE_SIZE;
      } catch {
        this.failed = true;
      } finally {
        this.loadingMore = false;
      }
    },
    /** Asks the server whether the player is in a guild (the group candidates answer 403 without one), once. */
    async probeGuild() {
      if (this.inGuild !== null) return;
      try {
        await api.getGroupCandidates();
        this.inGuild = true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) this.inGuild = false;
      }
    },
    /** Puts a conversation the list may not hold yet (a new group, a first direct chat) into it. */
    upsert(conversation: ConversationItemResponse) {
      this.goneIds = this.goneIds.filter((id) => id !== conversation.id);
      this.items = sortConversations([conversation, ...this.items.filter((c) => c.id !== conversation.id)]);
    },
    /** Drops a conversation (a group the player left). */
    remove(conversationId: string) {
      this.items = this.items.filter((c) => c.id !== conversationId);
      this.olderIds = this.olderIds.filter((id) => id !== conversationId);
      this.goneIds = [...new Set([...this.goneIds, conversationId])];
    },
    /** Marks one conversation read: the count drops at once, then the list is refreshed from the server. */
    async markRead(conversationId: string) {
      const row = this.items.find((c) => c.id === conversationId);
      if (row) {
        this.unread = Math.max(0, this.unread - row.unreadCount);
        row.unreadCount = 0;
      }
      try {
        await api.markConversationRead(conversationId);
      } catch {
        // The next poll brings the real count back.
      }
      await this.load();
    },
    /** Starts (or restarts) the light background poll the Messages icon's badge relies on. */
    startPolling() {
      this.stopPolling();
      void this.load();
      this.pollHandle = setInterval(() => void this.load(), MESSAGE_POLL_MS);
    },
    stopPolling() {
      if (this.pollHandle) clearInterval(this.pollHandle);
      this.pollHandle = null;
    },
    /** Forgets everything (logout, or another account signing in). */
    reset() {
      this.stopPolling();
      this.$reset();
    },
  },
});
