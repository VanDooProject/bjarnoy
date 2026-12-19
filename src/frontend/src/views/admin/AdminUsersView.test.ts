// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminUsersView from './AdminUsersView.vue';
import { ApiError } from '../../api/client';
import type { AdminUserResponse, AdminWorldResponse } from '../../api/types';
import { useAdminWorldStore } from '../../stores/adminWorld';
import { useAuthStore } from '../../stores/auth';
import { createTestI18n } from '../../test/i18n';
import adminUsers from '../../i18n/locales/en/adminUsers.json';

const global = { plugins: [createTestI18n({ adminUsers })] };

const { adminListWorldRenown, adminListUsers, adminUpdateUser, adminSetUserStatus, adminSetUserPremium, adminSetUserRenown, adminSetUserExtraQueueSlots, adminResetUserTwoFactor } = vi.hoisted(() => ({
  adminListWorldRenown: vi.fn(),
  adminListUsers: vi.fn(),
  adminUpdateUser: vi.fn(),
  adminSetUserStatus: vi.fn(),
  adminSetUserPremium: vi.fn(),
  adminSetUserRenown: vi.fn(),
  adminSetUserExtraQueueSlots: vi.fn(),
  adminResetUserTwoFactor: vi.fn(),
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { adminListWorldRenown, adminListUsers, adminUpdateUser, adminSetUserStatus, adminSetUserPremium, adminSetUserRenown, adminSetUserExtraQueueSlots, adminResetUserTwoFactor },
  };
});

function user(overrides: Partial<AdminUserResponse> = {}): AdminUserResponse {
  return {
    id: 'user-1',
    userName: 'ragnar',
    displayName: null,
    role: 'admin',
    status: 'active',
    statusReason: null,
    statusChangedAt: null,
    settlementCount: 0,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    isPremium: false,
    twoFactorEnabled: false,
    extraQueueSlots: 0,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.clearAllMocks();
  useAdminWorldStore().selectWorld('world-1');
  adminListWorldRenown.mockResolvedValue([]);
  window.confirm = vi.fn(() => true);
  window.prompt = vi.fn(() => '');
});

describe('AdminUsersView guards', () => {
  it("disables an admin's own lock/ban buttons, but not another user's", async () => {
    const self = user({ id: 'admin-1', userName: 'me' });
    const other = user({ id: 'player-1', userName: 'someone-else', role: 'player' });
    adminListUsers.mockResolvedValue({ items: [self, other], totalCount: 2, page: 1, pageSize: 25 });

    const auth = useAuthStore();
    auth.user = {
      id: 'admin-1',
      userName: 'me',
      role: 'admin',
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    const rows = wrapper.findAll('tbody tr');
    const selfRow = rows.find((r) => r.text().includes('me'))!;
    const otherRow = rows.find((r) => r.text().includes('someone-else'))!;

    const selfButtons = selfRow.findAll('button').filter((b) => /Lock|Ban/.test(b.text()));
    expect(selfButtons.length).toBeGreaterThan(0);
    for (const button of selfButtons) {
      expect(button.attributes('disabled')).toBeDefined();
    }

    const otherButtons = otherRow.findAll('button').filter((b) => /Lock|Ban/.test(b.text()));
    expect(otherButtons.length).toBeGreaterThan(0);
    for (const button of otherButtons) {
      expect(button.attributes('disabled')).toBeUndefined();
    }
  });

  it('renders the last-admin-demotion rejection as a row error instead of applying the change', async () => {
    const onlyAdmin = user({ id: 'admin-1', userName: 'lone-admin' });
    adminListUsers.mockResolvedValue({ items: [onlyAdmin], totalCount: 1, page: 1, pageSize: 25 });
    adminUpdateUser.mockRejectedValue(
      new ApiError(400, { title: 'Bad Request', detail: 'This is the last remaining admin; demote another admin first.' }),
    );

    const auth = useAuthStore();
    auth.user = {
      id: 'other-admin',
      userName: 'someone-else-entirely',
      role: 'admin',
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    const roleSelect = wrapper.find('select.cell-input');
    await roleSelect.setValue('player');

    const saveButton = wrapper.findAll('button').find((b) => b.text() === 'Save')!;
    await saveButton.trigger('click');
    await flushPromises();

    expect(adminUpdateUser).toHaveBeenCalledWith('admin-1', { displayName: '', role: 'player' });
    expect(wrapper.text()).toContain('This is the last remaining admin; demote another admin first.');
    // The row's own status/role display is untouched by the rejected edit.
    expect(wrapper.find('.status').text()).toBe('active');
  });
});

describe('AdminUsersView renown', () => {
  it("shows the selected world's renown and sends the world id when saving", async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });
    adminListWorldRenown.mockResolvedValue([{ userId: 'player-1', renown: 12.7 }]);
    adminSetUserRenown.mockResolvedValue(user({ id: 'player-1', userName: 'someone', role: 'player' }));

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    expect(adminListWorldRenown).toHaveBeenCalledWith('world-1');
    const input = wrapper.find('input.renown-input');
    expect((input.element as HTMLInputElement).value).toBe('12');
    await input.setValue('80000');
    await wrapper.find('button.renown-set').trigger('click');
    await flushPromises();

    expect(adminSetUserRenown).toHaveBeenCalledWith('player-1', { worldId: 'world-1', renown: 80000 });
    expect((wrapper.find('input.renown-input').element as HTMLInputElement).value).toBe('80000');
  });

  it('names the selected world in the renown column header', async () => {
    adminListUsers.mockResolvedValue({ items: [user()], totalCount: 1, page: 1, pageSize: 25 });
    useAdminWorldStore().worlds = [{ id: 'world-1', name: 'Midgard' }] as AdminWorldResponse[];

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    expect(wrapper.get('[data-testid="renown-header"]').text()).toBe('Renown in Midgard');
    expect(wrapper.get('input.renown-input').attributes('aria-label')).toBe('Renown in Midgard');
  });

  it('shows 0 for a player without a renown row in the world', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    expect((wrapper.find('input.renown-input').element as HTMLInputElement).value).toBe('0');
  });

  it('reloads the renown and drops typed drafts when the world changes', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });
    adminListWorldRenown.mockImplementation(async (worldId: string) => [
      { userId: 'player-1', renown: worldId === 'world-1' ? 10 : 500 },
    ]);

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();
    await wrapper.find('input.renown-input').setValue('999');

    useAdminWorldStore().selectWorld('world-2');
    await flushPromises();

    expect(adminListWorldRenown).toHaveBeenLastCalledWith('world-2');
    expect((wrapper.find('input.renown-input').element as HTMLInputElement).value).toBe('500');
  });

  it('hides the renown column and action while no world is selected', async () => {
    useAdminWorldStore().selectWorld(null);
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    expect(adminListWorldRenown).not.toHaveBeenCalled();
    expect(wrapper.find('input.renown-input').exists()).toBe(false);
    expect(wrapper.find('button.renown-set').exists()).toBe(false);
  });

  it('does not call the API for a negative renown and shows a row error', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    await wrapper.find('input.renown-input').setValue('-5');
    await wrapper.find('button.renown-set').trigger('click');
    await flushPromises();

    expect(adminSetUserRenown).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Renown must be a number of zero or more.');
  });
});

