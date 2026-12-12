import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';
import { windowRequiresAuth } from '../lib/modalRoute';

/** The subset of the auth store's state this guard actually reads — kept narrow so it's easy to fake in a test. */
export interface AuthGuardState {
  isAuthenticated: boolean;
  isAdmin: boolean;
  /** The server rejected the stored refresh token and the returning-player login is loading (`endRejectedSession`). */
  sessionEnded: boolean;
}

declare module 'vue-router' {
  interface RouteMeta {
    requiresAuth?: boolean;
    requiresAdmin?: boolean;
  }
}

/**
 * Pure redirect decision for the `requiresAuth`/`requiresAdmin` route meta
 * flags — split out from `router/index.ts`'s `beforeEach` so it can be unit
 * tested without a real router or a mounted app (this project's Vitest setup
 * runs in a Node environment with no DOM — see `vitest.config.ts`).
 *
 * - Unauthenticated hitting `requiresAuth`/`requiresAdmin` → `/login?redirect=<path>`.
 * - Authenticated-non-admin hitting `requiresAdmin` → `/` (not `/login`, so
 *   as not to leak that an admin-only route exists to someone who is merely
 *   not an admin).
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

  if (to.meta.requiresAdmin === true && !auth.isAdmin) {
    return { path: '/' };
  }

  return true;
}
