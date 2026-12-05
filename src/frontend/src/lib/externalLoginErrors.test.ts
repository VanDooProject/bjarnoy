import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { AuthNetworkError } from '../stores/auth';
import { externalErrorKey } from './externalLoginErrors';
import en from '../i18n/locales/en/externalLogin.json';
import de from '../i18n/locales/de/externalLogin.json';

// The auth store (home of AuthNetworkError) pulls in the player store, which reads localStorage on load.
// (hoisted: static imports run before module-level statements)
vi.hoisted(() => {
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
});
vi.mock('../config', () => ({ API_BASE_URL: '/api/v1', DEMO_MODE: false }));
vi.mock('../i18n', () => ({ setLocale: () => {} }));

describe('externalErrorKey', () => {
  it('maps every callback error code to its own message', () => {
    for (const code of ['cancelled', 'invalidState', 'providerError']) {
      expect(externalErrorKey(code)).toBe(`externalLogin.errors.${code}`);
    }
  });

  it('maps every API error code to its own message', () => {
    for (const code of ['invalidCode', 'userNameTaken', 'identityLinkedElsewhere', 'providerAlreadyLinked', 'accountDisabled', 'lastLoginMethod', 'invalidPassword', 'invalidUserName', 'invalidIntent', 'forbidden', 'invalidSecondFactor', 'secondFactorMissing', 'tooManyAttempts']) {
      expect(externalErrorKey(new ApiError(code === 'invalidCode' ? 400 : 409, { error: code }))).toBe(`externalLogin.errors.${code}`);
    }
  });

  it('falls back to generic for unknown codes and network for unreachable servers', () => {
    expect(externalErrorKey('something')).toBe('externalLogin.errors.generic');
    expect(externalErrorKey(new ApiError(500, undefined))).toBe('externalLogin.errors.generic');
    expect(externalErrorKey(new AuthNetworkError(new TypeError('x')))).toBe('externalLogin.errors.network');
  });

  it('maps a missing bearer on link start to its own message', () => {
    expect(externalErrorKey(new ApiError(401, { error: 'authentication_required' }))).toBe('externalLogin.errors.authenticationRequired');
  });

  it('has a message in both locales for every key it can return', () => {
    const keys = Object.keys(en.errors);
    expect(Object.keys(de.errors).sort()).toEqual(keys.sort());
    for (const code of ['cancelled', 'invalidState', 'providerError', 'invalidCode', 'userNameTaken', 'identityLinkedElsewhere', 'providerAlreadyLinked', 'accountDisabled', 'lastLoginMethod', 'invalidPassword', 'invalidUserName', 'invalidIntent', 'forbidden', 'invalidSecondFactor', 'secondFactorMissing', 'tooManyAttempts', 'authenticationRequired', 'network', 'generic']) {
      expect(keys).toContain(code);
    }
  });
});
