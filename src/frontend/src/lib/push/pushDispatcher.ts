import type { PushKind } from '../../api/eventStream';

/** Events of the same kind that arrive within this window run their refresh once. */
export const PUSH_COALESCE_MS = 250;

export type PushHandlers = Record<PushKind, () => void>;

export interface PushDispatcher {
  /** Takes one event off the stream. */
  push: (kind: PushKind) => void;
  /** Drops what is still waiting (the stream was closed). */
  dispose: () => void;
}

/**
 * Turns the stream's events into refreshes: the first event of a burst starts a short window, every kind that arrives in it
 * runs its handler once when the window ends. A `resync` in the window runs only its handler, which refreshes everything
 * the store shows, so the others would be repeats.
 */
export function createPushDispatcher(handlers: PushHandlers, windowMs = PUSH_COALESCE_MS): PushDispatcher {
  const pending = new Set<PushKind>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function flush() {
    timer = null;
    const kinds = pending.has('resync') ? (['resync'] as PushKind[]) : [...pending];
    pending.clear();
    for (const kind of kinds) handlers[kind]();
  }

  return {
    push(kind) {
      if (disposed) return;
      pending.add(kind);
      timer ??= setTimeout(flush, windowMs);
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}
