import { defineStore } from 'pinia';
import { ApiError, api, authHooks, isTransientFailure } from '../api/client';
import type {
  AuthResponse,
  ExternalCompleteResponse,
  ExternalIntent,
  ExternalLinksResponse,
  ExternalProviderInfo,
  TwoFactorRecoveryCodesResponse,
  TwoFactorRequiredResponse,
  TwoFactorSetupResponse,
  TwoFactorStatusResponse,
  UserResponse,
} from '../api/types';
import { API_BASE_URL } from '../config';
import { setLocale } from '../i18n';
import { isSupportedLocale } from '../i18n/locale';
import { clearExternalNonce, readExternalNonce, storeExternalNonce, storeExternalOrigin, type ExternalOrigin } from '../lib/externalNonce';
import { leaveToReturningLogin } from '../lib/leaveSession';
import { clearStoredRefreshToken, readStoredAccountName, readStoredRefreshToken, storeLogin } from '../lib/storedLogin';

// Auth endpoints are called directly with fetch, not through `api` in
// api/client.ts: that module's `request()` attaches the access token and
// retries once on 401 via this store's hooks, which login/register/refresh
// themselves must not do (a failed login is not an expired token).
// A caller may pass `timeoutMs`: login does, so a dead server doesn't leave
// "Checking your account…" hanging forever.
const LOGIN_TIMEOUT_MS = 30_000;

/** The request never reached the server (offline, DNS, refused): fetch itself rejected with a TypeError. */
export class AuthNetworkError extends Error {
  constructor(cause: unknown) {
    super('Could not reach the server', { cause });
    this.name = 'AuthNetworkError';
  }
}

