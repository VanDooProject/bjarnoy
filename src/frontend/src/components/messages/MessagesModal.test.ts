// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MessagesModal from './MessagesModal.vue';
import { conversationItem } from '../../test/messagesFixtures';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enProfile from '../../i18n/locales/en/profile.json';

const { listConversations, getProfile, getConversation, getConversationMessages, getConversationsUnreadCount, markConversationRead, getGroupCandidates, createGroupConversation } = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getProfile: vi.fn(),
  getConversation: vi.fn(),
  getConversationMessages: vi.fn(),
  getConversationsUnreadCount: vi.fn(),
  markConversationRead: vi.fn(),
  getGroupCandidates: vi.fn(),
  createGroupConversation: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { listConversations, getProfile, getConversation, getConversationMessages, getConversationsUnreadCount, markConversationRead, getGroupCandidates, createGroupConversation } };
});

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../composables/useMediaQuery', async () => {
  const { ref } = await import('vue');
  return { useMediaQuery: () => ref(mobile.value) };
});

const conversation = (id: string, unread = 0) => conversationItem(id, unread);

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
  getConversation.mockImplementation((id: string) => Promise.resolve(conversation(id)));
  getConversationMessages.mockResolvedValue({ items: [], totalCount: 0, page: 1, pageSize: 50 });
  getConversationsUnreadCount.mockResolvedValue({ unread: 2 });
  markConversationRead.mockResolvedValue({ markedRead: 0 });
  useAuthStore().user = { id: 'me', userName: 'ragnar', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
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

describe('MessagesModal mixed list and new group', () => {
  const guild = conversationItem('gc', 5, { kind: 'guild', lastMessage: { id: 'g1', senderUserId: 's', senderName: 'Sigrid', bodyPreview: 'Muster at dusk.', attachmentCount: 0, sentAt: '2026-01-17T12:00:00Z' } });
  const group = conversationItem('grp', 1, { kind: 'group', name: 'Skarvnes pact', memberCount: 3 });

  it('lists a guild chat, a group and a direct chat in one list with the avatar of their kind, newest first', async () => {
    listConversations.mockResolvedValue({ items: [conversation('a'), guild, group], page: 1, pageSize: 20 });
    const { wrapper } = await mountModal('/settlement?messages');
    const rows = wrapper.findAll('[data-testid="conversation-row"]');
    expect(rows.map((r) => r.get('[data-testid="conversation-avatar"]').attributes('data-kind'))).toEqual(['guild', 'direct', 'group']);
    expect(rows[0]!.text()).toContain('Guild gc');
    expect(rows[0]!.get('[data-testid="conversation-tag"]').text()).toBe('[IRN]');
    expect(rows[0]!.text()).toContain('Sigrid: Muster at dusk.');
    expect(rows[2]!.get('[data-testid="conversation-members"]').text()).toBe('3 players');
    expect(wrapper.find('h3').exists()).toBe(false);
  });

  const cand = (id: string, userName: string, displayName: string | null, guildTag = 'IRN') => ({ id, userName, displayName, guildTag });

  it('opens the new-group screen from the header button, lists the candidates and starts the group', async () => {
    listConversations.mockResolvedValue({ items: [guild], page: 1, pageSize: 20 });
    getGroupCandidates.mockResolvedValue([cand('h', 'halla', 'Halla Rúnsdóttir'), cand('k', 'ketil', null, 'ALY')]);
    createGroupConversation.mockResolvedValue({ ...group, id: 'new-grp' });
    const { wrapper, router } = await mountModal('/settlement?messages');
    await wrapper.get('[data-testid="new-group-button"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=new');
    const players = wrapper.findAll('[data-testid="new-group-player"]');
    expect(players).toHaveLength(2);
    expect(players[0]!.text()).toContain('Halla Rúnsdóttir');
    expect(players[1]!.text()).toContain('[ALY]');
    expect(wrapper.get('[data-testid="new-group-start"]').attributes('disabled')).toBeDefined();
    await wrapper.get('[data-testid="new-group-name"]').setValue('Skarvnes pact');
    await players[0]!.get('input').setValue(true);
    expect(wrapper.get('[data-testid="new-group-start"]').text()).toBe('Start group · 2 players');
    await wrapper.get('[data-testid="new-group"]').trigger('submit');
    await flushPromises();
    expect(createGroupConversation).toHaveBeenCalledWith({ name: 'Skarvnes pact', memberUserIds: ['h'] });
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=new-grp');
  });

  it('words each refusal itself: the refused players by name, no guild, and never the server text', async () => {
    getGroupCandidates.mockResolvedValue([cand('h', 'halla', 'Halla Rúnsdóttir')]);
    createGroupConversation.mockRejectedValueOnce(new ApiError(400, { title: 'You can only start a group with members of your guild and of guilds allied to it.', userIds: ['h', 'gone'] } as never));
    const { wrapper } = await mountModal('/settlement?messages=new');
    await wrapper.get('[data-testid="new-group-name"]').setValue('x');
    await wrapper.get('[data-testid="new-group-player"] input').setValue(true);
    await wrapper.get('[data-testid="new-group"]').trigger('submit');
    await flushPromises();
    const error = wrapper.get('[data-testid="new-group-error"]').text();
    expect(error).toContain('Halla Rúnsdóttir, unknown player');
    expect(error).not.toContain('You can only start a group with members of your guild and of guilds allied to it.');
    expect(wrapper.find('[data-testid="new-group"]').exists()).toBe(true);

    createGroupConversation.mockRejectedValueOnce(new ApiError(403, { title: 'You need to be in a guild to start a group.' }));
    await wrapper.get('[data-testid="new-group"]').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[data-testid="new-group-error"]').text()).toBe('You need to be in a guild to start a group.');
  });

  it('says so when the player is in no guild, and offers a retry when the candidates fail to load', async () => {
    getGroupCandidates.mockRejectedValue(new ApiError(403, { title: 'x' }));
    const noGuild = await mountModal('/settlement?messages=new');
    expect(noGuild.wrapper.get('[data-testid="new-group-no-guild"]').text()).toBe('You need to be in a guild to start a group.');

    setActivePinia(createPinia());
    getGroupCandidates.mockRejectedValue(new Error('offline'));
    const failed = await mountModal('/settlement?messages=new');
    expect(failed.wrapper.find('[data-testid="new-group-player"]').exists()).toBe(false);
    getGroupCandidates.mockReset();
    getGroupCandidates.mockResolvedValue([cand('h', 'halla', null)]);
    await failed.wrapper.get('[data-testid="new-group-retry"]').trigger('click');
    await flushPromises();
    expect(failed.wrapper.findAll('[data-testid="new-group-player"]')).toHaveLength(1);
  });

  it('hides "New group" for a player whose list has no guild chat, and shows it with one or while the list may hold more', async () => {
    listConversations.mockResolvedValue({ items: [conversation('a')], page: 1, pageSize: 20 });
    const guildless = await mountModal('/settlement?messages');
    expect(guildless.wrapper.find('[data-testid="new-group-button"]').exists()).toBe(false);

    setActivePinia(createPinia());
    listConversations.mockResolvedValue({ items: [conversation('a'), guild], page: 1, pageSize: 20 });
    const member = await mountModal('/settlement?messages');
    expect(member.wrapper.find('[data-testid="new-group-button"]').exists()).toBe(true);

    // A full first page: the guild chat may be on the next one, so the button stays.
    setActivePinia(createPinia());
    listConversations.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => conversation(`c${i}`)), page: 1, pageSize: 20 });
    const unsure = await mountModal('/settlement?messages');
    expect(unsure.wrapper.find('[data-testid="new-group-button"]').exists()).toBe(true);
  });

  it('labels the start button in the singular for one player', async () => {
    getGroupCandidates.mockResolvedValue([cand('h', 'halla', null)]);
    const { wrapper } = await mountModal('/settlement?messages=new');
    expect(wrapper.get('[data-testid="new-group-start"]').text()).toBe('Start group · 1 player');
  });

  it('stops adding players at the cap of 20, you included, and says why', async () => {
    getGroupCandidates.mockResolvedValue(Array.from({ length: 22 }, (_, i) => cand(`p${i}`, `p${i}`, `Player ${String(i).padStart(2, '0')}`)));
    const { wrapper } = await mountModal('/settlement?messages=new');
    const boxes = () => wrapper.findAll('[data-testid="new-group-player"] input');
    for (const box of boxes().slice(0, 19)) await box.setValue(true);
    expect(wrapper.get('[data-testid="new-group-full"]').text()).toBe('A group holds at most 20 players, you included.');
    expect(boxes()[19]!.attributes('disabled')).toBeDefined();
    expect(boxes()[0]!.attributes('disabled')).toBeUndefined();
  });

  it('goes back to the list after leaving a group', async () => {
    listConversations.mockResolvedValue({ items: [group], page: 1, pageSize: 20 });
    getConversation.mockResolvedValue(group);
    const { wrapper, router } = await mountModal('/settlement?messages=grp');
    expect(wrapper.find('[data-testid="leave-group"]').exists()).toBe(true);
    wrapper.findComponent({ name: 'ConversationThread' }).vm.$emit('left');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages');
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

  it('puts a full-width "New group" button under the list', async () => {
    // For a guild member: the list holds the guild chat.
    listConversations.mockResolvedValue({ items: [conversationItem('gc', 0, { kind: 'guild' }), conversation('a')], page: 1, pageSize: 20 });
    const { wrapper } = await mountModal('/settlement?messages');
    expect(wrapper.get('.list-pane > .new-group.wide').text()).toBe('New group');
  });

  it('closes the window from the list', async () => {
    const { wrapper, router } = await mountModal('/settlement?messages');
    await wrapper.get('.back-button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement');
  });
});
