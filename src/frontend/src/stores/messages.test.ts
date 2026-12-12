// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { conversationItem } from '../test/messagesFixtures';
import { CONVERSATIONS_PAGE_SIZE, useMessagesStore } from './messages';

const api = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  getGroupCandidates: vi.fn(),
  getConversationsUnreadCount: vi.fn(),
  markConversationRead: vi.fn(),
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api };
});

const conversation = (id: string, unread = 0, sentAt = '2026-01-01T00:00:00Z') =>
  conversationItem(id, unread, { lastMessage: { id: `m-${id}`, senderUserId: id, senderName: id, bodyPreview: 'hi', attachmentCount: 0, sentAt } });

describe('messages store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
    api.getConversationsUnreadCount.mockResolvedValue({ unread: 0 });
  });

  it('takes the unread total from the server, not from the loaded rows', async () => {
    api.getConversationsUnreadCount.mockResolvedValue({ unread: 7 });
    api.listConversations.mockResolvedValue({ items: [conversation('a', 2), conversation('b', 0), conversation('c', 1)], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    expect(store.unreadCount).toBe(7);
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
    expect(store.items.map((c) => c.id).filter((id) => id === 'u0')).toHaveLength(1);
    expect(store.items.at(-1)?.id).toBe('old');
    expect(store.hasMore).toBe(false);
  });

  it('keeps the older pages when the poll refreshes the newest one', async () => {
    const first = Array.from({ length: CONVERSATIONS_PAGE_SIZE }, (_, i) => conversation(`u${i}`));
    api.listConversations.mockResolvedValueOnce({ items: first, page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    const store = useMessagesStore();
    await store.load();
    api.listConversations.mockResolvedValueOnce({ items: [conversation('old')], page: 2, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.loadMore();
    api.getConversationsUnreadCount.mockResolvedValueOnce({ unread: CONVERSATIONS_PAGE_SIZE });
    api.listConversations.mockResolvedValueOnce({ items: first.map((c) => ({ ...c, unreadCount: 1 })), page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    expect(store.items.some((c) => c.id === 'old')).toBe(true);
    expect(store.unreadCount).toBe(CONVERSATIONS_PAGE_SIZE);
  });

  it('marking a conversation read drops its count at once and refreshes the list', async () => {
    api.getConversationsUnreadCount.mockResolvedValueOnce({ unread: 3 });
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
    expect(store.items.map((c) => c.id)).toEqual(['new']);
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

  it('sorts guild chats, groups and direct chats into one list by newest message', async () => {
    api.listConversations.mockResolvedValue({
      items: [
        conversation('direct-old', 0, '2026-01-01T10:00:00Z'),
        conversationItem('guild', 0, { kind: 'guild', lastMessage: { ...conversation('x').lastMessage!, sentAt: '2026-01-03T10:00:00Z' } }),
        conversationItem('group', 0, { kind: 'group', lastMessage: { ...conversation('x').lastMessage!, sentAt: '2026-01-02T10:00:00Z' } }),
        conversationItem('quiet', 0, { lastMessage: null, createdAt: '2026-01-04T10:00:00Z' }),
      ],
      page: 1,
      pageSize: CONVERSATIONS_PAGE_SIZE,
    });
    const store = useMessagesStore();
    await store.load();
    expect(store.items.map((c) => c.id)).toEqual(['quiet', 'guild', 'group', 'direct-old']);
  });

  it('puts a new conversation first and drops a left one', () => {
    const store = useMessagesStore();
    store.items = [conversation('a', 0, '2026-01-01T00:00:00Z')];
    store.upsert(conversationItem('g', 0, { kind: 'group', lastMessage: null, createdAt: '2026-02-01T00:00:00Z' }));
    expect(store.items.map((c) => c.id)).toEqual(['g', 'a']);
    store.remove('g');
    expect(store.items.map((c) => c.id)).toEqual(['a']);
  });

  it('drops a row the newest page no longer holds once the server says it is not the player\'s any more, and closes threads on it', async () => {
    const store = useMessagesStore();
    store.items = [conversation('a'), conversation('left-elsewhere')];
    api.listConversations.mockResolvedValue({ items: [conversation('a')], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    api.getConversation.mockRejectedValue(new ApiError(404, undefined));
    await store.load();
    expect(store.items.map((c) => c.id)).toEqual(['a']);
    expect(store.goneIds).toEqual(['left-elsewhere']);
  });

  it('keeps a row that only slid past the newest page (the server still knows it) and the rows the window paged in', async () => {
    const store = useMessagesStore();
    store.items = [conversation('a'), conversation('slid'), conversation('paged')];
    store.olderIds = ['paged'];
    api.listConversations.mockResolvedValue({ items: [conversation('a')], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    api.getConversation.mockResolvedValue(conversation('slid'));
    await store.load();
    expect(store.items.map((c) => c.id).sort()).toEqual(['a', 'paged', 'slid']);
    expect(store.goneIds).toEqual([]);
    expect(api.getConversation).toHaveBeenCalledTimes(1);
    expect(api.getConversation).toHaveBeenCalledWith('slid');
  });

  it('checks a row that slid off the newest page once, not on every poll', async () => {
    const store = useMessagesStore();
    store.items = [conversation('a'), conversation('slid')];
    api.listConversations.mockResolvedValue({ items: [conversation('a')], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    api.getConversation.mockResolvedValue(conversation('slid'));
    await store.load();
    await store.load();
    await store.load();
    expect(api.getConversation).toHaveBeenCalledTimes(1);
    expect(store.items.map((c) => c.id).sort()).toEqual(['a', 'slid']);
    expect(store.olderIds).toEqual(['slid']);
  });

  it('forgets that a conversation is gone once it is back in the newest page (a guild rejoined)', async () => {
    const store = useMessagesStore();
    store.goneIds = ['back', 'still-gone'];
    api.listConversations.mockResolvedValue({ items: [conversation('back')], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    expect(store.goneIds).toEqual(['still-gone']);
  });

  it('knows the player is in a guild from the guild chat, or asks the server once (403: no guild)', async () => {
    const store = useMessagesStore();
    api.listConversations.mockResolvedValue({ items: [conversationItem('gc', 0, { kind: 'guild' })], page: 1, pageSize: CONVERSATIONS_PAGE_SIZE });
    await store.load();
    expect(store.inGuild).toBe(true);

    const other = (setActivePinia(createPinia()), useMessagesStore());
    api.getGroupCandidates.mockRejectedValue(new ApiError(403, undefined));
    await other.probeGuild();
    await other.probeGuild();
    expect(other.inGuild).toBe(false);
    expect(api.getGroupCandidates).toHaveBeenCalledTimes(1);
  });
});
