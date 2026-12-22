// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminLayout from './AdminLayout.vue';
import { useAdminWorldStore } from '../../stores/adminWorld';
import { useAuthStore } from '../../stores/auth';
import { userWithPermissions } from '../../test/adminUser';
import type { AdminWorldResponse } from '../../api/types';
import { createTestI18n } from '../../test/i18n';
import adminLayout from '../../i18n/locales/en/adminLayout.json';
import { generationSettings } from '../../lib/map/testing/generationFixture';

// AdminLayout renders <router-link> tabs and its own <router-view> for
// child tabs — a real (memory-history) router resolves those, same
// reasoning as MessagesView.test.ts's testRouter(). AdminLayout itself is
// mounted directly below rather than registered as a route component: doing
// both would make its own <router-view> match its own route and render a
// second nested copy of itself.
function testRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: ['worlds', 'users', 'settlements', 'reports', 'activity', 'economy', 'pacing-bench', 'api-keys', 'roles', 'island-lab'].map((tab) => ({
      path: `/admin/${tab}`,
      component: { template: '<div />' },
    })),
  });
}

const ALL_PERMISSIONS = {
  'admin.worlds': 'ReadWrite',
  'admin.users': 'ReadWrite',
  'admin.settlements': 'ReadWrite',
  'admin.reports': 'ReadWrite',
  'admin.activity': 'ReadWrite',
  'admin.apikeys': 'ReadWrite',
  'admin.roles': 'ReadWrite',
} as const;

const { adminListWorlds, listWorlds } = vi.hoisted(() => ({ adminListWorlds: vi.fn(), listWorlds: vi.fn() }));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { adminListWorlds, listWorlds } };
});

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
  useAuthStore().user = userWithPermissions(ALL_PERMISSIONS);
});

async function mountLayout() {
  const router = testRouter();
  await router.push('/admin/worlds');
  await router.isReady();
  return mount(AdminLayout, { global: { plugins: [router, createTestI18n({ adminLayout })] } });
}

describe('AdminLayout', () => {
  it('shows a tab for every area the account holds, the tools tabs among them', async () => {
    adminListWorlds.mockResolvedValue([]);

    const wrapper = await mountLayout();
    await flushPromises();

    expect(wrapper.findAll('.tab').map((t) => t.text())).toEqual([
      'Worlds', 'Users', 'Settlements', 'Reports', 'Activity', 'Economy', 'Pacing bench', 'API keys', 'Roles', 'Tools',
    ]);
  });

  it('shows only the tabs the account may open', async () => {
    useAuthStore().user = userWithPermissions({ 'admin.users': 'Read', 'admin.reports': 'ReadWrite' });
    listWorlds.mockResolvedValue([]);

    const wrapper = await mountLayout();
    await flushPromises();

    const tabs = wrapper.findAll('.tab').map((t) => t.text());
    expect(tabs).toEqual(['Users', 'Reports', 'Economy', 'Pacing bench', 'Tools']);
    // Without admin.worlds the worlds list is not requested.
    expect(adminListWorlds).not.toHaveBeenCalled();
  });

  it('lists worlds in the header selector', async () => {
    adminListWorlds.mockResolvedValue([world({ id: 'world-1', name: 'Midgard' }), world({ id: 'world-2', name: 'Jotunheim' })]);

    const wrapper = await mountLayout();
    await flushPromises();

    const options = wrapper.findAll('select option');
    expect(options.map((o) => o.text())).toEqual(['Midgard', 'Jotunheim']);
  });

  it('shows a link to create a world instead of the selector when none exist', async () => {
    adminListWorlds.mockResolvedValue([]);

    const wrapper = await mountLayout();
    await flushPromises();

    expect(wrapper.find('select').exists()).toBe(false);
    expect(wrapper.text()).toContain('No worlds yet');
  });

  it('changing the selector persists the new selection', async () => {
    adminListWorlds.mockResolvedValue([world({ id: 'world-1', name: 'Midgard' }), world({ id: 'world-2', name: 'Jotunheim' })]);

    const wrapper = await mountLayout();
    await flushPromises();

    await wrapper.find('select').setValue('world-2');

    expect(useAdminWorldStore().selectedWorldId).toBe('world-2');
    expect(localStorage.getItem('bjarnoy.admin.selectedWorldId')).toBe('world-2');
  });
});
