// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminRolesView from './AdminRolesView.vue';
import { ApiError } from '../../api/client';
import type { AdminRoleAssignmentResponse, AdminRoleResponse } from '../../api/types';
import { createTestI18n } from '../../test/i18n';
import adminRoles from '../../i18n/locales/en/adminRoles.json';

const mocks = vi.hoisted(() => ({
  adminListPermissions: vi.fn(),
  adminListRoles: vi.fn(),
  adminCreateRole: vi.fn(),
  adminUpdateRole: vi.fn(),
  adminDeleteRole: vi.fn(),
  adminListGroups: vi.fn(),
  adminCreateGroup: vi.fn(),
  adminListGroupMembers: vi.fn(),
  adminAddGroupMember: vi.fn(),
  adminListRoleAssignments: vi.fn(),
  adminPreviewWorldPatterns: vi.fn(),
  adminCreateRoleAssignment: vi.fn(),
  adminUpdateRoleAssignment: vi.fn(),
  adminDeleteRoleAssignment: vi.fn(),
  adminLookupUsers: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: mocks };
});

const global = { plugins: [createTestI18n({ adminRoles })] };

const sysadmin: AdminRoleResponse = {
  id: 'r-sys',
  name: 'Sysadmin',
  description: null,
  isSystem: true,
  permissions: { 'admin.worlds': 'ReadWrite', 'admin.users': 'ReadWrite' },
  assignmentCount: 1,
};
const moderator: AdminRoleResponse = {
  id: 'r-mod',
  name: 'Moderator',
  description: 'Moderates',
  isSystem: false,
  permissions: { 'admin.users': 'Read' },
  assignmentCount: 0,
};
const assignment: AdminRoleAssignmentResponse = {
  id: 'a-1',
  roleId: 'r-mod',
  roleName: 'Moderator',
  userId: 'u-1',
  userName: 'ragnar',
  groupId: null,
  groupName: null,
  worldIds: [],
  worldPatterns: ['daily-*'],
  matchedWorldIds: ['w-1'],
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  window.confirm = vi.fn(() => true);
  mocks.adminListPermissions.mockResolvedValue([
    { id: 'admin.worlds', worldScoped: true, description: 'Worlds' },
    { id: 'admin.users', worldScoped: false, description: 'Users' },
  ]);
  mocks.adminListRoles.mockResolvedValue([sysadmin, moderator]);
  mocks.adminListGroups.mockResolvedValue([{ id: 'g-1', name: 'Night shift', description: null, memberCount: 2 }]);
  mocks.adminListRoleAssignments.mockResolvedValue([assignment]);
  mocks.adminPreviewWorldPatterns.mockImplementation(async (patterns: string[]) =>
    patterns.includes('*')
      ? [
          { worldId: 'w-1', name: 'daily-1' },
          { worldId: 'w-2', name: 'Midgard' },
        ]
      : [{ worldId: 'w-1', name: 'daily-1' }],
  );
});

async function mountView() {
  const wrapper = mount(AdminRolesView, { global });
  await flushPromises();
  return wrapper;
}

