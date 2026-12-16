// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorldList from './WorldList.vue';
import { resolveFoundingGuard } from '../../router/foundingGuard';
import { api } from '../../api/client';
import type { JoinableWorldResponse } from '../../api/types';
import { usePlayerStore } from '../../stores/player';
import { useWorldStore } from '../../stores/world';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import enWorlds from '../../i18n/locales/en/worlds.json';
import enLanding from '../../i18n/locales/en/landing.json';

function joinable(id: string, name: string): JoinableWorldResponse {
  return {
    id,
    name,
    playerCount: 0,
    maxPlayers: 500,
    freeSlots: 500,
    joinable: true,
    joinableReason: 'none',
    startsAt: null,
    speedFactor: 1,
    createdAt: '2026-01-01T00:00:00Z',
    status: 'active',
    hidden: false,
  };
}

async function mountOnLanding() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'landing', component: { template: '<div />' } },
      { path: '/settlement', name: 'settlement', component: { template: '<div />' } },
    ],
  });
  router.beforeEach((to) => resolveFoundingGuard(to, usePlayerStore()));
  await router.push('/');
  await router.isReady();
  const wrapper = mount(WorldList, {
    props: { compact: true },
    global: { plugins: [router, createTestI18n({ worlds: enWorlds, landing: enLanding })] },
  });
  await flushPromises();
  return { wrapper, router };
}

// Joining from the landing page pushes `/`, the route already showing: without forcing that navigation no guard runs,
// and a player with a realm in the joined world was left on the landing page.
describe('WorldList join', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useWorldStore().worldId = 'world-a';
    vi.spyOn(api, 'listJoinableWorlds').mockResolvedValue([joinable('world-a', 'A'), joinable('world-b', 'B')]);
    // The list's own "do you have a realm there" lookup, which only picks the button's label.
    vi.spyOn(api, 'getWorldMembership').mockResolvedValue({ settlementId: null } as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('goes to the settlement when the player has a realm in the joined world', async () => {
    const world = useWorldStore();
    const player = usePlayerStore();
    vi.spyOn(world, 'joinWorld').mockImplementation(async (worldId: string) => {
      player.enterWorld(worldId, 'settlement-b');
    });
    const { wrapper, router } = await mountOnLanding();

    await wrapper.get('[data-testid="world-picker-join"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.name).toBe('settlement');
    expect(wrapper.emitted('joined')).toHaveLength(1);
  });

  it('stays on the landing page when the joined world has no realm of the player yet', async () => {
    const world = useWorldStore();
    const player = usePlayerStore();
    vi.spyOn(world, 'joinWorld').mockImplementation(async (worldId: string) => {
      player.enterWorld(worldId, null);
    });
    const { wrapper, router } = await mountOnLanding();

    await wrapper.get('[data-testid="world-picker-join"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.name).toBe('landing');
    expect(wrapper.emitted('joined')).toHaveLength(1);
  });
});

// Admins are also sent hidden worlds and worlds closed to new players: the row says why it can't be joined on a line of
// its own, and marks a hidden world as one players don't see.
describe('WorldList rows', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useWorldStore().worldId = 'world-a';
    vi.spyOn(api, 'listJoinableWorlds').mockResolvedValue([
      joinable('world-a', 'A'),
      { ...joinable('world-b', 'B'), joinable: false, joinableReason: 'joinsclosed', hidden: true },
    ]);
    vi.spyOn(api, 'getWorldMembership').mockResolvedValue({ settlementId: null } as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('puts the reason a world takes no new players under its name, not beside a button', async () => {
    const { wrapper } = await mountOnLanding();
    const rows = wrapper.findAll('[data-testid="world-picker-row"]');

    expect(rows[1].get('.info [data-testid="world-picker-blocked"]').text()).toBe(enLanding.joinBlocked.joinsClosed);
    expect(rows[1].find('[data-testid="world-picker-join"]').exists()).toBe(false);
    expect(rows[0].find('[data-testid="world-picker-blocked"]').exists()).toBe(false);
  });

  it('marks a hidden world for an admin', async () => {
    useAuthStore().user = { permissions: { 'admin.worlds': 'ReadWrite' }, adminWorldIds: { 'admin.worlds': null } } as never;
    const { wrapper } = await mountOnLanding();
    const rows = wrapper.findAll('[data-testid="world-picker-row"]');

    expect(rows[1].get('[data-testid="world-picker-hidden"]').text()).toBe(enWorlds.hiddenAdmin);
    expect(rows[0].find('[data-testid="world-picker-hidden"]').exists()).toBe(false);
  });

  it('shows no hidden mark to a player', async () => {
    const { wrapper } = await mountOnLanding();

    expect(wrapper.find('[data-testid="world-picker-hidden"]').exists()).toBe(false);
  });
});

// A world closed to new players is only listed for a player who has a settlement there, which the server can only tell
// from the player's id; the list then offers Return for it.
describe('WorldList closed world with a settlement', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useWorldStore().worldId = 'world-a';
    vi.spyOn(api, 'getWorldMembership').mockImplementation(async (worldId: string) =>
      ({ settlementId: worldId === 'world-b' ? 'settlement-b' : null }) as never,
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks for the list with the player id and offers Return', async () => {
    const list = vi.spyOn(api, 'listJoinableWorlds').mockResolvedValue([
      joinable('world-a', 'A'),
      { ...joinable('world-b', 'B'), joinable: false, joinableReason: 'joinsclosed' },
    ]);
    const { wrapper } = await mountOnLanding();
    const rows = wrapper.findAll('[data-testid="world-picker-row"]');

    expect(list).toHaveBeenCalledWith(usePlayerStore().id);
    expect(rows[1].get('[data-testid="world-picker-join"]').text()).toBe(enWorlds.return);
    expect(rows[1].find('[data-testid="world-picker-blocked"]').exists()).toBe(false);
  });
});
