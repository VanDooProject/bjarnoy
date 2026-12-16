import { describe, expect, it } from 'vitest';
import { ADMIN_TABS, adminTabMeta, firstAdminPath, visibleAdminTabs } from './adminTabs';

const holds = (...ids: string[]) => (permission: string) => ids.includes(permission);

describe('adminTabs', () => {
  it('shows every tab to an account holding every permission', () => {
    const all = ADMIN_TABS.flatMap((t) => (t.permission ? [t.permission] : []));
    expect(visibleAdminTabs(holds(...all)).map((t) => t.id)).toEqual(ADMIN_TABS.map((t) => t.id));
  });

  it('shows the tools tabs plus the tabs of the held permissions', () => {
    expect(visibleAdminTabs(holds('admin.reports', 'admin.roles')).map((t) => t.id)).toEqual([
      'reports',
      'economy',
      'pacing-bench',
      'roles',
      'island-lab',
    ]);
  });

  it('leads /admin to the first tab backed by a held permission, not to a tools tab', () => {
    expect(firstAdminPath(holds('admin.roles'))).toBe('/admin/roles');
    expect(firstAdminPath(holds('admin.users', 'admin.reports'))).toBe('/admin/users');
    expect(firstAdminPath(holds('admin.worlds'))).toBe('/admin/worlds');
  });

  it('falls back to the first tools tab when only tools are open', () => {
    expect(firstAdminPath(holds())).toBe('/admin/economy');
  });

  it('gives a route the permission of its tab, none for a tools tab', () => {
    expect(adminTabMeta('users')).toEqual({ adminPermission: 'admin.users' });
    expect(adminTabMeta('roles')).toEqual({ adminPermission: 'admin.roles' });
    expect(adminTabMeta('economy')).toEqual({});
  });
});
