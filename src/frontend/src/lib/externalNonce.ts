/**
 * Binds an external login's callback to the browser that started it (the server checks it on `/complete`): `start` hands
 * out a nonce, it waits in sessionStorage across the provider's redirect, and the flow's end clears it. One slot: a new
 * start replaces an unfinished one.
 */
const KEY = 'bjarnoy.externalNonce';

export function storeExternalNonce(nonce: string): void {
  try {
    sessionStorage.setItem(KEY, nonce);
  } catch {
    // Storage blocked: /complete then answers invalidCode and the player starts over.
  }
}

export function readExternalNonce(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearExternalNonce(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing stored that could be cleared.
  }
}
