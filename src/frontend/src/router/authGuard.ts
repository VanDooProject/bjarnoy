import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';
import { firstAdminPath } from '../lib/adminTabs';
import { windowRequiresAuth } from '../lib/modalRoute';

/** The subset of the auth store's state this guard actually reads — kept narrow so it's easy to fake in a test. */
export interface AuthGuardState {
  isAuthenticated: boolean;
  hasAdminAccess: boolean;
  /** Whether the account holds a permission (any world); see the auth store's `can`. */
  can: (permission: string) => boolean;
  /** The server rejected the stored refresh token and the returning-player login is loading (`endRejectedSession`). */
  sessionEnded: boolean;
}

declare module 'vue-router' {
  interface RouteMeta {
    requiresAuth?: boolean;
    requiresAdmin?: boolean;
    /** With `requiresAdmin`: the admin permission the route needs; without it, any admin access is enough. */
    adminPermission?: string;
  }
}

/**
 * Pure redirect decision for the `requiresAuth`/`requiresAdmin`/`adminPermission` route meta
 * flags — split out from `router/index.ts`'s `beforeEach` so it can be unit
 * tested without a real router or a mounted app (this project's Vitest setup
 * runs in a Node environment with no DOM — see `vitest.config.ts`).
 *
 * - Unauthenticated hitting `requiresAuth`/`requiresAdmin` → `/login?redirect=<path>`.
 * - Authenticated without admin access, or without the route's `adminPermission`,
 *   hitting `requiresAdmin` → `/` (not `/login`, so as not to leak that an
 *   admin-only route exists to someone who is merely not an admin).
 * - `/admin` itself → the first admin tab the account may open.
 * - A session that just ended on a rejected refresh token → no navigation at
 *   all (`false`): the page is already being replaced by the returning-player
 *   login, and rendering the target first would start its polls with no JWT.
 */
export function resolveAuthGuard(
  to: RouteLocationNormalized,
  auth: AuthGuardState,
): RouteLocationRaw | boolean {
  if (auth.sessionEnded) return false;

  // The own profile is a window over any page (`?profile`), so the page's own meta does not say it needs a user.
  const needsAuth = to.meta.requiresAuth === true || to.meta.requiresAdmin === true || windowRequiresAuth(to.query);

  if (needsAuth && !auth.isAuthenticated) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }

  if (to.meta.requiresAdmin === true) {
    if (!auth.hasAdminAccess) return { path: '/' };
    // Route meta is merged over the matched records, so a child's permission sits next to the layout's `requiresAdmin`.
    const permission = to.meta.adminPermission;
    if (permission !== undefined && !auth.can(permission)) return { path: '/' };
    if (to.name === 'admin-index') return { path: firstAdminPath(auth.can) };
  }

  return true;
}
