// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MessagesModal from './MessagesModal.vue';
import type { ConversationResponse } from '../../api/types';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enProfile from '../../i18n/locales/en/profile.json';

const { listConversations, getProfile, getConversation, markConversationRead } = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getProfile: vi.fn(),
  getConversation: vi.fn(),
  markConversationRead: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { listConversations, getProfile, getConversation, markConversationRead } };
});

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../composables/useMediaQuery', async () => {
  const { ref } = await import('vue');
  return { useMediaQuery: () => ref(mobile.value) };
});

function conversation(id: string, unread = 0): ConversationResponse {
  return {
    otherUserId: id,
    otherUserName: `user-${id}`,
    otherDisplayName: null,
    unreadCount: unread,
    lastMessage: { id: `m-${id}`, senderUserId: id, recipientUserId: 'me', body: `hi from ${id}`, sentAt: '2026-01-16T12:00:00Z', readAt: null, readReceiptVisible: false },
  };
}

async function mountModal(path: string): Promise<{ wrapper: ReturnType<typeof mount>; router: Router }> {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(MessagesModal, {
    global: { plugins: [router, createTestI18n({ messages: enMessages, profile: enProfile })], stubs: { teleport: true } },
  });
  await flushPromises();
  return { wrapper, router };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mobile.value = false;
  listConversations.mockResolvedValue({ items: [conversation('a', 2), conversation('b')], page: 1, pageSize: 20 });
  getProfile.mockImplementation((id: string) => Promise.resolve({ id, userName: `user-${id}`, displayName: null, bio: null, createdAt: '2026-01-15T00:00:00Z', settlementCount: 1 }));
  getConversation.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
  markConversationRead.mockResolvedValue({ markedRead: 0 });
  useAuthStore().user = { id: 'me', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
});

describe('MessagesModal on desktop', () => {
  it('shows the list and a "Pick a conversation" note when none is open', async () => {
    const { wrapper } = await mountModal('/settlement?messages');
    expect(wrapper.findAll('[data-testid="conversation-row"]')).toHaveLength(2);
    expect(wrapper.get('[data-testid="messages-pick"]').text()).toBe('Pick a conversation');
    expect(wrapper.find('[data-testid="conversation-thread"]').exists()).toBe(false);
  });

  it('opens the conversation named in the URL and highlights its row', async () => {
    const { wrapper } = await mountModal('/settlement?messages=b');
    expect(wrapper.find('[data-testid="conversation-thread"]').exists()).toBe(true);
    const rows = wrapper.findAll('[data-testid="conversation-row"]');
    expect(rows[1]!.classes()).toContain('selected');
    expect(rows[0]!.classes()).not.toContain('selected');
  });

  it('opens a clicked row in place, keeping the page underneath', async () => {
    const { wrapper, router } = await mountModal('/settlement?messages#q=1&r=2');
    await wrapper.findAll('[data-testid="conversation-row"]')[0]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=a#q=1&r=2');
    expect(wrapper.find('[data-testid="conversation-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="messages-pick"]').exists()).toBe(false);
  });

  it('pages older conversations in with "Load more"', async () => {
    listConversations.mockResolvedValueOnce({ items: Array.from({ length: 20 }, (_, i) => conversation(`c${i}`)), page: 1, pageSize: 20 });
    const { wrapper } = await mountModal('/settlement?messages');
    expect(wrapper.findAll('[data-testid="conversation-row"]')).toHaveLength(20);
    listConversations.mockResolvedValueOnce({ items: [conversation('old')], page: 2, pageSize: 20 });
    await wrapper.get('[data-testid="conversation-load-more"]').trigger('click');
    await flushPromises();
    expect(listConversations).toHaveBeenLastCalledWith({ page: 2, pageSize: 20 });
    expect(wrapper.findAll('[data-testid="conversation-row"]')).toHaveLength(21);
    expect(wrapper.find('[data-testid="conversation-load-more"]').exists()).toBe(false);
  });

  it('shows a hint when there are no conversations yet', async () => {
    listConversations.mockResolvedValue({ items: [], page: 1, pageSize: 20 });
    const { wrapper } = await mountModal('/settlement?messages');
    expect(wrapper.get('[data-testid="conversation-list"]').text()).toContain('No conversations yet');
  });
});

describe('MessagesModal on a phone', () => {
  beforeEach(() => {
    mobile.value = true;
  });

  it('shows the list first and only the list', async () => {
    const { wrapper } = await mountModal('/settlement?messages');
    expect((wrapper.get('.list-pane').element as HTMLElement).style.display).not.toBe('none');
    expect((wrapper.get('.thread-pane').element as HTMLElement).style.display).toBe('none');
  });

  it('shows the thread alone once a conversation is open, and the back chevron returns to the list', async () => {
    const { wrapper, router } = await mountModal('/settlement?messages=a');
    expect((wrapper.get('.list-pane').element as HTMLElement).style.display).toBe('none');
    expect(wrapper.find('[data-testid="conversation-thread"]').exists()).toBe(true);
    await wrapper.get('.back-button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages');
    expect((wrapper.get('.list-pane').element as HTMLElement).style.display).not.toBe('none');
  });

  it('closes the window from the list', async () => {
    const { wrapper, router } = await mountModal('/settlement?messages');
    await wrapper.get('.back-button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement');
  });
});