describe('AdminRolesView', () => {
  it('lists roles, groups and assignments', async () => {
    const wrapper = await mountView();

    expect(wrapper.get('[data-testid="role-r-sys"]').text()).toContain('Sysadmin');
    expect(wrapper.get('[data-testid="role-r-sys"]').text()).toContain('System role');
    expect(wrapper.get('[data-testid="role-r-mod"]').text()).toContain('admin.users:r');
    expect(wrapper.get('[data-testid="group-g-1"]').text()).toContain('Night shift');
    const row = wrapper.get('[data-testid="assignment-a-1"]').text();
    expect(row).toContain('ragnar');
    expect(row).toContain('daily-*');
  });

  it('shows the Sysadmin role locked: no delete, no editable matrix, no save', async () => {
    const wrapper = await mountView();

    expect(wrapper.find('[data-testid="role-delete-r-sys"]').exists()).toBe(false);
    await wrapper.get('[data-testid="role-edit-r-sys"]').trigger('click');

    expect(wrapper.find('[data-testid="role-locked"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="role-save"]').exists()).toBe(false);
    const radio = wrapper.get('[data-testid="permission-admin.worlds-ReadWrite"]').element as HTMLInputElement;
    expect(radio.checked).toBe(true);
    expect(radio.disabled).toBe(true);
  });

  it('creates a role from the matrix, sending only the permissions above none', async () => {
    mocks.adminCreateRole.mockResolvedValue({ ...moderator, id: 'r-new', name: 'Support' });
    const wrapper = await mountView();

    await wrapper.get('[data-testid="role-new"]').trigger('click');
    await wrapper.get('[data-testid="role-name"]').setValue('  Support ');
    await wrapper.get('[data-testid="permission-admin.users-Read"]').setValue(true);
    await wrapper.get('[data-testid="permission-admin.worlds-ReadWrite"]').setValue(true);
    await wrapper.get('[data-testid="permission-admin.worlds-None"]').setValue(true);
    await wrapper.get('[data-testid="role-editor"]').trigger('submit');
    await flushPromises();

    expect(mocks.adminCreateRole).toHaveBeenCalledWith({
      name: 'Support',
      description: null,
      permissions: { 'admin.users': 'Read' },
    });
    // The lists are reloaded and the editor closes.
    expect(mocks.adminListRoles).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-testid="role-editor"]').exists()).toBe(false);
  });

  it('updates an existing role and shows a server rejection in the editor', async () => {
    mocks.adminUpdateRole.mockRejectedValue(new ApiError(400, { title: 'Bad', detail: 'A role with this name exists.' }));
    const wrapper = await mountView();

    await wrapper.get('[data-testid="role-edit-r-mod"]').trigger('click');
    await wrapper.get('[data-testid="permission-admin.users-ReadWrite"]').setValue(true);
    await wrapper.get('[data-testid="role-editor"]').trigger('submit');
    await flushPromises();

    expect(mocks.adminUpdateRole).toHaveBeenCalledWith('r-mod', {
      name: 'Moderator',
      description: 'Moderates',
      permissions: { 'admin.users': 'ReadWrite' },
    });
    expect(wrapper.get('[data-testid="role-error"]').text()).toBe('A role with this name exists.');
  });

  it('adds a group assignment for all worlds as the pattern *', async () => {
    mocks.adminCreateRoleAssignment.mockResolvedValue(assignment);
    const wrapper = await mountView();

    await wrapper.get('[data-testid="assignment-new"]').trigger('click');
    expect((wrapper.get('[data-testid="assignment-save"]').element as HTMLButtonElement).disabled).toBe(true);

    await wrapper.get('[data-testid="assignment-role"]').setValue('r-mod');
    await wrapper.get('[data-testid="assignment-kind-group"]').setValue(true);
    await wrapper.get('[data-testid="assignment-group"]').setValue('g-1');
    await wrapper.get('[data-testid="scope-all-worlds"]').setValue(true);
    await wrapper.get('[data-testid="assignment-editor"]').trigger('submit');
    await flushPromises();

    expect(mocks.adminCreateRoleAssignment).toHaveBeenCalledWith({
      roleId: 'r-mod',
      groupId: 'g-1',
      worldIds: [],
      worldPatterns: ['*'],
    });
  });

  it('adds a user assignment for picked worlds and a name pattern with a live preview', async () => {
    vi.useFakeTimers();
    mocks.adminCreateRoleAssignment.mockResolvedValue(assignment);
    mocks.adminLookupUsers.mockResolvedValue([
      { kind: 'user', userId: 'u-9', userName: 'floki', displayName: null, status: 'active', via: 'user', matchedName: null, worldName: null, settlementId: null, settlementName: null },
    ]);
    const wrapper = await mountView();

    await wrapper.get('[data-testid="assignment-new"]').trigger('click');
    await wrapper.get('[data-testid="assignment-role"]').setValue('r-mod');
    await wrapper.get('[data-testid="assignment-user-lookup-input"]').setValue('flo');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await wrapper.get('[data-testid="assignment-user-lookup-pick-u-9"]').trigger('mousedown');

    await wrapper.get('[data-testid="scope-world-w-2"]').setValue(true);
    await wrapper.get('[data-testid="scope-pattern-input"]').setValue('daily-*');
    await wrapper.get('[data-testid="scope-pattern-add"]').trigger('click');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    vi.useRealTimers();

    // The preview is the server's match, not a copy of the glob.
    expect(mocks.adminPreviewWorldPatterns).toHaveBeenLastCalledWith(['daily-*'], expect.anything());
    expect(wrapper.get('[data-testid="scope-preview"]').text()).toContain('daily-1');

    await wrapper.get('[data-testid="assignment-editor"]').trigger('submit');
    await flushPromises();

    expect(mocks.adminCreateRoleAssignment).toHaveBeenCalledWith({
      roleId: 'r-mod',
      userId: 'u-9',
      worldIds: ['w-2'],
      worldPatterns: ['daily-*'],
    });
  });

  it('turning on all worlds replaces the other world choices', async () => {
    const wrapper = await mountView();
    await wrapper.get('[data-testid="assignment-new"]').trigger('click');
    await wrapper.get('[data-testid="scope-world-w-1"]').setValue(true);

    await wrapper.get('[data-testid="scope-all-worlds"]').setValue(true);

    expect(wrapper.find('[data-testid="scope-world-w-1"]').exists()).toBe(false);
    await wrapper.get('[data-testid="scope-all-worlds"]').setValue(false);
    expect((wrapper.get('[data-testid="scope-world-w-1"]').element as HTMLInputElement).checked).toBe(false);
  });

  it('edits the worlds of an assignment in place', async () => {
    mocks.adminUpdateRoleAssignment.mockResolvedValue(assignment);
    const wrapper = await mountView();

    await wrapper.get('[data-testid="assignment-edit-a-1"]').trigger('click');
    await wrapper.get('[data-testid="scope-pattern-remove-daily-*"]').trigger('click');
    await wrapper.get('[data-testid="scope-world-w-2"]').setValue(true);
    await wrapper.get('[data-testid="assignment-edit-save"]').trigger('click');
    await flushPromises();

    expect(mocks.adminUpdateRoleAssignment).toHaveBeenCalledWith('a-1', { worldIds: ['w-2'], worldPatterns: [] });
  });

  it('adds a member to a group through the user lookup', async () => {
    vi.useFakeTimers();
    mocks.adminListGroupMembers.mockResolvedValue([]);
    mocks.adminAddGroupMember.mockResolvedValue({ userId: 'u-9', userName: 'floki', displayName: null });
    mocks.adminLookupUsers.mockResolvedValue([
      { kind: 'user', userId: 'u-9', userName: 'floki', displayName: null, status: 'active', via: 'user', matchedName: null, worldName: null, settlementId: null, settlementName: null },
    ]);
    const wrapper = await mountView();

    await wrapper.get('[data-testid="group-members-g-1"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="group-member-input"]').setValue('flo');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await wrapper.get('[data-testid="group-member-pick-u-9"]').trigger('mousedown');
    await flushPromises();
    vi.useRealTimers();

    expect(mocks.adminAddGroupMember).toHaveBeenCalledWith('g-1', 'u-9');
    expect(wrapper.get('[data-testid="group-member-list"]').text()).toContain('floki');
  });

  it('shows a load error when the lists cannot be read', async () => {
    mocks.adminListRoles.mockRejectedValue(new Error('down'));
    const wrapper = await mountView();

    expect(wrapper.get('[data-testid="roles-load-error"]').text()).toBe('Could not load roles and groups.');
  });
});
