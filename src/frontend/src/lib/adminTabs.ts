/**
 * The tabs of the admin area, in display order: one list for the tab bar (`AdminLayout.vue`), the route guards
 * (`meta.adminPermission` in `router/index.ts`) and the `/admin` redirect, so they cannot drift apart.
 * `permission` is the admin permission the tab's endpoints need; the tools tabs call no admin endpoint (they run on the
 * public catalogues and the generator in the browser), so any admin access opens them.
 */
export interface AdminTab {
  id: string;
  path: string;
  /** Key under `adminLayout.tabs` in the locale files. */
  labelKey: string;
  permission?: string;
}

export const ADMIN_TABS: readonly AdminTab[] = [
  { id: 'worlds', path: '/admin/worlds', labelKey: 'worlds', permission: 'admin.worlds' },
  { id: 'users', path: '/admin/users', labelKey: 'users', permission: 'admin.users' },
  { id: 'settlements', path: '/admin/settlements', labelKey: 'settlements', permission: 'admin.settlements' },
  { id: 'reports', path: '/admin/reports', labelKey: 'reports', permission: 'admin.reports' },
  { id: 'activity', path: '/admin/activity', labelKey: 'activity', permission: 'admin.activity' },
  { id: 'economy', path: '/admin/economy', labelKey: 'economy' },
  { id: 'pacing-bench', path: '/admin/pacing-bench', labelKey: 'pacingBench' },
  { id: 'api-keys', path: '/admin/api-keys', labelKey: 'apiKeys', permission: 'admin.apikeys' },
  { id: 'roles', path: '/admin/roles', labelKey: 'roles', permission: 'admin.roles' },
  { id: 'island-lab', path: '/admin/island-lab', labelKey: 'tools' },
];

/** The `meta` of an admin child route: the permission of its tab. */
export function adminTabMeta(id: string): { adminPermission?: string } {
  const permission = ADMIN_TABS.find((t) => t.id === id)?.permission;
  return permission === undefined ? {} : { adminPermission: permission };
}

/** The tabs an account may open, in display order. */
export function visibleAdminTabs(can: (permission: string) => boolean): AdminTab[] {
  return ADMIN_TABS.filter((t) => t.permission === undefined || can(t.permission));
}

/** Where `/admin` leads: the first tab backed by a permission the account holds, else the first tools tab. */
export function firstAdminPath(can: (permission: string) => boolean): string {
  const tabs = visibleAdminTabs(can);
  return (tabs.find((t) => t.permission !== undefined) ?? tabs[0] ?? ADMIN_TABS[0]!).path;
}
