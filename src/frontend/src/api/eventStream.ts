import { noteServerTime, resetServerClock } from '../lib/time/serverClock';
import { withIslands } from '../lib/islandsQuery';
import { ApiError, openStream } from './client';

/** What a push event says changed; mirrors `PushKind` in the backend (`PushKindNames`). */
export type PushKind =
  | 'settlement'
  | 'armies'
  | 'foreignArmies'
  | 'reports'
  | 'renown'
  | 'trade'
  | 'worldSettlements'
  | 'claims'
  | 'camps'
  | 'fog'
  | 'world'
  | 'resync';

const PUSH_KINDS: ReadonlySet<string> = new Set<PushKind>([
  'settlement',
  'armies',
  'foreignArmies',
  'reports',
  'renown',
  'trade',
  'worldSettlements',
  'claims',
  'camps',
  'fog',
  'world',
  'resync',
]);

export function isPushKind(name: string): name is PushKind {
  return PUSH_KINDS.has(name);
}

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;
/** A stream that stayed up this long counts as healthy: the next drop starts the backoff over. */
export const STABLE_AFTER_MS = 60_000;
/** The server pings every 25 s; this long without a byte means the connection is dead. */
export const IDLE_TIMEOUT_MS = 45_000;

export interface SseMessage {
  event: string;
  data: string;
}

/**
 * Incremental parser of a `text/event-stream` body. Feed it decoded text in whatever chunks arrive; it returns the
 * messages completed by that chunk. Handles `event:`/`data:` fields, comment lines, CR, LF and CRLF line ends and a
 * chunk that ends mid-line (or between the CR and LF of one line end).
 */
export class SseParser {
  private buffer = '';
  private event = '';
  private data: string[] = [];
  private hasField = false;

  feed(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const messages: SseMessage[] = [];
    let start = 0;
    for (;;) {
      const lineEnd = this.findLineEnd(start);
      if (lineEnd === null) break;
      const message = this.line(this.buffer.slice(start, lineEnd.index));
      if (message) messages.push(message);
      start = lineEnd.next;
    }
    this.buffer = this.buffer.slice(start);
    return messages;
  }

  /** The end of the line starting at `from`, or null when it is not complete yet. */
  private findLineEnd(from: number): { index: number; next: number } | null {
    for (let i = from; i < this.buffer.length; i++) {
      const ch = this.buffer[i];
      if (ch === '\n') return { index: i, next: i + 1 };
      if (ch === '\r') {
        // A CR at the very end may be the first half of CRLF: wait for the next chunk to know.
        if (i + 1 >= this.buffer.length) return null;
        return { index: i, next: this.buffer[i + 1] === '\n' ? i + 2 : i + 1 };
      }
    }
    return null;
  }

  private line(line: string): SseMessage | null {
    if (line === '') {
      const message = this.hasField ? { event: this.event || 'message', data: this.data.join('\n') } : null;
      this.event = '';
      this.data = [];
      this.hasField = false;
      return message;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      this.event = value;
      this.hasField = true;
    } else if (field === 'data') {
      this.data.push(value);
      this.hasField = true;
    }
    return null;
  }
}

export interface EventStreamOptions {
  worldId: string;
  /** The client-local owner id (`X-Owner-Id`); the server prefers the account's own realm when signed in. */
  ownerId?: string;
  /** The islands to subscribe to (`islands` query); fixed for the life of the stream, so a changed set means a new stream. */
  islands?: readonly string[];
  /** One push event (not `ping`). */
  onEvent: (kind: PushKind) => void;
  /** The stream is up (headers arrived). */
  onConnected: () => void;
  /**
   * A (re)connect attempt failed: network error, an error status, or a stream that went silent. It is retried unless closed.
   * Not called when the server ends a stream cleanly; that just reconnects.
   */
  onConnectFailed: (error: unknown) => void;
}

export interface EventStream {
  close: () => void;
}

/**
 * Opens `GET /worlds/{id}/events` and keeps it open: reconnects with jittered exponential backoff (1 s up to 30 s, started
 * over after a stream held for a minute), treats 45 s without a byte as dead, reconnects at once when the page becomes
 * visible again, and never retries a 400/403/404/429 faster than the cap. The server starts every stream with `resync`, so a
 * reconnect needs no further catch-up.
 */
export function openEventStream(options: EventStreamOptions): EventStream {
  const path = withIslands(`/worlds/${encodeURIComponent(options.worldId)}/events`, options.islands);
  let closed = false;
  let connected = false;
  let attempt = 0;
  let controller: AbortController | null = null;
  let wake: (() => void) | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  function backoff(refused: boolean): number {
    if (refused) return RECONNECT_MAX_MS;
    const base = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
    return base * (0.5 + Math.random() * 0.5);
  }

  async function readStream(res: Response, signal: AbortSignal, touch: () => void) {
    if (!res.body) throw new Error('The event stream has no body.');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const onAbort = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', onAbort);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        touch();
        const receivedAt = Date.now();
        for (const message of parser.feed(decoder.decode(value, { stream: true }))) {
          // `resync` and `ping` carry the server's clock (unix ms); read it before pings are dropped.
          if ((message.event === 'resync' || message.event === 'ping') && message.data !== '') {
            const serverMs = Number(message.data);
            if (Number.isFinite(serverMs)) noteServerTime(serverMs, receivedAt);
          }
          if (isPushKind(message.event)) options.onEvent(message.event);
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async function run() {
    while (!closed) {
      const ctl = new AbortController();
      controller = ctl;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const touch = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => ctl.abort(), IDLE_TIMEOUT_MS);
      };
      let refused = false;
      let upSince: number | null = null;
      // Null: the server closed the stream cleanly (it does so when the token or API key runs out); not a failure.
      let failure: unknown = null;
      try {
        touch();
        const res = await openStream(path, options.ownerId, ctl.signal);
        upSince = Date.now();
        resetServerClock();
        connected = true;
        options.onConnected();
        await readStream(res, ctl.signal, touch);
        // The idle watchdog cancels the reader, which ends the read normally.
        if (ctl.signal.aborted && !closed) failure = new Error('The event stream went silent.');
      } catch (err) {
        if (ctl.signal.aborted && !closed) failure = new Error('The event stream went silent.');
        else failure = err;
        refused = err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 429);
      } finally {
        clearTimeout(idleTimer);
        connected = false;
      }
      if (closed) return;
      if (upSince !== null && Date.now() - upSince >= STABLE_AFTER_MS) attempt = 0;
      if (failure !== null) options.onConnectFailed(failure);
      await sleep(backoff(refused));
      attempt += 1;
    }
  }

  function onVisibility() {
    if (document.visibilityState === 'visible' && !connected && wake) wake();
  }
  document.addEventListener('visibilitychange', onVisibility);
  void run();

  return {
    close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      controller?.abort();
      wake?.();
    },
  };
}
