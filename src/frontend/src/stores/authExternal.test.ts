import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});
const session = new Map<string, string>();
vi.stubGlobal('sessionStorage', {
  getItem: (k: string) => session.get(k) ?? null,
  setItem: (k: string, v: string) => void session.set(k, v),
  removeItem: (k: string) => void session.delete(k),
});
const assign = vi.fn();
vi.stubGlobal('window', { location: { assign } });

vi.mock('../config', () => ({ API_BASE_URL: '/api/v1', DEMO_MODE: false }));
vi.mock('../i18n', () => ({ setLocale: () => {} }));

const user = { id: 'u1', userName: 'ragnar', role: 'player', preferredLocale: null };
const auth = { user, accessToken: 'access-1', refreshToken: 'refresh-1' };

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function loadStore() {
  vi.resetModules();
  const { useAuthStore } = await import('./auth');
  setActivePinia(createPinia());
  return useAuthStore();
}

function lastCall(fetchMock: ReturnType<typeof vi.fn>) {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined };
}

describe('auth store external login', () => {
  beforeEach(() => {
    storage.clear();
    session.clear();
    assign.mockReset();
  });

  it('posts the fragment token to the provider\'s token route and returns the code', async () => {
    const fetchMock = vi.fn(async () => json(200, { code: 'c-itch' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();
    session.set('bjarnoy.externalNonce', 'nonce-1');

    expect(await store.exchangeExternalToken('itch', 'tok-1', 'st-1')).toBe('c-itch');
    expect(lastCall(fetchMock)).toMatchObject({
      url: '/api/v1/auth/external/itch/token',
      method: 'POST',
      body: { accessToken: 'tok-1', state: 'st-1' },
    });
    // The nonce stays: /complete still needs it.
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
  });

  it('ends the flow (drops the nonce) when the token exchange fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: 'invalidState' })));
    const store = await loadStore();
    session.set('bjarnoy.externalNonce', 'nonce-1');

    await expect(store.exchangeExternalToken('itch', 'tok-1', 'st-1')).rejects.toThrow();
    expect(session.get('bjarnoy.externalNonce')).toBeUndefined();
  });

  it('sends the second factor with /complete and keeps the nonce after a wrong one', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(400, { error: 'invalidSecondFactor' }))
      .mockResolvedValueOnce(json(400, { error: 'invalidCode' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();
    session.set('bjarnoy.externalNonce', 'nonce-1');

    await expect(store.completeExternal('c-itch', undefined, { password: 'wrong' })).rejects.toThrow();
    expect(lastCall(fetchMock).body).toMatchObject({ code: 'c-itch', browserNonce: 'nonce-1', password: 'wrong' });
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');

    // A burned code ends the flow.
    await expect(store.completeExternal('c-itch', undefined, { totpCode: '000000' })).rejects.toThrow();
    expect(lastCall(fetchMock).body).toMatchObject({ totpCode: '000000' });
    expect(session.get('bjarnoy.externalNonce')).toBeUndefined();
  });

  it('lists only the providers the server reports', async () => {
    const fetchMock = vi.fn(async () => json(200, { providers: [{ id: 'discord', name: 'Discord' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    expect(await store.externalProviders()).toEqual([{ id: 'discord', name: 'Discord' }]);
    expect(lastCall(fetchMock).url).toBe('/api/v1/auth/external/providers');
  });

  it('offers no providers when the list cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500)));
    const store = await loadStore();

    expect(await store.externalProviders()).toEqual([]);
  });

  it('starts a login with the guest id and return route, then leaves for the provider', async () => {
    const fetchMock = vi.fn(async () => json(200, { redirectUrl: 'https://discord.example/authorize', browserNonce: 'nonce-1' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    await store.startExternal('discord', 'login', { returnUrl: '/register', existingOwnerId: 'player_1' });

    expect(lastCall(fetchMock)).toMatchObject({
      url: '/api/v1/auth/external/discord/start',
      method: 'POST',
      body: { intent: 'login', returnUrl: '/register', existingOwnerId: 'player_1' },
    });
    expect(assign).toHaveBeenCalledWith('https://discord.example/authorize');
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
  });

  it('keeps where the flow started next to the nonce, outside the request body, and drops both when the flow ends', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { redirectUrl: 'https://discord.example/authorize', browserNonce: 'nonce-1' }))
      .mockResolvedValueOnce(json(200, { status: 'signedIn', auth, returnUrl: '/' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    await store.startExternal('discord', 'login', { returnUrl: '/', origin: { gate: true, from: '/' } });
    expect(JSON.parse(session.get('bjarnoy.externalOrigin') ?? 'null')).toEqual({ gate: true, from: '/' });
    expect(lastCall(fetchMock).body).toEqual({ intent: 'login', returnUrl: '/' });

    await store.completeExternal('code-1');
    expect(session.has('bjarnoy.externalOrigin')).toBe(false);
  });

  it('sends the stored nonce on complete and clears it once the flow ends', async () => {
    session.set('bjarnoy.externalNonce', 'nonce-1');
    const fetchMock = vi.fn(async () => json(200, { status: 'signedIn', auth, returnUrl: '/' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    await store.completeExternal('code-1');

    expect(lastCall(fetchMock).body).toEqual({ code: 'code-1', browserNonce: 'nonce-1' });
    expect(session.has('bjarnoy.externalNonce')).toBe(false);
  });

  it('keeps the nonce while the name step is open or a name is rejected, and clears it on a terminal error', async () => {
    session.set('bjarnoy.externalNonce', 'nonce-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { status: 'nameRequired', provider: 'discord', suggestedUserName: 'ragnar' }))
      .mockResolvedValueOnce(json(409, { error: 'userNameTaken' }))
      .mockResolvedValueOnce(json(400, { error: 'invalidUserName' }))
      .mockResolvedValueOnce(json(400, { error: 'invalidCode' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    await store.completeExternal('code-1');
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
    await expect(store.completeExternal('code-1', 'taken')).rejects.toMatchObject({ status: 409 });
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
    await expect(store.completeExternal('code-1', 'x')).rejects.toMatchObject({ status: 400 });
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
    await expect(store.completeExternal('code-1', 'ok')).rejects.toMatchObject({ status: 400 });
    expect(session.has('bjarnoy.externalNonce')).toBe(false);
  });

  it('keeps the nonce after a connection or server failure, so a retry sends the same code and nonce', async () => {
    session.set('bjarnoy.externalNonce', 'nonce-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(503, {}))
      .mockResolvedValueOnce(json(200, { status: 'signedIn', auth, returnUrl: '/' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    await expect(store.completeExternal('code-1')).rejects.toMatchObject({ status: 503 });
    expect(session.get('bjarnoy.externalNonce')).toBe('nonce-1');
    await store.completeExternal('code-1');

    expect(lastCall(fetchMock).body).toEqual({ code: 'code-1', browserNonce: 'nonce-1' });
    expect(session.has('bjarnoy.externalNonce')).toBe(false);
  });

  it('sends the bearer on complete when logged in, so a link completion is accepted', async () => {
    const fetchMock = vi.fn(async () => json(200, { status: 'linked', provider: 'steam', returnUrl: '/settings' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();
    store.accessToken = 'access-1';

    await store.completeExternal('code-1');

    const [, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
  });

  it('stores the tokens of a signedIn completion like a password login', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { status: 'signedIn', auth, returnUrl: '/settlement' })));
    const store = await loadStore();

    const result = await store.completeExternal('code-1');

    expect(result.status).toBe('signedIn');
    expect(store.isAuthenticated).toBe(true);
    expect(store.accessToken).toBe('access-1');
    expect(storage.get('bjarnoy.refreshToken')).toBe('refresh-1');
  });

  it('keeps the player signed out while the name is still needed, and sends the name on the second call', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { status: 'nameRequired', provider: 'discord', suggestedUserName: 'ragnar' }))
      .mockResolvedValueOnce(json(200, { status: 'signedIn', auth, returnUrl: '/' }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    const first = await store.completeExternal('code-1');
    expect(first).toEqual({ status: 'nameRequired', provider: 'discord', suggestedUserName: 'ragnar' });
    expect(store.isAuthenticated).toBe(false);

    await store.completeExternal('code-1', 'Ragnar the Red');
    expect(lastCall(fetchMock).body).toEqual({ code: 'code-1', browserNonce: null, userName: 'Ragnar the Red' });
    expect(store.isAuthenticated).toBe(true);
  });

  it('does not sign in on a linked completion', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { status: 'linked', provider: 'steam', returnUrl: '/settings' })));
    const store = await loadStore();

    await store.completeExternal('code-1');

    expect(store.isAuthenticated).toBe(false);
  });

  it('surfaces the server error code of a rejected completion', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { error: 'userNameTaken' })));
    const store = await loadStore();

    await expect(store.completeExternal('code-1', 'taken')).rejects.toMatchObject({
      status: 409,
      problem: { error: 'userNameTaken' },
    });
  });

  it('sends the bearer on links, unlink and set-password calls', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return json(200, { hasPassword: false, links: [] });
      return json(204);
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();
    store.accessToken = 'access-1';

    expect(await store.fetchExternalLinks()).toEqual({ hasPassword: false, links: [] });
    await store.unlinkExternal('discord');
    expect(lastCall(fetchMock)).toMatchObject({ url: '/api/v1/auth/external/links/discord', method: 'DELETE' });
    await store.setPassword('hunter22!');
    expect(lastCall(fetchMock)).toMatchObject({
      url: '/api/v1/auth/password',
      method: 'POST',
      body: { newPassword: 'hunter22!' },
    });
    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
    }
  });
});

describe('auth store two-factor management', () => {
  beforeEach(() => {
    storage.clear();
    session.clear();
  });

  it('calls the management endpoints with the code or password', async () => {
    const fetchMock = vi.fn(async () => json(200, { enabled: true, recoveryCodesLeft: 10 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = await loadStore();

    expect(await store.fetchTwoFactorStatus()).toEqual({ enabled: true, recoveryCodesLeft: 10 });
    expect(lastCall(fetchMock)).toMatchObject({ url: '/api/v1/auth/2fa', method: 'GET' });

    await store.setupTwoFactor('pw');
    expect(lastCall(fetchMock)).toEqual({ url: '/api/v1/auth/2fa/setup', method: 'POST', body: { password: 'pw' } });

    storage.set('bjarnoy.refreshToken', 'rt-own');
    await store.enableTwoFactor('123456');
    expect(lastCall(fetchMock)).toEqual({
      url: '/api/v1/auth/2fa/enable',
      method: 'POST',
      body: { code: '123456', refreshToken: 'rt-own' },
    });

    await store.regenerateRecoveryCodes('654321');
    expect(lastCall(fetchMock)).toEqual({ url: '/api/v1/auth/2fa/recovery-codes', method: 'POST', body: { code: '654321' } });

    await store.disableTwoFactor('ABCDE-FGHIJ');
    expect(lastCall(fetchMock)).toEqual({ url: '/api/v1/auth/2fa/disable', method: 'POST', body: { code: 'ABCDE-FGHIJ' } });
  });
});