async function post<T>(path: string, body: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.timeoutMs !== undefined ? AbortSignal.timeout(opts.timeoutMs) : undefined,
    });
  } catch (err) {
    if (err instanceof TypeError) throw new AuthNetworkError(err);
    throw err;
  }
  if (!res.ok) {
    const problem = await res.json().catch(() => undefined);
    throw new ApiError(res.status, problem);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function getMe(accessToken: string): Promise<UserResponse> {
  const res = await fetch(`${API_BASE_URL}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const problem = await res.json().catch(() => undefined);
    throw new ApiError(res.status, problem);
  }
  return (await res.json()) as UserResponse;
}

// Module-level, not store state: it is a promise, not something to serialise or devtools-inspect.
let refreshInFlight: Promise<boolean> | null = null;

/**
 * Tabs share the stored refresh token, and the server spends it on first use. Two tabs refreshing at once (a browser
 * restart restoring both) would get one of them rejected, and a rejection ends the session and forgets the local
 * identity that the other tab just renewed. The Web Lock makes the tabs take turns, so the second one reads the token
 * the first one stored. Browsers only offer `navigator.locks` in a secure context; without it the refresh runs as is.
 */
function withRefreshLock(run: () => Promise<boolean>): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('bjarnoy.auth.refresh', run) : run();
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    user: null as UserResponse | null,
    // In-memory only, unlike the refresh token below: it disappears on
    // reload rather than sitting in storage. The refresh token has to
    // survive a reload to avoid forcing a re-login every visit, so it lives
    // in localStorage — the same tradeoff `stores/player.ts` already makes
    // for the local player id, and the same XSS caveat applies here too.
    accessToken: null as string | null,
    // Has `ensureInitialized` run yet? Lets the router guard await a single
    // startup attempt to restore a session, instead of every navigation
    // re-triggering it.
    initialized: false,
    // Set when any API call comes back 403 { error: "user_locked" } — see
    // `AccountRestrictedBanner.vue`, which reads this to show its banner.
    accountLocked: false,
    // Set when the server rejected the stored refresh token: the page is being replaced by the returning-player login
    // (see `endRejectedSession`), so the router guard lets no navigation through in the meantime.
    sessionEnded: false,
  }),
  getters: {
    isAuthenticated: (state) => state.user !== null,
    /** Holds at least one admin permission: the admin area and the docs admin notes are for these accounts. */
    hasAdminAccess: (state) => Object.keys(state.user?.permissions ?? {}).length > 0,
    /**
     * Whether the account holds `permission` at `level` or higher; with `worldId` also in that world (a world-scoped
     * permission held only in some worlds). The server checks again on every call: this only shows and hides the UI.
     */
    can:
      (state) =>
      (permission: string, level: 'Read' | 'ReadWrite' = 'Read', worldId?: string): boolean => {
        const held = state.user?.permissions?.[permission];
        if (held !== 'Read' && held !== 'ReadWrite') return false;
        if (level === 'ReadWrite' && held !== 'ReadWrite') return false;
        if (worldId === undefined) return true;
        const worlds = state.user?.adminWorldIds?.[permission];
        return worlds === undefined || worlds === null || worlds.includes(worldId);
      },
    /**
     * Whether the account may lock out `target` (lock, ban, 2FA reset, remove sign-in links, end sessions): an account that
     * holds admin permissions itself needs `admin.sysadmin`, the same rule the server enforces.
     */
    canLockOut(): (target: { id: string; hasAdminPermissions: boolean }) => boolean {
      return (target) => target.id === this.user?.id || !target.hasAdminPermissions || this.can('admin.sysadmin', 'ReadWrite');
    },
    isPremium: (state) => state.user?.isPremium ?? false,
  },
  actions: {
    applyAuthResponse(response: AuthResponse) {
      this.user = response.user;
      this.accessToken = response.accessToken;
      storeLogin(response.refreshToken, response.user.userName);
      this.applyUserLocale(response.user);
    },
    // The account's saved locale (if any) wins over whatever was already
    // detected/stored on this device — see detectInitialLocale's precedence
    // in i18n/locale.ts, which this keeps in sync with after the fact for
    // the login/register/refresh/me responses that arrive after boot.
    applyUserLocale(user: UserResponse) {
      if (isSupportedLocale(user.preferredLocale)) {
        setLocale(user.preferredLocale);
      }
    },
    clearSession() {
      this.user = null;
      this.accessToken = null;
      clearStoredRefreshToken();
    },
    async register(userName: string, password: string, existingOwnerId?: string | null) {
      const response = await post<AuthResponse>('/auth/register', { userName, password, existingOwnerId });
      this.applyAuthResponse(response);
    },
    /**
     * Password login. An account with two-factor on gets no session yet: the server answers with a challenge, returned
     * here for `loginTwoFactor`. `null` means the session is applied.
     */
    async login(userName: string, password: string): Promise<{ challenge: string } | null> {
      const response = await post<AuthResponse | TwoFactorRequiredResponse>(
        '/auth/login',
        { userName, password },
        { timeoutMs: LOGIN_TIMEOUT_MS },
      );
      if ('status' in response) return { challenge: response.challenge };
      this.applyAuthResponse(response);
      return null;
    },
    /** The second step of a password login: the challenge plus an authenticator code or a recovery code. */
    async loginTwoFactor(challenge: string, code: string) {
      const response = await post<AuthResponse>('/auth/login/2fa', { challenge, code }, { timeoutMs: LOGIN_TIMEOUT_MS });
      this.applyAuthResponse(response);
    },
    fetchTwoFactorStatus(): Promise<TwoFactorStatusResponse> {
      return api.getTwoFactorStatus();
    },
    setupTwoFactor(password?: string): Promise<TwoFactorSetupResponse> {
      return api.setupTwoFactor(password);
    },
    enableTwoFactor(code: string): Promise<TwoFactorRecoveryCodesResponse> {
      // Turning two-factor on ends the account's other sessions; this one stays.
      return api.enableTwoFactor(code, readStoredRefreshToken());
    },
    disableTwoFactor(code: string): Promise<void> {
      return api.disableTwoFactor(code);
    },
    regenerateRecoveryCodes(code: string): Promise<TwoFactorRecoveryCodesResponse> {
      return api.regenerateRecoveryCodes(code);
    },
    /** The configured external login providers; unconfigured ones are not listed. A failure just means none are offered. */
    async externalProviders(): Promise<ExternalProviderInfo[]> {
      try {
        return (await api.getExternalProviders()).providers;
      } catch {
        return [];
      }
    },
    /**
     * Asks the server for the provider's sign-in URL and leaves for it. `returnUrl` is where the player lands afterwards;
     * `existingOwnerId` (login only) is the guest id, so a settlement founded under it gets claimed like on register.
     */
    async startExternal(
      provider: string,
      intent: ExternalIntent,
      opts: { returnUrl?: string; existingOwnerId?: string | null; origin?: ExternalOrigin } = {},
    ): Promise<void> {
      const { origin, ...body } = opts;
      const { redirectUrl, browserNonce } = await api.startExternalLogin(provider, { intent, ...body });
      storeExternalNonce(browserNonce);
      if (origin) storeExternalOrigin(origin);
      window.location.assign(redirectUrl);
    },
    /** Trades the callback's one-time code for a session; `signedIn` is stored like a login. */
    async completeExternal(code: string, userName?: string): Promise<ExternalCompleteResponse> {
      let response: ExternalCompleteResponse;
      try {
        response = await api.completeExternalLogin({ code, browserNonce: readExternalNonce(), userName });
      } catch (err) {
        // The code stays usable after a rejected name and after a failure of the connection or the server (a retry
        // sends the same code and nonce); every other failure ends the flow.
        const problem = err instanceof ApiError ? err.problem?.error : undefined;
        if (problem !== 'userNameTaken' && problem !== 'invalidUserName' && !isTransientFailure(err)) clearExternalNonce();
        throw err;
      }
      if (response.status !== 'nameRequired') clearExternalNonce();
      if (response.status === 'signedIn') this.applyAuthResponse(response.auth);
      return response;
    },
    fetchExternalLinks(): Promise<ExternalLinksResponse> {
      return api.getExternalLinks();
    },
    unlinkExternal(provider: string): Promise<void> {
      return api.unlinkExternal(provider);
    },
    setPassword(newPassword: string, currentPassword?: string): Promise<void> {
      return api.setPassword({ newPassword, currentPassword });
    },
    /**
     * Revokes the session server-side and forgets the stored refresh token,
     * but keeps the in-memory user and access token: for a caller that
     * replaces the whole page next (`useLogout`'s full load). Until that load
     * lands, the page's polls still read the player's realm, and a claimed
     * realm only answers to this JWT — dropping it first turns each of them
     * into a 403. The access token itself goes with the page.
     */
    async revokeSession() {
      const refreshToken = readStoredRefreshToken();
      clearStoredRefreshToken();
      if (refreshToken) {
        // Best-effort: the stored session is gone client-side either way.
        await post('/auth/logout', { refreshToken }).catch(() => {});
      }
    },
    /** Logs out and stays on the page (an in-app navigation follows). */
    async logout() {
      await this.revokeSession();
      this.clearSession();
      this.accountLocked = false;
    },
    /**
     * Trades the stored refresh token for a fresh access token (and a new,
     * rotated refresh token). Used both at startup (`ensureInitialized`) and
     * by the API client's one-shot retry-after-401 (see `authHooks` below).
     *
     * Single-flight: the server revokes a refresh token the moment it is used,
     * so concurrent callers (every parallel request that hits the expired
     * access token) must share one `/auth/refresh` call. A second call with the
     * same token would be rejected and — worse — wipe the session the first one
     * just restored.
     *
     * Only a server verdict that the token is no good (401/403) ends the
     * session. A network error or 5xx leaves the stored token alone so the next
     * call can retry it. A rejection while another tab has meanwhile replaced
     * the stored token is retried once with that token (the single-flight
     * promise is per tab; the token in localStorage is shared across tabs, and
     * `withRefreshLock` serialises the tabs where the browser allows it).
     */
    tryRefresh(): Promise<boolean> {
      if (!refreshInFlight) {
        refreshInFlight = withRefreshLock(() => this.performRefresh()).finally(() => {
          refreshInFlight = null;
        });
      }
      return refreshInFlight;
    },
    async performRefresh(): Promise<boolean> {
      let refreshToken = readStoredRefreshToken();
      if (!refreshToken) {
        // Another tab logged out or had its refresh rejected, which removed the shared token: this tab's session is
        // over too. (On a reload no user is loaded yet, so a visitor without a token just stays anonymous.)
        if (this.user !== null) this.endRejectedSession();
        return false;
      }

      // At most one retry: see the comment on `tryRefresh` for why.
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await post<AuthResponse>('/auth/refresh', { refreshToken });
          this.applyAuthResponse(response);
          return true;
        } catch (err) {
          if (!(err instanceof ApiError) || (err.status !== 401 && err.status !== 403)) return false;

          // Another tab shares this localStorage token. If it rotated the token
          // while our call was in flight, ours was rejected only because it was
          // already spent — the stored one is the live one, so try that
          // instead of ending a session that is still good.
          const stored = readStoredRefreshToken();
          if (attempt === 0 && stored && stored !== refreshToken) {
            refreshToken = stored;
            continue;
          }
          this.endRejectedSession();
          return false;
        }
      }
    },
    /**
     * The server says the stored refresh token is no good (expired, revoked, or already used elsewhere). The page
     * cannot go on: the realm only answers to this account's JWT, so every call and poll would come back 403. Same
     * exit as logging out — forget the local identity and load the returning-player login for this account.
     */
    endRejectedSession() {
      const accountName = this.user?.userName ?? readStoredAccountName() ?? '';
      this.clearSession();
      this.sessionEnded = true;
      leaveToReturningLogin(accountName);
    },
    async fetchMe() {
      if (!this.accessToken) return;
      try {
        this.user = await getMe(this.accessToken);
        this.applyUserLocale(this.user);
      } catch {
        this.clearSession();
      }
    },
    /**
     * Runs once, awaited by the router guard before its first navigation
     * resolves — so a page reload restores a logged-in user from the stored
     * refresh token instead of bouncing them to /login.
     */
    async ensureInitialized() {
      if (this.initialized) return;
      this.initialized = true;
      if (await this.tryRefresh()) {
        await this.fetchMe();
      }
    },
  },
});

// Wired once, at module load: see the comment on `authHooks` in
// api/client.ts for why this is a hook object rather than a direct import.
authHooks.getAccessToken = () => useAuthStore().accessToken;
authHooks.refreshAccessToken = () => useAuthStore().tryRefresh();
authHooks.onAccountLocked = () => {
  useAuthStore().accountLocked = true;
};
