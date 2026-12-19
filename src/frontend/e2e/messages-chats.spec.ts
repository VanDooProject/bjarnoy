import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// The Messages window against a mocked conversations API (the real two-player wiring is backend/tests/Bjarnoy.AppHost.Tests'
// ChatFlowTests and the API's ConversationEndpointsTests): one mixed list of guild chat, group and direct chat, sender names
// in guild/group threads, starting a group and leaving it.

type Brief = { id: string; userName: string; displayName: string | null };
const ME: Brief = { id: 'user-1', userName: 'e2e-player', displayName: 'e2e-player' };
const SIGRID: Brief = { id: 'sigrid', userName: 'sigrid', displayName: 'Sigrid Gull' };
const HALLA: Brief = { id: 'halla', userName: 'halla', displayName: 'Halla Rúnsdóttir' };
const KETIL: Brief = { id: 'ketil', userName: 'ketil', displayName: null };
const OLAF: Brief = { id: 'olaf', userName: 'olaf', displayName: 'Olaf Ally' };

type Conversation = { id: string; kind: string; name: string | null } & Record<string, unknown>;
function item(over: Record<string, unknown> & { id: string; kind: string }): Conversation {
  return { name: null, guild: null, otherUser: null, membersPreview: [], memberCount: 2, lastMessage: null, unreadCount: 0, createdAt: '2026-01-01T00:00:00Z', ...over };
}
const last = (id: string, senderName: string, text: string, sentAt: string) => ({ id, senderUserId: 'x', senderName, bodyPreview: text, attachmentCount: 0, sentAt });

const guildChat = item({
  id: 'guild-chat', kind: 'guild', guild: { id: 'g1', name: 'Iron Oath', tag: 'IRN' }, memberCount: 12, unreadCount: 5,
  membersPreview: [SIGRID, HALLA], lastMessage: last('g2', 'Sigrid Gull', 'Muster at Ravnsborg at dusk.', '2026-01-16T12:52:00Z'),
});
const directChat = item({
  id: 'direct-halla', kind: 'direct', otherUser: HALLA, unreadCount: 2, lastMessage: last('d1', 'Halla Rúnsdóttir', 'Peace until the next full moon?', '2026-01-16T12:40:00Z'),
});
const existingGroup = item({
  id: 'group-1', kind: 'group', name: 'Skarvnes pact', memberCount: 3, membersPreview: [HALLA, KETIL], lastMessage: last('p2', 'ketil', 'I can send 300 timber.', '2026-01-16T12:10:00Z'),
});

function message(id: string, sender: Brief, body: string, sentAt: string, conversationId: string, attachments: unknown[] = []) {
  return { id, conversationId, senderUserId: sender.id, senderUserName: sender.userName, senderDisplayName: sender.displayName, body, sentAt, attachments, readAt: null, readReceiptVisible: false };
}

const raid = (attachmentId: string, outcome: string, lost: number) => ({
  attachmentId,
  kind: 'battle',
  reportId: `rep-${attachmentId}`,
  worldId: 'world-1',
  occurredAt: '2026-01-16T12:31:00Z',
  outcome,
  mission: 'raid',
  route: { from: 'Ravnsborg', to: 'Skarvnes' },
  troops: [{ type: 'axemen', sent: 60, lost }],
  loot: { wood: 420, stone: 0, food: 180, iron: 0 },
});
// The sharer's trade report, as GET /attachments/{id} answers it (the Reports window draws any kind from its own response).
const sharedTrade = {
  kind: 'trade',
  worldId: 'world-1',
  sharerUserId: 'ketil',
  sharerName: 'Ketil',
  report: {
    id: 'trade-1',
    offerId: 'o1',
    completedAt: '2026-01-16T12:00:00Z',
    posterSettlementId: 's1',
    acceptorSettlementId: 's2',
    offeredResource: 'wood',
    offeredAmount: 111,
    requestedResource: 'iron',
    requestedAmount: 22,
    guildTrade: false,
    travelHours: 1.5,
    viewerSide: 'poster',
    read: true,
  },
};

