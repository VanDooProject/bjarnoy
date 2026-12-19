// @vitest-environment jsdom
import { createMemoryHistory, createRouter, createWebHistory, type Router } from 'vue-router';
import { describe, expect, it } from 'vitest';
import {
  closeWindow,
  guildLocation,
  leaveWindowTo,
  leaderboardsLocation,
  messagesLocation,
  newGroupLocation,
  NEW_GROUP_ID,
  openWindow,
  profileLocation,
  reportsLocation,
  settingsLocation,
  windowLocation,
  windowRequiresAuth,
} from './modalRoute';

// A history step (router.back/go) navigates asynchronously (popstate). Run it and wait for the navigation it starts to
// finish, instead of guessing a delay that a loaded CI runner can overrun.
function afterNavigation(router: Router, step: () => void): Promise<void> {
  return new Promise((resolve) => {
    const stop = router.afterEach(() => {
      stop();
      resolve();
    });
    step();
  });
}

function testRouter(history = createMemoryHistory()) {
  return createRouter({
    history,
    routes: [
      { path: '/settlement', component: { template: '<div />' } },
      { path: '/docs', component: { template: '<div />' } },
    ],
  });
}

describe('openWindow', () => {
  it('is null without a window key', () => {
    expect(openWindow({})).toBeNull();
    expect(openWindow({ worldId: 'w1' })).toBeNull();
  });

  it('reads every key, valueless ones as a null value', () => {
    expect(openWindow({ report: 'r1' })).toEqual({ kind: 'report', id: 'r1' });
    expect(openWindow({ reports: null })).toEqual({ kind: 'reports' });
    expect(openWindow({ messages: null })).toEqual({ kind: 'messages', conversationId: null });
    expect(openWindow({ messages: 'u-1' })).toEqual({ kind: 'messages', conversationId: 'u-1' });
    expect(openWindow({ profile: null })).toEqual({ kind: 'profile', userName: null });
    expect(openWindow({ profile: 'floki' })).toEqual({ kind: 'profile', userName: 'floki' });
    expect(openWindow({ leaderboards: null })).toEqual({ kind: 'leaderboards' });
    expect(openWindow({ guild: null })).toEqual({ kind: 'guild' });
    expect(openWindow({ settings: null })).toEqual({ kind: 'settings' });
  });

  it('treats an empty profile value as the own profile and an empty report id as no window', () => {
    expect(openWindow({ profile: '' })).toEqual({ kind: 'profile', userName: null });
    expect(openWindow({ report: '' })).toBeNull();
    expect(openWindow({ report: '', settings: null })).toEqual({ kind: 'settings' });
  });

  it('lets the first key win: report, reports, profile, leaderboards, guild, settings', () => {
    const all = { settings: null, guild: null, leaderboards: null, profile: 'floki', reports: null, report: 'r1' };
    expect(openWindow(all)?.kind).toBe('report');
    expect(openWindow({ ...all, report: undefined } as never)?.kind).toBe('reports');
    expect(openWindow({ settings: null, guild: null, leaderboards: null, profile: 'floki' })?.kind).toBe('profile');
    expect(openWindow({ settings: null, guild: null, leaderboards: null })?.kind).toBe('leaderboards');
    expect(openWindow({ settings: null, guild: null })?.kind).toBe('guild');
  });
});

describe('windowRequiresAuth', () => {
  it('is true for Messages and the own profile only', () => {
    expect(windowRequiresAuth({ messages: null })).toBe(true);
    expect(windowRequiresAuth({ messages: 'u-1' })).toBe(true);
    expect(windowRequiresAuth({ profile: null })).toBe(true);
    expect(windowRequiresAuth({ profile: 'floki' })).toBe(false);
    expect(windowRequiresAuth({ settings: null })).toBe(false);
    expect(windowRequiresAuth({})).toBe(false);
  });
});

describe('newGroupLocation', () => {
  it('opens the Messages window on the new-group screen, which openWindow reads back as a conversation id of "new"', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
    await router.push('/settlement');
    expect(newGroupLocation(router)).toMatchObject({ query: { messages: NEW_GROUP_ID } });
    expect(openWindow({ messages: NEW_GROUP_ID })).toEqual({ kind: 'messages', conversationId: NEW_GROUP_ID });
  });
});

describe('messagesLocation', () => {
  it('opens the window with no conversation, or with one', async () => {
    const router = testRouter();
    await router.push('/settlement#q=1&r=2');
    expect(messagesLocation(router)).toMatchObject({ path: '/settlement', hash: '#q=1&r=2', query: { messages: null } });
    expect(messagesLocation(router, 'u-1')).toMatchObject({ query: { messages: 'u-1' } });
  });

  it('swaps the conversation in place and replaces another window', async () => {
    const router = testRouter();
    await router.push('/settlement?messages=u-1');
    expect(messagesLocation(router, 'u-2')).toMatchObject({ query: { messages: 'u-2' } });
    await router.push('/settlement?reports');
    expect(messagesLocation(router)).toMatchObject({ query: { messages: null } });
  });
});

