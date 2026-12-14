import { sharedReportKey } from './messages/reportCards';
import { stringifyQuery, type LocationQuery, type LocationQueryRaw, type RouteLocationRaw, type Router } from 'vue-router';

/**
 * The modal windows (reports, one report, messages, profiles, leaderboards, guild, settings) are not routes: each is a query key on
 * whatever page it sits over, so the URL holds the page underneath and its camera hash
 * (`/settlement?report=01a2…#q=3&r=4&z=0.40`). App.vue renders the page through its one `<router-view>` and the window
 * from `openWindow(route.query)` on top. This file is the one place that knows the keys.
 */

/** The window keys, in the order the first present one wins when a URL carries several. */
export const WINDOW_KEYS = ['report', 'sharedReport', 'reports', 'messages', 'profile', 'leaderboards', 'guild', 'settings'] as const;

export type OpenWindow =
  | { kind: 'report'; id: string }
  /** A report shared in a chat: `key` is `<conversationId>~<attachmentId>` (lib/messages/reportCards.ts). */
  | { kind: 'sharedReport'; key: string }
  | { kind: 'reports' }
  /** `conversationId` null: the conversation list with nothing selected; `NEW_GROUP_ID`: the new-group screen. */
  | { kind: 'messages'; conversationId: string | null }
  /** `userName` null: the own profile. */
  | { kind: 'profile'; userName: string | null }
  | { kind: 'leaderboards' }
  | { kind: 'guild' }
  | { kind: 'settings' };

function firstValue(value: LocationQuery[string] | undefined): string | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/** The window a query asks for, or null. A valueless key (`?reports`) is a query value of null. */
export function openWindow(query: LocationQuery): OpenWindow | null {
  for (const key of WINDOW_KEYS) {
    if (!(key in query)) continue;
    const value = firstValue(query[key]);
    switch (key) {
      case 'report':
        // `?report=` names no report: not a window.
        if (value) return { kind: 'report', id: value };
        break;
      case 'sharedReport':
        if (value) return { kind: 'sharedReport', key: value };
        break;
      case 'profile':
        return { kind: 'profile', userName: value || null };
      case 'messages':
        return { kind: 'messages', conversationId: value || null };
      default:
        return { kind: key };
    }
  }
  return null;
}

/** Whether the window needs a signed-in user: Messages, and the own profile (someone else's is public). */
export function windowRequiresAuth(query: LocationQuery): boolean {
  const window = openWindow(query);
  return window?.kind === 'messages' || window?.kind === 'sharedReport' || (window?.kind === 'profile' && window.userName === null);
}

function windowQuery(window: OpenWindow): LocationQueryRaw {
  switch (window.kind) {
    case 'report':
      return { report: window.id };
    case 'sharedReport':
      return { sharedReport: window.key };
    case 'profile':
      return { profile: window.userName };
    case 'messages':
      return { messages: window.conversationId };
    default:
      return { [window.kind]: null };
  }
}

function withoutWindowKeys(query: LocationQuery): LocationQuery {
  const rest: LocationQuery = { ...query };
  for (const key of WINDOW_KEYS) delete rest[key];
  return rest;
}

/**
 * The current page with `window` open over it: the current path, hash and query, with every window key replaced by the new
 * one. A modal-to-modal navigation (profile -> leaderboards, list -> one report) swaps the key and keeps the page underneath.
 * `null` is the current page with no window.
 */
export function windowLocation(router: Router, window: OpenWindow | null): RouteLocationRaw {
  const current = router.currentRoute.value;
  return {
    path: current.path,
    hash: current.hash,
    query: { ...withoutWindowKeys(current.query), ...(window ? windowQuery(window) : {}) },
  };
}

/** The reports inbox (the list, or with `reportId` the list with that report's row open) over the current page. */
export function reportsLocation(router: Router, reportId?: string): RouteLocationRaw {
  return windowLocation(router, reportId ? { kind: 'report', id: reportId } : { kind: 'reports' });
}

/** The `?messages=` value of the new-group screen (a conversation id is a GUID, so it never collides). */
export const NEW_GROUP_ID = 'new';

/** The Messages window (the conversation list, or with `conversationId` that conversation open) over the current page. */
export function messagesLocation(router: Router, conversationId?: string): RouteLocationRaw {
  return windowLocation(router, { kind: 'messages', conversationId: conversationId || null });
}

/** The Messages window on the new-group screen. */
export function newGroupLocation(router: Router): RouteLocationRaw {
  return messagesLocation(router, NEW_GROUP_ID);
}

/** A report shared in a chat, in the Reports window's detail, over the current page. */
export function sharedReportLocation(router: Router, conversationId: string, attachmentId: string): RouteLocationRaw {
  return windowLocation(router, { kind: 'sharedReport', key: sharedReportKey(conversationId, attachmentId) });
}

/** A profile (someone's by user name, the own one without) over the current page. */
export function profileLocation(router: Router, userName?: string): RouteLocationRaw {
  return windowLocation(router, { kind: 'profile', userName: userName || null });
}

export function leaderboardsLocation(router: Router): RouteLocationRaw {
  return windowLocation(router, { kind: 'leaderboards' });
}

export function guildLocation(router: Router): RouteLocationRaw {
  return windowLocation(router, { kind: 'guild' });
}

/** The per-device settings (HUD, ring size, graphics) over the current page. */
export function settingsLocation(router: Router): RouteLocationRaw {
  return windowLocation(router, { kind: 'settings' });
}

/**
 * Closes the open window: back in history when the entry before is the page underneath (same path and query, whatever camera
 * hash it carries; scroll position and all), otherwise a replace with the current page without the window keys (a direct
 * load, a reload, a link opened in a new tab). The one implementation every window close uses (RouteModal.vue's ×, Escape,
 * backdrop and mobile chevron, and anything that closes the window on purpose, e.g. a report's "show on map" link).
 */
export function closeWindow(router: Router): void {
  leaveWindowTo(router, windowLocation(router, null) as { path: string; hash: string; query: LocationQuery });
}

/**
 * Goes to `target` the way closing does: back in history when the entry before is that very location (no second copy of it in
 * the history), otherwise a replace. Used by closeWindow and by a window that returns to the one it was opened from (a shared
 * report back to its chat).
 */
export function leaveWindowTo(router: Router, target: { path: string; hash: string; query: LocationQuery } | RouteLocationRaw): void {
  const resolved = router.resolve(target);
  // Via the router's own history object, not the global `window.history`, so it works against a memory history in tests too.
  const state = router.options.history.state as { back?: unknown };
  if (typeof state.back === 'string') {
    const back = router.resolve(state.back);
    if (back.path === resolved.path && stringifyQuery(back.query) === stringifyQuery(resolved.query)) {
      router.back();
      return;
    }
  }
  void router.replace(target);
}
