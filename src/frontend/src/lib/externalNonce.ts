/**
 * Binds an external login's callback to the browser that started it (the server checks it on `/complete`): `start` hands
 * out a nonce, it waits in sessionStorage across the provider's redirect, and the flow's end clears it. One slot: a new
 * start replaces an unfinished one.
 */
const KEY = 'bjarnoy.externalNonce';
const ORIGIN_KEY = 'bjarnoy.externalOrigin';

export interface ExternalOrigin {
  /** Started on the landing page's returning-login panel (which already sits on '/'). */
  gate: boolean;
  /** The route the flow started from (`fullPath`): where cancelling the name step goes back to. */
  from: string;
}

export function storeExternalOrigin(origin: ExternalOrigin): void {
  try {
    sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
  } catch {
    // Storage blocked: the flow ends like one started from a page.
  }
}

export function readExternalOrigin(): ExternalOrigin | null {
  try {
    const raw = sessionStorage.getItem(ORIGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ExternalOrigin>;
    return typeof parsed.gate === 'boolean' && typeof parsed.from === 'string' ? { gate: parsed.gate, from: parsed.from } : null;
  } catch {
    return null;
  }
}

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
    sessionStorage.removeItem(ORIGIN_KEY);
  } catch {
    // Nothing stored that could be cleared.
  }
}