/** A stateful stand-in for /api/v1/conversations: the list, one thread per conversation, group create and leave. */
async function mockConversations(page: Page) {
  const groups = [existingGroup];
  const sent: { conversationId: string; body: unknown }[] = [];
  const created: unknown[] = [];
  const left: string[] = [];
  // Set to the ids the next group create is refused with (400, as the server answers a player outside the guilds).
  const state: { refuse: string[] | null } = { refuse: null };
  const all = () => [guildChat, directChat, ...groups];
  const threads: Record<string, ReturnType<typeof message>[]> = {
    'guild-chat': [
      message('g2', SIGRID, 'Muster at Ravnsborg at dusk.', '2026-01-16T12:52:00Z', 'guild-chat'),
      message('g1', ME, '40 archers, leaving now.', '2026-01-16T12:48:00Z', 'guild-chat'),
    ],
    'group-1': [
      message('p2', KETIL, 'Both raids, one more here.', '2026-01-16T12:20:00Z', 'group-1', [raid('a1', 'victory', 4), raid('a2', 'defeat', 9), raid('a3', 'victory', 2)]),
      message('p1', KETIL, 'I can send 300 timber.', '2026-01-16T12:10:00Z', 'group-1', [raid('solo', 'victory', 4)]),
    ],
    'direct-halla': [message('d1', HALLA, 'Peace until the next full moon?', '2026-01-16T12:40:00Z', 'direct-halla')],
  };

  await page.route('**/api/v1/conversations**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const path = pathname.replace('/api/v1/conversations', '');
    if (path === '/unread-count') return route.fulfill({ json: { unread: 7 } });
    // The players a group may be started with: the own guild's members and an allied guild's, each with their guild's tag.
    if (path === '/group-candidates') {
      return route.fulfill({ json: [HALLA, KETIL, SIGRID].map((u) => ({ ...u, guildTag: 'IRN' })).concat([{ ...OLAF, guildTag: 'ALY' }]) });
    }
    if (path === '/groups' && request.method() === 'POST' && state.refuse) {
      const userIds = state.refuse;
      state.refuse = null;
      return route.fulfill({ status: 400, json: { title: 'You can only start a group with members of your guild and of guilds allied to it.', status: 400, userIds } });
    }
    if (path === '/groups' && request.method() === 'POST') {
      const body = request.postDataJSON() as { name: string; memberUserIds: string[] };
      created.push(body);
      const group = item({ id: 'group-new', kind: 'group', name: body.name, memberCount: body.memberUserIds.length + 1, membersPreview: [HALLA, KETIL], createdAt: '2026-01-17T00:00:00Z' });
      groups.unshift(group);
      threads['group-new'] = [];
      return route.fulfill({ status: 201, json: group });
    }
    const [, id, rest] = path.split('/');
    if (!id) return route.fulfill({ json: { items: all(), page: 1, pageSize: 20 } });
    if (rest === 'attachments') return route.fulfill({ json: sharedTrade });
    if (rest === 'read') return route.fulfill({ json: { markedRead: 0 } });
    if (rest === 'members' && request.method() === 'DELETE') {
      left.push(id);
      groups.splice(0, groups.length, ...groups.filter((g) => g.id !== id));
      return route.fulfill({ status: 204 });
    }
    if (rest === 'messages' && request.method() === 'POST') {
      sent.push({ conversationId: id, body: request.postDataJSON() });
      const text = (request.postDataJSON() as { body: string }).body;
      // The thread keeps what was sent, as the server's would: a refresh must not take it away.
      const created = message(`new-${sent.length}`, ME, text, '2026-01-16T13:00:00Z', id);
      threads[id] = [created, ...(threads[id] ?? [])];
      return route.fulfill({ status: 201, json: created });
    }
    if (rest === 'messages') return route.fulfill({ json: { items: threads[id] ?? [], totalCount: (threads[id] ?? []).length, page: 1, pageSize: 50 } });
    if (id === 'guild-chat') return route.fulfill({ json: { ...guildChat, members: [ME, SIGRID, HALLA, KETIL] } });
    return route.fulfill({ json: all().find((c) => c.id === id) });
  });
  return { sent, created, left, state };
}

