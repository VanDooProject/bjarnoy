// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConversationThread from './ConversationThread.vue';
import type { MessageResponse, ProfileResponse } from '../../api/types';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { useMessagesStore } from '../../stores/messages';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';

const { getProfile, getConversation, markConversationRead, sendMessage, reportMessage, listConversations } = vi.hoisted(() => ({
  getProfile: vi.fn(),
  getConversation: vi.fn(),
  markConversationRead: vi.fn(),
  sendMessage: vi.fn(),
  reportMessage: vi.fn(),
  listConversations: vi.fn(),
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { getProfile, getConversation, markConversationRead, sendMessage, reportMessage, listConversations },
  };
});

// The thread renders <router-link> for the other player's profile: a real (memory-history) router resolves it to an <a href>.
async function mountThread(userId = 'other-1') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  return mount(ConversationThread, {
    props: { userId },
    global: { plugins: [router, createTestI18n({ messages: enMessages })], stubs: { teleport: true } },
  });
}

function profile(overrides: Partial<ProfileResponse> = {}): ProfileResponse {
  return { id: 'other-1', userName: 'floki', displayName: null, bio: null, createdAt: '2026-01-15T00:00:00Z', settlementCount: 1, ...overrides };
}

function message(overrides: Partial<MessageResponse> = {}): MessageResponse {
  return {
    id: 'msg-1',
    senderUserId: 'other-1',
    recipientUserId: 'user-1',
    body: 'hey there',
    sentAt: '2026-01-16T12:00:00Z',
    readAt: null,
    readReceiptVisible: false,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  markConversationRead.mockResolvedValue({ markedRead: 0 });
  listConversations.mockResolvedValue({ items: [], page: 1, pageSize: 20 });
  useAuthStore().user = { id: 'user-1', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
});

describe('ConversationThread', () => {
  it('loads the thread oldest-first and marks it read', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({
      items: [message({ id: 'msg-2', body: 'second', sentAt: '2026-01-16T12:05:00Z' }), message({ id: 'msg-1', body: 'first' })],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });

    const wrapper = await mountThread();
    await flushPromises();

    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['first', 'second']);
    expect(markConversationRead).toHaveBeenCalledWith('other-1');
  });

  it('drops the unread count of the conversation in the store once it is open', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({ items: [message()], totalCount: 1, page: 1, pageSize: 50 });
    const store = useMessagesStore();
    store.items = [{ otherUserId: 'other-1', otherUserName: 'floki', otherDisplayName: null, lastMessage: message(), unreadCount: 2 }];
    mountThread();
    await flushPromises();
    expect(store.unreadCount).toBe(0);
  });

  it('shows a reply that arrives while the thread is open and marks it read', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({ items: [message({ id: 'msg-1', body: 'first' })], totalCount: 1, page: 1, pageSize: 50 });
    const store = useMessagesStore();
    const row = { otherUserId: 'other-1', otherUserName: 'floki', otherDisplayName: null };
    store.items = [{ ...row, lastMessage: message({ id: 'msg-1' }), unreadCount: 0 }];
    const wrapper = await mountThread();
    await flushPromises();
    expect(markConversationRead).toHaveBeenCalledTimes(1);

    // The store's poll brings the other player's new message into this conversation's row.
    const reply = message({ id: 'msg-2', body: 'a reply', sentAt: '2026-01-16T12:30:00Z' });
    getConversation.mockResolvedValue({ items: [reply, message({ id: 'msg-1', body: 'first' })], totalCount: 2, page: 1, pageSize: 50 });
    store.items = [{ ...row, lastMessage: reply, unreadCount: 1 }];
    await flushPromises();

    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['first', 'a reply']);
    expect(markConversationRead).toHaveBeenCalledTimes(2);
  });

  it('names the other player and links to their profile window', async () => {
    getProfile.mockResolvedValue(profile({ displayName: 'Floki Vilgerdarson' }));
    getConversation.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
    const wrapper = await mountThread();
    await flushPromises();
    const who = wrapper.get('.who');
    expect(who.text()).toBe('Floki Vilgerdarson');
    expect(who.attributes('href')).toBe('/settlement?profile=floki');
  });

  it('sends a message, appends it to the thread and refreshes the list', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
    sendMessage.mockResolvedValue(message({ id: 'msg-new', senderUserId: 'user-1', body: 'hello!' }));

    const wrapper = await mountThread();
    await flushPromises();
    await wrapper.find('textarea').setValue('hello!');
    await wrapper.get('.send').trigger('click');
    await flushPromises();

    expect(sendMessage).toHaveBeenCalledWith({ recipientUserId: 'other-1', body: 'hello!' });
    expect(wrapper.find('.body').text()).toBe('hello!');
    expect(listConversations).toHaveBeenCalled();
  });

  it('caps the composer at 2000 characters', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.get('textarea').attributes('maxlength')).toBe('2000');
  });

  it('lets the recipient report a message, then hides the report link for it', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({ items: [message()], totalCount: 1, page: 1, pageSize: 50 });
    reportMessage.mockResolvedValue({});

    const wrapper = await mountThread();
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
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({
      items: [message({ senderUserId: 'user-1', recipientUserId: 'other-1', readAt: '2026-01-16T13:00:00Z', readReceiptVisible: true })],
      totalCount: 1,
      page: 1,
      pageSize: 50,
    });
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.text()).toContain('Read');
  });

  it('aligns the own messages to the right', async () => {
    getProfile.mockResolvedValue(profile());
    getConversation.mockResolvedValue({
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

  it('says there is no such player on a 404, with no composer', async () => {
    getProfile.mockRejectedValue(new ApiError(404, undefined));
    getConversation.mockRejectedValue(new ApiError(404, undefined));
    const wrapper = await mountThread('nobody');
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-error"]').text()).toBe('No such player.');
    expect(wrapper.find('textarea').exists()).toBe(false);
  });

  it('shows a load error for any other failure', async () => {
    getProfile.mockRejectedValue(new Error('boom'));
    getConversation.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
    const wrapper = await mountThread();
    await flushPromises();
    expect(wrapper.get('[data-testid="conversation-error"]').text()).toBe('Could not load this conversation.');
  });
});
