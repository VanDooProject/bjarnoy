// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminWorldStore } from './adminWorld';
import type { AdminWorldResponse } from '../api/types';
import { useAuthStore } from './auth';
import { userWithPermissions } from '../test/adminUser';
import { generationSettings } from '../lib/map/testing/generationFixture';

const { adminListWorlds, listWorlds } = vi.hoisted(() => ({ adminListWorlds: vi.fn(), listWorlds: vi.fn() }));

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: { adminListWorlds, listWorlds } };
});

const SELECTED_WORLD_KEY = 'bjarnoy.admin.selectedWorldId';

function world(overrides: Partial<AdminWorldResponse> = {}): AdminWorldResponse {
  return {
    id: 'world-1',
    name: 'Midgard',
    status: 'active',
    maxPlayers: 100,
    playerCount: 1,
    freeSpawnCount: 7,
    spawnCount: 40,
    speedFactor: 1,
    startsAt: null,
    joinsClosed: false,
    frozenIslesEnabled: false,
    mountainStyle: 'singleTile',
    renownFollowsSpeed: false,
    hidden: false,
    endbossAt: null,
    endbossTriggeredAt: null,
    runState: 'running',
    runStateSince: '2026-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    seed: 1234,
    generation: generationSettings(),
    creationError: null,
    runeCopies: null,
    bifrostWakeIntervalHours: null,
    bifrostLeadTimeHours: null,
    midgameAt: null,
    midgameStartedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.clearAllMocks();
  useAuthStore().user = userWithPermissions({ 'admin.worlds': 'ReadWrite' });
});

describe('useAdminWorldStore', () => {
  it('defaults selectedWorldId from localStorage', () => {
    localStorage.setItem(SELECTED_WORLD_KEY, 'world-9');

    const store = useAdminWorldStore();

    expect(store.selectedWorldId).toBe('world-9');
  });

  it('selects the first world when nothing was persisted', async () => {
    adminListWorlds.mockResolvedValue([world({ id: 'world-1' }), world({ id: 'world-2' })]);
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(store.selectedWorldId).toBe('world-1');
    expect(localStorage.getItem(SELECTED_WORLD_KEY)).toBe('world-1');
  });

  it('keeps a persisted selection that still names a real world', async () => {
    localStorage.setItem(SELECTED_WORLD_KEY, 'world-2');
    adminListWorlds.mockResolvedValue([world({ id: 'world-1' }), world({ id: 'world-2' })]);
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(store.selectedWorldId).toBe('world-2');
  });

  it('falls back to the first world when the persisted selection no longer exists', async () => {
    localStorage.setItem(SELECTED_WORLD_KEY, 'deleted-world');
    adminListWorlds.mockResolvedValue([world({ id: 'world-1' })]);
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(store.selectedWorldId).toBe('world-1');
    expect(localStorage.getItem(SELECTED_WORLD_KEY)).toBe('world-1');
  });

  it('clears the selection when no worlds exist', async () => {
    adminListWorlds.mockResolvedValue([]);
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(store.selectedWorldId).toBeNull();
    expect(localStorage.getItem(SELECTED_WORLD_KEY)).toBeNull();
  });

  it('lists the public worlds for an account without admin.worlds, such as a settlements-only moderator', async () => {
    useAuthStore().user = userWithPermissions({ 'admin.settlements': 'Read' });
    listWorlds.mockResolvedValue([{ id: 'world-7', name: 'Public' }]);
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(adminListWorlds).not.toHaveBeenCalled();
    expect(store.worlds.map((w) => w.id)).toEqual(['world-7']);
    expect(store.selectedWorldId).toBe('world-7');
  });

  it('persists an explicit selection', () => {
    const store = useAdminWorldStore();

    store.selectWorld('world-5');

    expect(store.selectedWorldId).toBe('world-5');
    expect(localStorage.getItem(SELECTED_WORLD_KEY)).toBe('world-5');
  });

  it('surfaces an error and keeps loading false when the fetch fails', async () => {
    adminListWorlds.mockRejectedValue(new Error('network down'));
    const store = useAdminWorldStore();

    await store.loadWorlds();

    expect(store.error).toBe('Could not load worlds.');
    expect(store.loading).toBe(false);
  });
});
