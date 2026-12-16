// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { router } from './index';
import { resolveAuthGuard } from './authGuard';

const ANONYMOUS = { isAuthenticated: false, hasAdminAccess: false, can: () => false, sessionEnded: false };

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

describe('the old Messages pages redirect to the Messages window', () => {
  it('/messages opens the window with no conversation', () => {
    expect(router.getRoutes().find((r) => r.path === '/messages')?.redirect).toEqual({ path: '/settlement', query: { messages: null } });
  });

  it('/messages/:conversationId opens the window on that conversation', () => {
    const record = router.getRoutes().find((r) => r.path === '/messages/:conversationId');
    const redirect = record?.redirect as (to: { params: { conversationId: string } }) => unknown;
    expect(redirect({ params: { conversationId: 'u-1' } })).toEqual({ path: '/settlement', query: { messages: 'u-1' } });
  });

  it('a Messages window needs an account', () => {
    const window = router.resolve('/settlement?messages=u-1') as Parameters<typeof resolveAuthGuard>[0];
    expect(resolveAuthGuard(window, ANONYMOUS)).toEqual({ path: '/login', query: { redirect: window.fullPath } });
    expect(resolveAuthGuard(window, { ...ANONYMOUS, isAuthenticated: true })).toBe(true);
  });
});
