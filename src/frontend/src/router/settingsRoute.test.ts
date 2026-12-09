// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { router } from './index';
import { resolveAuthGuard } from './authGuard';

const ANONYMOUS = { isAuthenticated: false, isAdmin: false, sessionEnded: false };

describe('modal windows are not routes', () => {
  it.each(['/settings', '/reports', '/reports/r1', '/profile', '/profile/floki', '/leaderboards', '/guild'])(
    'the old %s route is gone (not-found)',
    (path) => {
      expect(router.resolve(path).name).toBe('not-found');
    },
  );

  it('/settlement?settings is the settlement route and needs no account', () => {
    const resolved = router.resolve('/settlement?settings');

    expect(resolved.name).toBe('settlement');
    expect(resolved.meta.requiresAuth).toBeFalsy();
    expect(resolveAuthGuard(resolved as Parameters<typeof resolveAuthGuard>[0], ANONYMOUS)).toBe(true);
  });

  it('an own-profile window needs an account, someone elses does not', () => {
    const own = router.resolve('/settlement?profile#q=1&r=2&z=0.40') as Parameters<typeof resolveAuthGuard>[0];
    const other = router.resolve('/settlement?profile=floki') as Parameters<typeof resolveAuthGuard>[0];

    expect(resolveAuthGuard(own, ANONYMOUS)).toEqual({ path: '/login', query: { redirect: own.fullPath } });
    expect(resolveAuthGuard(own, { ...ANONYMOUS, isAuthenticated: true })).toBe(true);
    expect(resolveAuthGuard(other, ANONYMOUS)).toBe(true);
  });
});
