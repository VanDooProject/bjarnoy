import { describe, expect, it } from 'vitest';
import type { LocationQuery, RouteLocationNormalized } from 'vue-router';
import { resolveAuthGuard } from './authGuard';

function routeTo(meta: RouteLocationNormalized['meta'], fullPath = '/some/path', query: LocationQuery = {}): RouteLocationNormalized {
  return { meta, fullPath, query } as RouteLocationNormalized;
}

describe('resolveAuthGuard', () => {
  it('lets an unauthenticated visitor through to a route with no auth requirement', () => {
    const result = resolveAuthGuard(routeTo({}), { isAuthenticated: false, isAdmin: false, sessionEnded: false });
    expect(result).toBe(true);
  });

  it('redirects an unauthenticated visitor to /login with a redirect query for requiresAuth', () => {
    const result = resolveAuthGuard(
      routeTo({ requiresAuth: true }, '/settlement'),
      { isAuthenticated: false, isAdmin: false, sessionEnded: false },
    );
    expect(result).toEqual({ path: '/login', query: { redirect: '/settlement' } });
  });

  it('redirects an unauthenticated visitor to /login for requiresAdmin too', () => {
    const result = resolveAuthGuard(
      routeTo({ requiresAdmin: true }, '/admin'),
      { isAuthenticated: false, isAdmin: false, sessionEnded: false },
    );
    expect(result).toEqual({ path: '/login', query: { redirect: '/admin' } });
  });

  it('lets an authenticated non-admin through to a requiresAuth route', () => {
    const result = resolveAuthGuard(routeTo({ requiresAuth: true }), { isAuthenticated: true, isAdmin: false, sessionEnded: false });
    expect(result).toBe(true);
  });

  it('redirects an authenticated non-admin away from a requiresAdmin route, to / rather than /login', () => {
    const result = resolveAuthGuard(routeTo({ requiresAdmin: true }), { isAuthenticated: true, isAdmin: false, sessionEnded: false });
    expect(result).toEqual({ path: '/' });
  });

  it('lets an authenticated admin through to a requiresAdmin route', () => {
    const result = resolveAuthGuard(routeTo({ requiresAdmin: true }), { isAuthenticated: true, isAdmin: true, sessionEnded: false });
    expect(result).toBe(true);
  });

  it('lets no navigation through once a rejected refresh token ended the session', () => {
    const result = resolveAuthGuard(routeTo({}, '/settlement'), { isAuthenticated: false, isAdmin: false, sessionEnded: true });
    expect(result).toBe(false);
  });

  it('sends an unauthenticated visitor to /login for an own-profile window, back to the same URL afterwards', () => {
    const result = resolveAuthGuard(routeTo({}, '/settlement?profile#q=1&r=2&z=0.40', { profile: null }), {
      isAuthenticated: false,
      isAdmin: false,
      sessionEnded: false,
    });
    expect(result).toEqual({ path: '/login', query: { redirect: '/settlement?profile#q=1&r=2&z=0.40' } });
  });

  it("lets an unauthenticated visitor open someone else's profile or the settings window", () => {
    const anonymous = { isAuthenticated: false, isAdmin: false, sessionEnded: false };
    expect(resolveAuthGuard(routeTo({}, '/settlement?profile=floki', { profile: 'floki' }), anonymous)).toBe(true);
    expect(resolveAuthGuard(routeTo({}, '/settlement?settings', { settings: null }), anonymous)).toBe(true);
  });

  it('lets an authenticated visitor open the own-profile window', () => {
    const result = resolveAuthGuard(routeTo({}, '/settlement?profile', { profile: null }), { isAuthenticated: true, isAdmin: false, sessionEnded: false });
    expect(result).toBe(true);
  });
});
