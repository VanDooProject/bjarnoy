// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UserAccessPanel from './UserAccessPanel.vue';
import { ApiError } from '../../api/client';
import type { AdminUserResponse } from '../../api/types';
import { useAuthStore } from '../../stores/auth';
import { userWithPermissions } from '../../test/adminUser';
import { createTestI18n } from '../../test/i18n';
import adminRoles from '../../i18n/locales/en/adminRoles.json';

const mocks = vi.hoisted(() => ({
  adminGetUserPermissions: vi.fn(),
  adminListUserExternalLogins: vi.fn(),
  adminUnlinkUserExternalLogin: vi.fn(),
  adminRevokeUserSessions: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: mocks };
});

const target = { id: 'u-1', userName: 'ragnar' } as AdminUserResponse;

function mountPanel() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/roles', component: { template: '<div />' } }] });
  return mount(UserAccessPanel, { props: { user: target }, global: { plugins: [router, createTestI18n({ adminRoles })] } });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  window.confirm = vi.fn(() => true);
  useAuthStore().user = userWithPermissions({
    'admin.users': 'Read',
    'admin.users.security': 'ReadWrite',
    'admin.roles': 'Read',
  });
  mocks.adminGetUserPermissions.mockResolvedValue({
    isSysadmin: false,
    hasAdminPermissions: false,
    permissions: [
      { id: 'admin.reports', allWorlds: 'ReadWrite', worlds: [] },
      { id: 'admin.settlements', allWorlds: null, worlds: [{ worldId: 'w1', access: 'Read' }] },
    ],
    groups: [{ id: 'g1', name: 'Night shift' }],
  });
  mocks.adminListUserExternalLogins.mockResolvedValue([
    { provider: 'steam', displayName: 'RagnarSteam', createdAt: '2026-01-01T00:00:00Z' },
  ]);
});

describe('UserAccessPanel', () => {
  it('shows the effective permissions with their worlds, the groups and a link to the roles page', async () => {
    const wrapper = mountPanel();
    await flushPromises();

    const list = wrapper.get('[data-testid="access-permissions"]').text();
    expect(list).toContain('Reports');
    expect(list).toContain('rw all worlds');
    expect(list).toContain('Settlements');
    expect(list).toContain('r in 1 worlds');
    expect(wrapper.text()).toContain('Night shift');
    expect(wrapper.find('[data-testid="access-roles-link"]').exists()).toBe(true);
  });

  it('marks a Sysadmin instead of listing permissions', async () => {
    mocks.adminGetUserPermissions.mockResolvedValue({ isSysadmin: true, permissions: [], groups: [] });
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-testid="access-sysadmin"]').exists()).toBe(true);
  });

  it('lists the sign-in links and unlinks one after a confirm', async () => {
    mocks.adminUnlinkUserExternalLogin.mockResolvedValue({ hasLoginMethodLeft: true });
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.get('[data-testid="access-sign-in"]').text()).toContain('RagnarSteam');
    await wrapper.get('[data-testid="access-unlink-steam"]').trigger('click');
    await flushPromises();

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(mocks.adminUnlinkUserExternalLogin).toHaveBeenCalledWith('u-1', 'steam');
    expect(wrapper.find('[data-testid="access-unlink-steam"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="access-notice"]').exists()).toBe(false);
  });

  it('warns when the unlinked account was the last way to sign in', async () => {
    mocks.adminUnlinkUserExternalLogin.mockResolvedValue({ hasLoginMethodLeft: false });
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-testid="access-unlink-steam"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[data-testid="access-notice"]').text()).toContain('can no longer sign in');
  });

  it('does not unlink when the confirm is declined', async () => {
    window.confirm = vi.fn(() => false);
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-testid="access-unlink-steam"]').trigger('click');

    expect(mocks.adminUnlinkUserExternalLogin).not.toHaveBeenCalled();
  });

  it('ends all sessions and reports it, or shows the failure', async () => {
    mocks.adminRevokeUserSessions.mockResolvedValueOnce(undefined);
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-testid="access-end-sessions"]').trigger('click');
    await flushPromises();
    expect(mocks.adminRevokeUserSessions).toHaveBeenCalledWith('u-1');
    expect(wrapper.get('[data-testid="access-notice"]').text()).toContain('ended');

    mocks.adminRevokeUserSessions.mockRejectedValueOnce(new ApiError(403, { title: 'Forbidden', detail: 'Missing permission.' }));
    await wrapper.get('[data-testid="access-end-sessions"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="access-error"]').text()).toBe('Missing permission.');
  });

  it('shows no sign-in section without admin.users.security, and no roles link without admin.roles', async () => {
    useAuthStore().user = userWithPermissions({ 'admin.users': 'Read' });
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-testid="access-sign-in"]').exists()).toBe(false);
    expect(mocks.adminListUserExternalLogins).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="access-roles-link"]').exists()).toBe(false);
  });

  it('offers no unlink or end-sessions with read access to security only', async () => {
    useAuthStore().user = userWithPermissions({ 'admin.users': 'Read', 'admin.users.security': 'Read' });
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.get('[data-testid="access-sign-in"]').text()).toContain('RagnarSteam');
    expect(wrapper.find('[data-testid="access-unlink-steam"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="access-end-sessions"]').exists()).toBe(false);
  });
});
