import type { UserResponse } from '../api/types';

/** A signed-in account holding the given admin permissions (all worlds unless `adminWorldIds` says otherwise). */
export function userWithPermissions(
  permissions: UserResponse['permissions'],
  adminWorldIds: UserResponse['adminWorldIds'] = {},
): UserResponse {
  return {
    id: 'viewer',
    userName: 'viewer',
    permissions,
    adminWorldIds,
    status: 'active',
    displayName: null,
    isPremium: false,
    preferredLocale: null,
  };
}
