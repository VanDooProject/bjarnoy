// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationResponse } from '../api/types';
import { CONVERSATIONS_PAGE_SIZE, useMessagesStore } from './messages';

const api = vi.hoisted(() => ({
  listConversations: vi.fn(),
  markConversationRead: vi.fn(),
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api };
});

function conversation(id: string, unread = 0, sentAt = '2026-01-01T00:00:00Z'): ConversationResponse {
  return {
    otherUserId: id,
    otherUserName: id,
    otherDisplayName: null,
    unreadCount: unread,
    lastMessage: { id: `m-${id}`, senderUserId: id, recipientUserId: 'me', body: 'hi', sentAt, readAt: null, readReceiptVisible: false },
  };
}

describe('messages store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
  });

  it('sums the unread counts of the loaded conversations', async () => {
    api.listConversations.mockResolvedValue({ items: [conversation('a', 2), conversation('b', 0), conversation('c', 1)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    expect(store.unreadCount).toBe(3);
    expect(store.loaded).toBe(true);
    expect(store.hasMore).toBe(false);
  });

  it('appends an older page without duplicating a conversation the newest page already holds', async () => {
    const first = Array.from({ length: CONVERSATIONS_PAGE_SIZE }, (_, i) => conversation(`u${i}`));
    api.listConversations.mockResolvedValueOnce({ items: first, page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    expect(store.hasMore).toBe(true);
    api.listConversations.mockResolvedValueOnce({ items: [conversation('u0'), conversation('old')], page: 2, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.loadMore();
    expect(store.items.map((c) => c.otherUserId).filter((id) => id === 'u0')).toHaveLength(1);
    expect(store.items.at(-1)?.otherUserId).toBe('old');
    expect(store.hasMore).toBe(false);
  });

  it('keeps the older pages when the poll refreshes the newest one', async () => {
    const first = Array.from({ length: CONVERSATIONS_PAGE_SIZE }, (_, i) => conversation(`u${i}`));
    api.listConversations.mockResolvedValueOnce({ items: first, page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    api.listConversations.mockResolvedValueOnce({ items: [conversation('old')], page: 2, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.loadMore();
    api.listConversations.mockResolvedValueOnce({ items: first.map((c) => ({ ...c, unreadCount: 1 })), page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    expect(store.items.some((c) => c.otherUserId === 'old')).toBe(true);
    expect(store.unreadCount).toBe(CONVERSATIONS_PAGE_SIZE);
  });

  it('marking a conversation read drops its count at once and refreshes the list', async () => {
    api.listConversations.mockResolvedValueOnce({ items: [conversation('a', 3)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    api.markConversationRead.mockResolvedValue({ markedRead: 3 });
    api.listConversations.mockResolvedValueOnce({ items: [conversation('a', 0)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const done = store.markRead('a');
    expect(store.unreadCount).toBe(0);
    await done;
    expect(api.markConversationRead).toHaveBeenCalledWith('a');
    expect(api.listConversations).toHaveBeenCalledTimes(2);
  });

  it('drops a response that arrives after a newer load started', async () => {
    let resolveOld!: (v: unknown) => void;
    api.listConversations.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    const store = useMessagesStore();
    const stale = store.load();
    api.listConversations.mockResolvedValueOnce({ items: [conversation('a', 0)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    resolveOld({ items: [conversation('a', 5)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await stale;
    expect(store.unreadCount).toBe(0);
    expect(store.loading).toBe(false);
  });

  it('refreshes after marking read even when the conversation was not in the list', async () => {
    const store = useMessagesStore();
    api.markConversationRead.mockResolvedValue({ markedRead: 1 });
    api.listConversations.mockResolvedValueOnce({ items: [conversation('new', 0)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.markRead('new');
    expect(api.listConversations).toHaveBeenCalledTimes(1);
    expect(store.items.map((c) => c.otherUserId)).toEqual(['new']);
  });

  it('flags a failed fetch and clears the flag on the next success', async () => {
    const store = useMessagesStore();
    api.listConversations.mockRejectedValueOnce(new Error('offline'));
    await store.load();
    expect(store.failed).toBe(true);
    api.listConversations.mockResolvedValueOnce({ items: [], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    expect(store.failed).toBe(false);
  });

  it('stops polling and forgets everything on reset', async () => {
    api.listConversations.mockResolvedValue({ items: [conversation('a', 1)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    store.startPolling();
    await vi.waitFor(() => expect(store.loaded).toBe(true));
    store.reset();
    expect(store.pollHandle).toBeNull();
    expect(store.items).toEqual([]);
  });
});
