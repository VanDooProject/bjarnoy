// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { beforeEach, describe, expect, it } from 'vitest';
import MessagesPanel from './MessagesPanel.vue';
import type { ConversationResponse } from '../../api/types';
import { MESSAGES_PANEL_ROWS } from '../../lib/messages/conversation';
import { useMessagesStore } from '../../stores/messages';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';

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

  it('opens a conversation in the Messages window over the current view', async () => {
    useMessagesStore().items = [conversation(2, 1)];
    await mountPanel(router).get('[data-testid="conversation-row"]').trigger('click');
    await new Promise((resolve) => setTimeout(resolve));
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=u-2');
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
