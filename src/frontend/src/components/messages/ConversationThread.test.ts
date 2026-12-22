// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConversationThread from './ConversationThread.vue';
import type { ConversationItemResponse } from '../../api/types';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { useMessagesStore } from '../../stores/messages';
import { chatMessage as message, conversationItem } from '../../test/messagesFixtures';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';

const { getConversation, getConversationMessages, markConversationRead, sendConversationMessage, reportMessage, listConversations, getConversationsUnreadCount, leaveConversation } =
  vi.hoisted(() => ({
    getConversation: vi.fn(),
    getConversationMessages: vi.fn(),
    markConversationRead: vi.fn(),
    sendConversationMessage: vi.fn(),
    reportMessage: vi.fn(),
    listConversations: vi.fn(),
    getConversationsUnreadCount: vi.fn(),
    leaveConversation: vi.fn(),
  }));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { getConversation, getConversationMessages, markConversationRead, sendConversationMessage, reportMessage, listConversations, getConversationsUnreadCount, leaveConversation },
  };
});

// The thread renders <router-link> for the other player's profile: a real (memory-history) router resolves it to an <a href>.
async function mountThread(conversationId = 'other-1') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  return mount(ConversationThread, {
    props: { conversationId },
    global: { plugins: [router, createTestI18n({ messages: enMessages })], stubs: { teleport: true } },
  });
}

const direct = (over: Partial<ConversationItemResponse> = {}) =>
  conversationItem('other-1', 0, { otherUser: { id: 'other-1', userName: 'floki', displayName: null }, ...over });
const emptyPage = { items: [], totalCount: 0, page: 1, pageSize: 50 };

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  markConversationRead.mockResolvedValue({ markedRead: 0 });
  // The server's list is whatever the store holds: a poll must not change the rows under the test.
  listConversations.mockImplementation(() => Promise.resolve({ items: [...useMessagesStore().items], page: 1, pageSize: 20 }));
  getConversationsUnreadCount.mockResolvedValue({ unread: 0 });
  getConversation.mockResolvedValue(direct());
  useAuthStore().user = { id: 'user-1', userName: 'ragnar', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
});