describe('AdminUsersView extra queue slots', () => {
  it('sets the typed extra queue slots and shows the value the server returns', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player', extraQueueSlots: 1 })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });
    adminSetUserExtraQueueSlots.mockResolvedValue(user({ id: 'player-1', userName: 'someone', role: 'player', extraQueueSlots: 4 }));

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    const input = wrapper.find('input.extra-queue-slots-input');
    expect((input.element as HTMLInputElement).value).toBe('1');
    await input.setValue('4');
    await wrapper.find('button.extra-queue-slots-set').trigger('click');
    await flushPromises();

    expect(adminSetUserExtraQueueSlots).toHaveBeenCalledWith('player-1', { extraQueueSlots: 4 });
    expect((wrapper.find('input.extra-queue-slots-input').element as HTMLInputElement).value).toBe('4');
  });

  it('does not call the API for a negative value and shows a row error', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'player-1', userName: 'someone', role: 'player' })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });

    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    await wrapper.find('input.extra-queue-slots-input').setValue('-1');
    await wrapper.find('button.extra-queue-slots-set').trigger('click');
    await flushPromises();

    expect(adminSetUserExtraQueueSlots).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Extra queue slots must be a whole number of zero or more.');
  });
});

describe('AdminUsersView two-factor reset', () => {
  it('offers the reset only for accounts with two-factor on, asks first, then resets and hides the button', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'a', userName: 'with-2fa', role: 'player', twoFactorEnabled: true }), user({ id: 'b', userName: 'without', role: 'player' })],
      totalCount: 2,
      page: 1,
      pageSize: 25,
    });
    adminResetUserTwoFactor.mockResolvedValue(undefined);
    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    const buttons = wrapper.findAll('[data-testid=admin-reset-two-factor]');
    expect(buttons).toHaveLength(1);

    window.confirm = vi.fn(() => false);
    await buttons[0].trigger('click');
    expect(adminResetUserTwoFactor).not.toHaveBeenCalled();

    window.confirm = vi.fn(() => true);
    await buttons[0].trigger('click');
    await flushPromises();

    expect(adminResetUserTwoFactor).toHaveBeenCalledWith('a');
    expect(wrapper.find('[data-testid=admin-reset-two-factor]').exists()).toBe(false);
  });

  it('shows the failure when the reset is refused', async () => {
    adminListUsers.mockResolvedValue({
      items: [user({ id: 'a', userName: 'with-2fa', role: 'player', twoFactorEnabled: true })],
      totalCount: 1,
      page: 1,
      pageSize: 25,
    });
    adminResetUserTwoFactor.mockRejectedValue(new ApiError(404, { title: 'Not Found' }));
    const wrapper = mount(AdminUsersView, { global });
    await flushPromises();

    await wrapper.find('[data-testid=admin-reset-two-factor]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid=admin-reset-two-factor]').exists()).toBe(true);
    expect(wrapper.find('.error').exists()).toBe(true);
  });
});