describe('windowLocation', () => {
  it('keeps the current path, hash and other query and adds the key', async () => {
    const router = testRouter();
    await router.push('/settlement?worldId=w1#q=3&r=4&z=0.40');

    expect(reportsLocation(router)).toEqual({
      path: '/settlement',
      hash: '#q=3&r=4&z=0.40',
      query: { worldId: 'w1', reports: null },
    });
    expect(reportsLocation(router, 'r1')).toMatchObject({ query: { worldId: 'w1', report: 'r1' } });
    expect(profileLocation(router)).toMatchObject({ query: { profile: null } });
    expect(profileLocation(router, 'floki')).toMatchObject({ query: { profile: 'floki' } });
    expect(leaderboardsLocation(router)).toMatchObject({ query: { leaderboards: null } });
    expect(guildLocation(router)).toMatchObject({ query: { guild: null } });
    expect(settingsLocation(router)).toMatchObject({ query: { settings: null } });
  });

  it('swaps the key window to window and keeps the page underneath', async () => {
    const router = testRouter();
    await router.push('/docs?profile=floki#top');

    expect(leaderboardsLocation(router)).toEqual({ path: '/docs', hash: '#top', query: { leaderboards: null } });
  });

  it('with no window drops every window key', async () => {
    const router = testRouter();
    await router.push('/settlement?worldId=w1&settings&report=r1#world');

    expect(windowLocation(router, null)).toEqual({ path: '/settlement', hash: '#world', query: { worldId: 'w1' } });
  });

  it('writes a valueless key as ?reports', async () => {
    const router = testRouter();
    await router.push('/settlement');

    expect(router.resolve(reportsLocation(router)).fullPath).toBe('/settlement?reports');
    expect(router.resolve(reportsLocation(router, 'r1')).fullPath).toBe('/settlement?report=r1');
  });
});

// A memory history keeps no `state.back`; a web history (jsdom's) does, as in the browser.
function webRouter() {
  window.history.replaceState(null, '', '/');
  return testRouter(createWebHistory());
}

describe('closeWindow', () => {
  it('goes back when the entry before is the page underneath (hash aside)', async () => {
    const router = webRouter();
    await router.push('/settlement#q=1&r=1&z=0.40');
    await router.push(settingsLocation(router));
    // The map rewrote this entry's camera since.
    await router.replace({ ...(settingsLocation(router) as object), hash: '#q=9&r=9&z=0.40' });

    await afterNavigation(router, () => closeWindow(router));

    expect(router.currentRoute.value.fullPath).toBe('/settlement#q=1&r=1&z=0.40');
    expect(router.options.history.state.forward).toBeTruthy();
  });

  it('replaces instead of going back into another window', async () => {
    const router = webRouter();
    await router.push('/settlement');
    await router.push(settingsLocation(router));
    await router.push(guildLocation(router));

    // The entry before holds another window, not the page: replace, never stack a window behind a window.
    await afterNavigation(router, () => closeWindow(router));

    expect(router.currentRoute.value.fullPath).toBe('/settlement');
    expect(router.options.history.state.forward).toBeFalsy();
  });

  it('replaces with the page without the window key on a direct load', async () => {
    const router = webRouter();
    await router.push('/settlement?worldId=w1&reports#q=3&r=4&z=0.40');

    await afterNavigation(router, () => closeWindow(router));

    expect(router.currentRoute.value.fullPath).toBe('/settlement?worldId=w1#q=3&r=4&z=0.40');
  });

  it('replaces when the entry before is another page', async () => {
    const router = webRouter();
    await router.push('/docs');
    await router.push('/settlement?settings');

    await afterNavigation(router, () => closeWindow(router));

    expect(router.currentRoute.value.fullPath).toBe('/settlement');
    // A replace, so one more step back is /docs.
    await afterNavigation(router, () => router.back());
    expect(router.currentRoute.value.path).toBe('/docs');
  });
});

describe('leaveWindowTo', () => {
  it('goes back when the entry before is the target, and replaces when it is not', async () => {
    const router = webRouter();
    await router.push('/settlement');
    await router.push(messagesLocation(router, 'c-1'));
    await router.push({ path: '/settlement', query: { sharedReport: 'c-1~a' } });
    await afterNavigation(router, () => leaveWindowTo(router, messagesLocation(router, 'c-1')));
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=c-1');
    expect(router.options.history.state.forward).toBeTruthy();

    const other = webRouter();
    await other.push('/settlement');
    await other.push({ path: '/settlement', query: { sharedReport: 'c-1~a' } });
    await afterNavigation(other, () => leaveWindowTo(other, messagesLocation(other, 'c-1')));
    expect(other.currentRoute.value.fullPath).toBe('/settlement?messages=c-1');
    expect(other.options.history.state.forward).toBeFalsy();
  });
});
