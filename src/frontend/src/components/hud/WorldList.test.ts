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
import { createTestI18n } from '../../test/i18n';
import enWorlds from '../../i18n/locales/en/worlds.json';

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
  } as JoinableWorldResponse;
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
    global: { plugins: [router, createTestI18n({ worlds: enWorlds })] },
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
