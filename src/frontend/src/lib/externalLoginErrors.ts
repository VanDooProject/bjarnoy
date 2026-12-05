import { ApiError } from '../api/client';
import { AuthNetworkError } from '../stores/auth';

/** The codes the external-login flow can fail with: callback `error` query values and API error codes. */
const KNOWN_CODES = [
  'cancelled',
  'invalidState',
  'providerError',
  'invalidCode',
  'userNameTaken',
  'identityLinkedElsewhere',
  'providerAlreadyLinked',
  'accountDisabled',
  'lastLoginMethod',
  'invalidPassword',
  'invalidUserName',
  'invalidIntent',
  'forbidden',
] as const;
export type ExternalErrorCode = (typeof KNOWN_CODES)[number];

export function isExternalErrorCode(code: unknown): code is ExternalErrorCode {
  return typeof code === 'string' && (KNOWN_CODES as readonly string[]).includes(code);
}

/** After these the code is spent: the player starts over from settings instead of retrying the name step. */
export function isLinkFailure(source: unknown): boolean {
  const code = source instanceof ApiError ? source.problem?.error : source;
  return code === 'identityLinkedElsewhere' || code === 'providerAlreadyLinked';
}

/**
 * The `externalLogin.errors.*` key for a failure: the error code in a callback query (a string), or whatever an API call
 * threw. The server sends the code as `problem.error`; a 400 on a password call without a code is still `invalidPassword`.
 */
export function externalErrorKey(source: unknown): `externalLogin.errors.${ExternalErrorCode | 'authenticationRequired' | 'network' | 'generic'}` {
  if (typeof source === 'string') {
    return `externalLogin.errors.${isExternalErrorCode(source) ? source : 'generic'}`;
  }
  if (source instanceof AuthNetworkError || (source instanceof ApiError && source.status === 0)) {
    return 'externalLogin.errors.network';
  }
  if (source instanceof ApiError) {
    const code = source.problem?.error;
    if (isExternalErrorCode(code)) return `externalLogin.errors.${code}`;
    if (code === 'authentication_required') return 'externalLogin.errors.authenticationRequired';
    if (source.status === 403) return 'externalLogin.errors.accountDisabled';
  }
  return 'externalLogin.errors.generic';
}
