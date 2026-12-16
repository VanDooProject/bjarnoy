import type { ApiKeyAccess } from '../api/types';

/** Translation key (without the leading namespace path) of a permission's label: `admin.users.security` → `admin_users_security`. */
export function permissionKey(id: string): string {
  return id.replace(/\./g, '_');
}

/** Short form of a level for a summary line: `r` / `rw`; empty for none. */
export function accessShort(level: ApiKeyAccess): string {
  return level === 'ReadWrite' ? 'rw' : level === 'Read' ? 'r' : '';
}