describe('ConversationThread', () => {
  it('loads the thread oldest-first and marks it read', async () => {
    getConversationMessages.mockResolvedValue({
      items: [message({ id: 'msg-2', body: 'second', sentAt: '2026-01-16T12:05:00Z' }), message({ id: 'msg-1', body: 'first' })],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['first', 'second']);
    expect(getConversationMessages).toHaveBeenCalledWith('other-1', { page: 1, pageSize: 50 });
    expect(markConversationRead).toHaveBeenCalledWith('other-1');
  });

  it('drops the unread count of the conversation in the store once it is open', async () => {
    getConversationMessages.mockResolvedValue({ items: [message()], totalCount: 1, page: 1, pageSize: 50 });
    const store = useMessagesStore();
    store.items = [direct({ unreadCount: 2 })];
    store.unread = 2;
    await mountThread();
    await flushPromises();
    expect(store.unreadCount).toBe(0);
  });

  it('shows a reply that arrives while the thread is open and marks it read', async () => {
    getConversationMessages.mockResolvedValue({ items: [message({ id: 'msg-1', body: 'first' })], totalCount: 1, page: 1, pageSize: 50 });
    const store = useMessagesStore();
    store.items = [direct()];
    const wrapper = await mountThread();
    await flushPromises();
    expect(markConversationRead).toHaveBeenCalledTimes(1);

    // The store's poll brings the other player's new message into this conversation's row.
    getConversationMessages.mockResolvedValue({
      items: [message({ id: 'msg-2', body: 'a reply', sentAt: '2026-01-16T12:30:00Z' }), message({ id: 'msg-1', body: 'first' })],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    store.items = [direct({ unreadCount: 1, lastMessage: { id: 'msg-2', senderUserId: 'other-1', senderName: 'floki', bodyPreview: 'a reply', attachmentCount: 0, sentAt: '2026-01-16T12:30:00Z' } })];
    await flushPromises();

    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['first', 'a reply']);
    expect(markConversationRead).toHaveBeenCalledTimes(2);
  });

  it('names the other player in a direct chat and links to their profile window, without sender names on the bubbles', async () => {
    getConversation.mockResolvedValue(direct({ otherUser: { id: 'other-1', userName: 'floki', displayName: 'Floki Vilgerdarson' } }));
    getConversationMessages.mockResolvedValue({ items: [message()], totalCount: 1, page: 1, pageSize: 50 });
    const wrapper = await mountThread();
    await flushPromises();
    const who = wrapper.get('.who');
    expect(who.text()).toBe('Floki Vilgerdarson');
    expect(who.attributes('href')).toBe('/settlement?profile=floki');
    expect(wrapper.find('[data-testid="message-sender"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="leave-group"]').exists()).toBe(false);
  });

  it('shows the guild name and tag, and the sender name above other players\' messages only', async () => {
    getConversation.mockResolvedValue(conversationItem('gc', 0, { kind: 'guild', memberCount: 12 }));
    getConversationMessages.mockResolvedValue({
      items: [
        message({ id: 'b', senderUserId: 'user-1', senderUserName: 'ragnar', body: 'mine' }),
        message({ id: 'a', senderUserId: 's', senderUserName: 'sigrid', senderDisplayName: 'Sigrid Gull', body: 'theirs', sentAt: '2026-01-16T11:00:00Z' }),
      ],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    const wrapper = await mountThread('gc');
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-title"]').text()).toBe('Guild gc');
    expect(wrapper.text()).toContain('[IRN] · 12 members');
    const senders = wrapper.findAll('[data-testid="message-sender"]');
    expect(senders.map((s) => s.text())).toEqual(['Sigrid Gull']);
    expect(wrapper.find('[data-testid="leave-group"]').exists()).toBe(false);
  });

  it('sends a message to the conversation, appends it to the thread and refreshes the list', async () => {
    getConversationMessages.mockResolvedValue(emptyPage);
    sendConversationMessage.mockResolvedValue(message({ id: 'msg-new', senderUserId: 'user-1', body: 'hello!' }));
    const wrapper = await mountThread();
    await flushPromises();
    await wrapper.find('textarea').setValue('hello!');
    await wrapper.get('.send').trigger('click');
    await flushPromises();
    expect(sendConversationMessage).toHaveBeenCalledWith('other-1', { body: 'hello!' });
    expect(wrapper.find('.body').text()).toBe('hello!');
    expect(listConversations).toHaveBeenCalled();
  });

  it('caps the composer at 2000 characters', async () => {
    getConversationMessages.mockResolvedValue(emptyPage);
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.get('textarea').attributes('maxlength')).toBe('2000');
  });

  it('lets a player report a message in a group chat too, then hides the report link for it', async () => {
    getConversation.mockResolvedValue(conversationItem('grp', 0, { kind: 'group' }));
    getConversationMessages.mockResolvedValue({ items: [message()], totalCount: 1, page: 1, pageSize: 50 });
    reportMessage.mockResolvedValue({});
    const wrapper = await mountThread('grp');
    await flushPromises();
    await wrapper.find('.report-link').trigger('click');
    await wrapper.find('.report-dialog input').setValue('harassment');
    await wrapper.findAll('button').find((b) => b.text() === 'Send report')!.trigger('click');
    await flushPromises();
    expect(reportMessage).toHaveBeenCalledWith('msg-1', { reason: 'harassment' });
    expect(wrapper.find('.report-link').exists()).toBe(false);
    expect(wrapper.text()).toContain('Reported');
  });

  it('shows a read receipt only when the backend marks it visible', async () => {
    getConversationMessages.mockResolvedValue({
      items: [message({ senderUserId: 'user-1', readAt: '2026-01-16T13:00:00Z', readReceiptVisible: true })],
      totalCount: 1,
      page: 1,
      pageSize: 50,
    });
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.text()).toContain('Read');
  });

  it('aligns the own messages to the right', async () => {
    getConversationMessages.mockResolvedValue({
      items: [message({ id: 'b', senderUserId: 'user-1', body: 'mine' }), message({ id: 'a', body: 'theirs', sentAt: '2026-01-16T11:00:00Z' })],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    const wrapper = await mountThread();
    await flushPromises();
    const rows = wrapper.findAll('.bubble-row');
    expect(rows[0]!.classes()).not.toContain('mine');
    expect(rows[1]!.classes()).toContain('mine');
  });

  it('says there is no such conversation on a 404, with no composer', async () => {
    getConversation.mockRejectedValue(new ApiError(404, undefined));
    getConversationMessages.mockRejectedValue(new ApiError(404, undefined));
    const wrapper = await mountThread('nobody');
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-error"]').text()).toBe('No such conversation.');
    expect(wrapper.find('textarea').exists()).toBe(false);
  });

  it('shows a load error for any other failure', async () => {
    getConversation.mockRejectedValue(new Error('boom'));
    getConversationMessages.mockResolvedValue(emptyPage);
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-error"]').text()).toBe('Could not load this conversation.');
  });
});

describe('ConversationThread in a group', () => {
  beforeEach(() => {
    getConversation.mockResolvedValue(conversationItem('grp', 0, { kind: 'group', name: 'Skarvnes pact', memberCount: 3 }));
    getConversationMessages.mockResolvedValue(emptyPage);
  });

  it('shows the group name and player count', async () => {
    const wrapper = await mountThread('grp');
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-title"]').text()).toBe('Skarvnes pact');
    expect(wrapper.text()).toContain('3 players');
  });

  it('asks before leaving, leaves, drops the group from the list and tells the window', async () => {
    leaveConversation.mockResolvedValue(undefined);
    const store = useMessagesStore();
    store.items = [conversationItem('grp', 0, { kind: 'group' })];
    const wrapper = await mountThread('grp');
    await flushPromises();
    await wrapper.get('[data-testid="leave-group"]').trigger('click');
    expect(leaveConversation).not.toHaveBeenCalled();
    await wrapper.get('[data-testid="leave-confirm"]').trigger('click');
    await flushPromises();
    expect(leaveConversation).toHaveBeenCalledWith('grp');
    expect(store.items).toEqual([]);
    expect(wrapper.emitted('left')).toHaveLength(1);
  });

  it('keeps the thread and shows the error when leaving fails', async () => {
    leaveConversation.mockRejectedValue(new ApiError(400, { title: 'Only a group can be left.' }));
    const wrapper = await mountThread('grp');
    await flushPromises();
    await wrapper.get('[data-testid="leave-group"]').trigger('click');
    await wrapper.get('[data-testid="leave-confirm"]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('left')).toBeUndefined();
    // The UI words it, never the server's text.
    expect(wrapper.text()).toContain('Could not leave the group.');
    expect(wrapper.text()).not.toContain('Only a group can be left.');
  });
});

describe('ConversationThread older messages', () => {
  const page = (ids: string[], totalCount: number) => ({
    // m0 is the oldest: the time follows the number in the id.
    items: ids.map((id) => message({ id, body: id, sentAt: `2026-01-16T12:${10 + Number(id.slice(1))}:00Z` })),
    totalCount,
    page: 1,
    pageSize: 50,
  });

  it('offers "Load older messages" only while there are older ones, pages them in above the loaded ones and keeps them through a refresh', async () => {
    getConversationMessages.mockResolvedValueOnce(page(['m3', 'm2'], 4));
    const store = useMessagesStore();
    store.items = [direct()];
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.find('[data-testid="load-older"]').exists()).toBe(true);

    getConversationMessages.mockResolvedValueOnce(page(['m1', 'm0'], 4));
    await wrapper.get('[data-testid="load-older"]').trigger('click');
    await flushPromises();
    expect(getConversationMessages).toHaveBeenLastCalledWith('other-1', { page: 2, pageSize: 50 });
    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(wrapper.find('[data-testid="load-older"]').exists()).toBe(false);

    // A new message arrives: the refresh of the newest page leaves the older ones in place.
    getConversationMessages.mockResolvedValue(page(['m4', 'm3'], 5));
    store.items = [direct({ unreadCount: 1, lastMessage: { id: 'm4', senderUserId: 'other-1', senderName: 'floki', bodyPreview: 'm4', attachmentCount: 0, sentAt: '2026-01-16T13:00:00Z' } })];
    await flushPromises();
    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  });
});
