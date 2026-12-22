// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MessagesPanel from './MessagesPanel.vue';
import { chatMessage, conversationItem } from '../../test/messagesFixtures';
import { MESSAGES_PANEL_ROWS } from '../../lib/messages/conversation';
import { useAuthStore } from '../../stores/auth';
import { useHudPrefsStore } from '../../stores/hudPrefs';
import { useMessagesStore } from '../../stores/messages';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';

const { getConversation, getConversationMessages, markConversationRead, sendConversationMessage, listConversations, getConversationsUnreadCount } = vi.hoisted(() => ({
  getConversation: vi.fn(),
  getConversationMessages: vi.fn(),
  markConversationRead: vi.fn(),
  sendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  getConversationsUnreadCount: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { getConversation, getConversationMessages, markConversationRead, sendConversationMessage, listConversations, getConversationsUnreadCount } };
});

function conversation(n: number, unread: number) {
  return conversationItem(`u-${n}`, unread, {
    otherUser: { id: `u-${n}`, userName: `user${n}`, displayName: n === 1 ? 'Floki Vilgerdarson' : null },
    lastMessage: { id: `m-${n}`, senderUserId: `u-${n}`, senderName: `user${n}`, bodyPreview: `message ${n}`, attachmentCount: 0, sentAt: '2026-01-10T12:00:00Z' },
  });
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
    getConversation.mockImplementation((id: string) => Promise.resolve(conversation(Number(id.slice(2)), 0)));
    getConversationMessages.mockResolvedValue({
      items: [
        chatMessage({ id: 'b', senderUserId: 'me', senderUserName: 'ragnar', body: 'mine', sentAt: '2026-01-10T12:05:00Z' }),
        chatMessage({ id: 'a', senderUserId: 'u-2', senderUserName: 'user2', body: 'theirs', sentAt: '2026-01-10T12:00:00Z' }),
      ],
      totalCount: 2,
      page: 1,
      pageSize: 50,
    });
    getConversationsUnreadCount.mockResolvedValue({ unread: 0 });
    markConversationRead.mockResolvedValue({ markedRead: 1 });
    // The server's list is whatever the store holds: a poll must not make rows disappear.
    listConversations.mockImplementation(() => Promise.resolve({ items: [...useMessagesStore().items], page: 1, pageSize: 20 }));
    useAuthStore().user = { id: 'me', userName: 'ragnar', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
  });

  it('lists only the newest conversations with name, last message and unread pill, and the unread total in the header', () => {
    useMessagesStore().items = [1, 2, 3, 4, 5, 6, 7].map((n) => conversation(n, n === 1 ? 2 : n === 2 ? 1 : 0));
    useMessagesStore().unread = 3;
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
    sendConversationMessage.mockResolvedValue(chatMessage({ id: 'new', senderUserId: 'me', body: 'ok!', sentAt: '2026-01-10T13:00:00Z' }));
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="message-input"]').setValue('ok!');
    await wrapper.get('[data-testid="message-send"]').trigger('click');
    await flushPromises();
    expect(sendConversationMessage).toHaveBeenCalledWith('u-2', { body: 'ok!' });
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

  it('closes an open thread when its conversation is gone, e.g. a group left on another device', async () => {
    useMessagesStore().items = [conversation(2, 0)];
    const wrapper = mountPanel(router);
    await wrapper.get('[data-testid="conversation-row"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="messages-panel-thread"]').exists()).toBe(true);
    useMessagesStore().remove('u-2');
    await flushPromises();
    expect(wrapper.find('[data-testid="messages-panel-thread"]').exists()).toBe(false);
  });
});