test.describe('messages window with guild chat and groups', { tag: '@g2' }, () => {
  test.beforeEach(async ({ page, adminAuth }) => {
    await adminAuth.loginAsPlayer('e2e-player');
    await page.addInitScript(() => localStorage.setItem('bjarnoy.worldId', 'world-1'));
  });

  test('one list holds all kinds, newest message first, and the guild thread names the sender above each bubble', async ({ page }) => {
    const api = await mockConversations(page);
    await page.goto('/settlement?messages');
    const dialog = page.getByTestId('messages-modal');
    const rows = dialog.getByTestId('conversation-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByTestId('conversation-avatar')).toHaveAttribute('data-kind', 'guild');
    await expect(rows.nth(0)).toContainText('Iron Oath');
    await expect(rows.nth(0).getByTestId('conversation-tag')).toHaveText('[IRN]');
    await expect(rows.nth(0).getByTestId('conversation-unread')).toContainText('5');
    await expect(rows.nth(1).getByTestId('conversation-avatar')).toHaveAttribute('data-kind', 'direct');
    await expect(rows.nth(2).getByTestId('conversation-avatar')).toHaveAttribute('data-kind', 'group');
    await expect(rows.nth(2).getByTestId('conversation-members')).toHaveText('3 players');

    await rows.nth(0).click();
    await expect(page).toHaveURL(/messages=guild-chat/);
    await expect(dialog.getByTestId('message-sender')).toHaveText(['Sigrid Gull']);
    await dialog.locator('textarea').fill('Then we hold the ford.');
    await dialog.getByTestId('message-send').click();
    await expect(dialog.locator('.body').last()).toHaveText('Then we hold the ford.');
    expect(api.sent).toEqual([{ conversationId: 'guild-chat', body: { body: 'Then we hold the ford.' } }]);

    // A direct chat has no sender names.
    await rows.nth(1).click();
    await expect(dialog.getByTestId('conversation-title')).toHaveCount(0);
    await expect(dialog.locator('.body')).toHaveText(['Peace until the next full moon?']);
    await expect(dialog.getByTestId('message-sender')).toHaveCount(0);
  });

  test('starts a group from the players of the guild, opens it, and leaves it again', async ({ page }) => {
    const api = await mockConversations(page);
    await page.goto('/settlement?messages');
    const dialog = page.getByTestId('messages-modal');
    await dialog.getByTestId('new-group-button').click();
    await expect(page).toHaveURL(/messages=new/);

    const players = dialog.getByTestId('new-group-player');
    await expect(players).toHaveCount(4);
    await expect(players.nth(0)).toContainText('Halla Rúnsdóttir');
    await expect(players.filter({ hasText: 'Olaf Ally' })).toContainText('[ALY]');
    const start = dialog.getByTestId('new-group-start');
    await expect(start).toBeDisabled();
    await dialog.getByTestId('new-group-name').fill('Ford watch');
    await dialog.getByTestId('new-group-search').fill('halla');
    await expect(players).toHaveCount(1);
    await players.first().locator('input').check();
    await dialog.getByTestId('new-group-search').fill('');
    await players.filter({ hasText: 'Sigrid Gull' }).locator('input').check();
    await expect(start).toHaveText('Start group · 3 players');
    await start.click();

    await expect(page).toHaveURL(/messages=group-new/);
    expect(api.created).toEqual([{ name: 'Ford watch', memberUserIds: ['halla', 'sigrid'] }]);
    await expect(dialog.getByTestId('conversation-title')).toHaveText('Ford watch');
    await expect(dialog.getByTestId('conversation-row').first()).toContainText('Ford watch');

    await dialog.getByTestId('leave-group').click();
    await expect(dialog.getByTestId('leave-confirm')).toBeVisible();
    expect(api.left).toEqual([]);
    await dialog.getByTestId('leave-confirm').click();
    await expect(page).toHaveURL(/\?messages(#.*)?$/);
    expect(api.left).toEqual(['group-new']);
    await expect(dialog.getByTestId('conversation-row')).toHaveCount(3);
    await expect(dialog.getByTestId('messages-pick')).toBeVisible();
  });

  test('a report shared in a chat is a rich card, several are one collapsed group, and "Open report" shows the sharer\'s report in the Reports window', async ({ page }) => {
    await mockConversations(page);
    await page.goto('/settlement?messages=group-1');
    const dialog = page.getByTestId('messages-modal');

    // One report: the card with outcome, route, troops and loot.
    const card = dialog.getByTestId('report-card');
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('report-card-title')).toHaveText('Victory · Raid');
    await expect(card.getByTestId('report-card-where')).toContainText('Ravnsborg → Skarvnes');
    await expect(card.getByTestId('report-card-troops')).toContainText('60');
    await expect(card.getByTestId('report-card-loot')).toHaveText('Loot: 420 Wood, 180 Food');

    // Three reports: collapsed, then expanded in place.
    const group = dialog.getByTestId('report-group');
    await expect(group).toContainText('3 reports');
    await expect(group).toContainText('2 victories, 1 defeat');
    await group.getByTestId('report-group-toggle').click();
    await expect(group.getByTestId('report-card')).toHaveCount(3);
    await group.getByTestId('report-group-toggle').click();
    await expect(group.getByTestId('report-card')).toHaveCount(0);

    // Open report: the Reports window on the sharer's report (not one of the viewer's own), and closing it returns to this chat.
    await card.getByTestId('report-card-open').click();
    await expect(page).toHaveURL(/sharedReport=group-1~solo/);
    const shared = page.getByTestId('shared-report-modal');
    await expect(shared.getByRole('heading', { name: 'Reports' })).toBeVisible();
    await expect(shared.getByTestId('shared-report-from')).toHaveText('Shared report');
    await expect(shared.getByText('111 Wood')).toBeVisible();
    // Read by someone else than the sharer: the sharer's name where the report says "you".
    await expect(shared.getByText('Ketil gave')).toBeVisible();
    await shared.locator('.close-button').click();
    await expect(page).toHaveURL(/messages=group-1/);
    await expect(page.getByTestId('messages-modal').getByTestId('report-group')).toBeVisible();
  });

  // The refused create is a real 400, which the browser logs as a failed resource load.
  test.use({ expectedConsoleErrors: /Failed to load resource: the server responded with a status of 400/ });

  test('a dialog over the Messages window is opaque: the map and its labels (the realm badge) never read through it', async ({ page }) => {
    await mockConversations(page);
    await page.goto('/settlement?messages=direct-halla');
    const dialog = page.getByTestId('messages-modal');
    await dialog.getByRole('button', { name: 'Report', exact: true }).first().click();
    const nested = page.getByRole('dialog', { name: 'Report message' });
    await expect(nested).toBeVisible();
    // A see-through colour computes to rgba(...); an opaque one to rgb(...).
    expect(await nested.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  });

  test('words a refused group itself, naming the players the server refused', async ({ page }) => {
    const api = await mockConversations(page);
    api.state.refuse = ['olaf'];
    await page.goto('/settlement?messages=new');
    const dialog = page.getByTestId('messages-modal');
    await dialog.getByTestId('new-group-name').fill('Ford watch');
    await dialog.getByTestId('new-group-player').filter({ hasText: 'Olaf Ally' }).locator('input').check();
    await dialog.getByTestId('new-group-start').click();
    const error = dialog.getByTestId('new-group-error');
    await expect(error).toContainText('Olaf Ally');
    await expect(error).not.toContainText('You can only start a group with members of your guild');
    await expect(dialog.getByTestId('new-group')).toBeVisible();
  });
});
