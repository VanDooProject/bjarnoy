// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MessagesPanel from './MessagesPanel.vue';
import type { ConversationResponse } from '../../api/types';
import { MESSAGES_PANEL_ROWS } from '../../lib/messages/conversation';
import { useAuthStore } from '../../stores/auth';
import { useHudPrefsStore } from '../../stores/hudPrefs';
import { useMessagesStore } from '../../stores/messages';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';

const { getProfile, getConversation, markConversationRead, sendMessage, listConversations } = vi.hoisted(() => ({
  getProfile: vi.fn(),
  getConversation: vi.fn(),
  markConversationRead: vi.fn(),
  sendMessage: vi.fn(),
  listConversations: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { getProfile, getConversation, markConversationRead, sendMessage, listConversations } };
});

function conversation(n: number, unread: number): ConversationResponse {
  return {
    otherUserId: `u-${n}`,
    otherUserName: `user${n}`,
    otherDisplayName: n === 1 ? 'Floki Vilgerdarson' : null,
    unreadCount: unread,
    lastMessage: { id: `m-${n}`, senderUserId: `u-${n}`, recipientUserId: 'me', body: `message ${n}`, sentAt: '2026-01-10T12:00:00Z', readAt: null, readReceiptVisible: false },
  };
}

function mountPanel(router: Router) {
  return mount(MessagesPanel, { global: { plugins: [router, createTestI18n({ messages: enMessages })] } });
}

describe('MessagesPanel', () => {
  let router: Router;
  beforeEach(async () => {
    setActivePinia(createPinia());
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
    await router.push('/settlement');
    vi.clearAllMocks();
    getProfile.mockImplementation((id: string) => Promise.resolve({ id, userName: `user${id.slice(2)}`, displayName: id === 'u-1' ? 'Floki Vilgerdarson' : null, bio: null, createdAt: '2026-01-15T00:00:00Z', settlementCount: 1 }));
    getConversation.mockResolvedValue({
      items: [
        { id: 'b', senderUserId: 'me', recipientUserId: 'u-2', body: 'mine', sentAt: '2026-01-10T12:05:00Z', readAt: null, readReceiptVisible: false },
        { id: 'a', senderUserId: 'u-2', recipientUserId: 'me', body: 'theirs', sentAt: '2026-01-10T12:00:00Z', readAt: null, readReceiptVisible: false },
      ],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    markConversationRead.mockResolvedValue({ markedRead: 1 });
    listConversations.mockResolvedValue({ items: [], page: 1, pageSize: 20 });
    useAuthStore().user = { id: 'me', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
  });

  it('lists only the newest conversations with name, last message and unread pill, and the unread total in the header', () => {
    useMessagesStore().items = [1, 2, 3, 4, 5, 6, 7].map((n) => conversation(n, n === 1 ? 2 : n === 2 ? 1 : 0));
    const wrapper = mountPanel(router);
    const rows = wrapper.findAll('[data-testid="conversation-row"]');
    expect(rows).toHaveLength(MESSAGES_PANEL_ROWS);
    expect(rows[0]!.text()).toContain('Floki Vilgerdarson');
    expect(rows[0]!.text()).toContain('message 1');
    expect(rows[0]!.get('[data-testid="conversation-unread"]').text()).toContain('2');
    expect(rows[2]!.find('[data-testid="conversation-unread"]').exists()).toBe(false);
    expect(wrapper.get('.unread-count').text()).toBe('3 unread');
  });

  it('has no unread count in the header when everything is read', () => {
    useMessagesStore().items = [conversation(1, 0)];
    expect(mountPanel(router).find('.unread-count').exists()).toBe(false);
  });

  it('switches the panel itself to the thread, with the name, the messages oldest-first and a reply box', async () => {
    useMessagesStore().items = [conversation(2, 1)];
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement');
    expect(wrapper.find('[data-testid="conversation-row"]').exists()).toBe(false);
    expect(wrapper.get('.status-card-title').text()).toBe('user2');
    expect(wrapper.findAll('.body').map((b) => b.text())).toEqual(['theirs', 'mine']);
    expect(wrapper.findAll('[data-testid="message-bubble"]')[1]!.classes()).toContain('mine');
    expect(wrapper.find('[data-testid="message-input"]').element.tagName).toBe('INPUT');
    // Opening it marks it read: the unread count drops.
    expect(markConversationRead).toHaveBeenCalledWith('u-2');
    expect(useMessagesStore().unreadCount).toBe(0);
  });

  it('goes back to the list from the back arrow, and the expand button opens the window on the open conversation', async () => {
    useMessagesStore().items = [conversation(2, 0)];
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="messages-panel-back"]').attributes('aria-label')).toBe('Back to messages');
    await wrapper.get('[data-testid="messages-panel-expand"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=u-2');
    await wrapper.get('[data-testid="messages-panel-back"]').trigger('click');
    expect(wrapper.find('[data-testid="messages-panel-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="conversation-row"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="messages-panel-back"]').exists()).toBe(false);
  });

  it('sends a reply from the panel', async () => {
    useMessagesStore().items = [conversation(2, 0)];
    sendMessage.mockResolvedValue({ id: 'new', senderUserId: 'me', recipientUserId: 'u-2', body: 'ok!', sentAt: '2026-01-10T13:00:00Z', readAt: null, readReceiptVisible: false });
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="message-input"]').setValue('ok!');
    await wrapper.get('[data-testid="message-send"]').trigger('click');
    await flushPromises();
    expect(sendMessage).toHaveBeenCalledWith({ recipientUserId: 'u-2', body: 'ok!' });
    expect(wrapper.findAll('.body').map((b) => b.text()).at(-1)).toBe('ok!');
    expect((wrapper.get('[data-testid="message-input"]').element as HTMLInputElement).value).toBe('');
  });

  it('returns to the list when the panel is collapsed', async () => {
    useMessagesStore().items = [conversation(2, 0)];
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    useHudPrefsStore().toggleCollapsed('messages');
    await flushPromises();
    expect(wrapper.find('[data-testid="messages-panel-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="conversation-row"]').exists()).toBe(true);
  });

  it('opens the whole list from the expand button in the header, with no footer row', async () => {
    useMessagesStore().items = [conversation(2, 1)];
    const wrapper = mountPanel(router);
    expect(wrapper.find('.all').exists()).toBe(false);
    expect(wrapper.get('[data-testid="messages-panel-expand"]').attributes('aria-label')).toBe('Open messages');
    await wrapper.get('[data-testid="messages-panel-expand"]').trigger('click');
    await new Promise((resolve) => setTimeout(resolve));
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages');
  });
});
