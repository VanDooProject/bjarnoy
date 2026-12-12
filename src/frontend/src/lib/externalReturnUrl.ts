import type { RouteLocationNormalizedLoaded } from 'vue-router';

/** Only a path inside the app: a redirect target must not lead off the site (`//host`, `https://…`). */
export function localPath(url: string): string {
  return url.startsWith('/') && !url.startsWith('//') ? url : '/';
}

/** Where the password form of /login and /register sends the player after logging in. */
export function passwordRedirect(route: RouteLocationNormalizedLoaded): string {
  return typeof route.query.redirect === 'string' ? localPath(route.query.redirect) : '/';
}

/**
 * Where an external login started on `route` returns the player: on /login and /register the target the password form
 * would use (not the form itself, which would land a signed-in player back on it), a login for a linked world carries
 * the world along; everywhere else the screen it was started on.
 */
export function externalReturnUrl(route: RouteLocationNormalizedLoaded): string {
  if (route.name === 'login' || route.name === 'register') {
    const worldId = route.query.worldId;
    if (route.name === 'login' && typeof worldId === 'string') return `/?worldId=${encodeURIComponent(worldId)}`;
    return passwordRedirect(route);
  }
  return route.fullPath;
}
