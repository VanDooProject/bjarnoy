// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServerClock, serverClockOffsetMs } from '../lib/time/serverClock';
import { ApiError } from './client';
import {
  IDLE_TIMEOUT_MS,
  isPushKind,
  openEventStream,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  SseParser,
  type PushKind,
} from './eventStream';

const openStream = vi.hoisted(() => vi.fn());
vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>();
  return { ...actual, openStream };
});

describe('SseParser', () => {
  it('parses an event with data', () => {
    expect(new SseParser().feed('event: trade\ndata: \n\n')).toEqual([{ event: 'trade', data: '' }]);
  });

  it('keeps a message across chunk boundaries, mid-line included', () => {
    const p = new SseParser();
    expect(p.feed('eve')).toEqual([]);
    expect(p.feed('nt: camps\nda')).toEqual([]);
    expect(p.feed('ta: x\n')).toEqual([]);
    expect(p.feed('\n')).toEqual([{ event: 'camps', data: 'x' }]);
  });

  it('joins multi-line data with newlines', () => {
    expect(new SseParser().feed('data: a\ndata: b\n\n')).toEqual([{ event: 'message', data: 'a\nb' }]);
  });

  it('ignores comment lines and unknown fields', () => {
    expect(new SseParser().feed(': keepalive\n\nid: 7\nretry: 5\n\n')).toEqual([]);
  });

  it('handles CRLF and lone CR line ends, including CRLF split between chunks', () => {
    const p = new SseParser();
    expect(p.feed('event: a\r\ndata: 1\r\n\r\n')).toEqual([{ event: 'a', data: '1' }]);
    expect(p.feed('event: b\r')).toEqual([]);
    expect(p.feed('\ndata: 2\r\rx')).toEqual([{ event: 'b', data: '2' }]);
  });

  it('returns several messages from one chunk', () => {
    expect(new SseParser().feed('event: a\ndata:\n\nevent: b\ndata:\n\n').map((m) => m.event)).toEqual(['a', 'b']);
  });
});

describe('isPushKind', () => {
  it('knows the wire names and rejects others, ping included', () => {
    expect(isPushKind('worldSettlements')).toBe(true);
    expect(isPushKind('claims')).toBe(true);
    expect(isPushKind('resync')).toBe(true);
    expect(isPushKind('ping')).toBe(false);
  });
});

/** A response whose body the test feeds by hand. */
function fakeBody() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: { body } as unknown as Response,
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

describe('openEventStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    openStream.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function open() {
    const events: PushKind[] = [];
    const onConnected = vi.fn();
    const onConnectFailed = vi.fn();
    const stream = openEventStream({
      worldId: 'w 1',
      ownerId: 'o1',
      onEvent: (k) => events.push(k),
      onConnected,
      onConnectFailed,
    });
    return { stream, events, onConnected, onConnectFailed };
  }

  it('subscribes to the islands it is given through the islands query', async () => {
    openStream.mockResolvedValueOnce(fakeBody().response);
    openEventStream({
      worldId: 'w1',
      islands: ['a', 'b'],
      onEvent: () => {},
      onConnected: () => {},
      onConnectFailed: () => {},
    }).close();
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream.mock.calls[0][0]).toBe('/worlds/w1/events?islands=a,b');
  });

  it('connects to the world path with the owner and delivers events, ignoring pings', async () => {
    const body = fakeBody();
    openStream.mockResolvedValueOnce(body.response);
    const { stream, events, onConnected } = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream.mock.calls[0][0]).toBe('/worlds/w%201/events');
    expect(openStream.mock.calls[0][1]).toBe('o1');
    expect(onConnected).toHaveBeenCalledTimes(1);

    body.send('event: resync\ndata: \n\nevent: ping\ndata: \n\nevent: trade\ndata: \n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['resync', 'trade']);
    stream.close();
  });

  it('feeds the server time of resync and ping into the server clock, and starts over on a reconnect', async () => {
    resetServerClock();
    vi.setSystemTime(10_000);
    const first = fakeBody();
    const second = fakeBody();
    openStream.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    const { stream, events } = open();
    await vi.advanceTimersByTimeAsync(0);

    first.send('event: resync\ndata: 25000\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(serverClockOffsetMs()).toBe(15_000);
    // A ping with less latency wins; a trade event without data changes nothing.
    first.send('event: ping\ndata: 25000\n\nevent: trade\ndata: \n\n');
    await vi.advanceTimersByTimeAsync(2_000);
    first.send('event: ping\ndata: 40000\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(serverClockOffsetMs()).toBe(Math.max(15_000, 40_000 - 12_000));
    expect(events).toEqual(['resync', 'trade']);

    first.end();
    await vi.advanceTimersByTimeAsync(RECONNECT_MAX_MS);
    expect(serverClockOffsetMs()).toBe(0);
    stream.close();
    resetServerClock();
  });

  it('a stream the server ends cleanly is reconnected without reporting a failure', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(1);
    const first = fakeBody();
    const second = fakeBody();
    openStream.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    const { stream, onConnected, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    first.end();
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS);
    expect(openStream).toHaveBeenCalledTimes(2);
    expect(onConnected).toHaveBeenCalledTimes(2);
    expect(onConnectFailed).not.toHaveBeenCalled();
    stream.close();
    random.mockRestore();
  });

  it('reconnects with a growing, jittered backoff after a failed connect', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(1);
    openStream.mockRejectedValue(new Error('offline'));
    const { stream, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(onConnectFailed).toHaveBeenCalledTimes(1);
    expect(openStream).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(2);

    // The second failure waits twice as long.
    await vi.advanceTimersByTimeAsync(1999);
    expect(openStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(3);
    stream.close();
    random.mockRestore();
  });

  it('never waits longer than the cap, and jitter keeps the wait within half to full', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    openStream.mockRejectedValue(new Error('offline'));
    const { stream } = open();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(499);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(RECONNECT_MAX_MS);
    const calls = openStream.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RECONNECT_MAX_MS);
    expect(openStream.mock.calls.length).toBeLessThanOrEqual(calls + 2);
    stream.close();
    random.mockRestore();
  });

  it.each([403, 429])('does not retry a %i faster than the cap', async (status) => {
    openStream.mockRejectedValue(new ApiError(status, undefined));
    const { stream, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream).toHaveBeenCalledTimes(1);
    expect(onConnectFailed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RECONNECT_MAX_MS - 1);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(2);
    stream.close();
  });

  it('treats a stream without bytes for 45 s as dead and reconnects', async () => {
    const body = fakeBody();
    openStream.mockImplementationOnce(async (_p: string, _o: string, signal: AbortSignal) => {
      signal.addEventListener('abort', () => body.end());
      return body.response;
    });
    openStream.mockRejectedValue(new Error('offline'));
    const { stream, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1);
    expect(onConnectFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onConnectFailed).toHaveBeenCalledTimes(1);
    expect(String(onConnectFailed.mock.calls[0][0])).toMatch(/silent/);
    await vi.advanceTimersByTimeAsync(1000);
    expect(openStream.mock.calls.length).toBeGreaterThan(1);
    stream.close();
  });

  it('a ping keeps the stream alive past the idle timeout', async () => {
    const body = fakeBody();
    openStream.mockResolvedValueOnce(body.response);
    const { stream, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    body.send('event: ping\ndata: \n\n');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onConnectFailed).not.toHaveBeenCalled();
    stream.close();
  });

  it('reconnects at once when the page becomes visible while waiting', async () => {
    openStream.mockRejectedValue(new Error('offline'));
    const { stream } = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(openStream).toHaveBeenCalledTimes(2);
    stream.close();
  });

  it('close stops reconnecting and ends the open stream', async () => {
    const body = fakeBody();
    openStream.mockResolvedValueOnce(body.response);
    const { stream, onConnectFailed } = open();
    await vi.advanceTimersByTimeAsync(0);
    stream.close();
    await vi.advanceTimersByTimeAsync(RECONNECT_MAX_MS * 2);
    expect(openStream).toHaveBeenCalledTimes(1);
    expect(onConnectFailed).not.toHaveBeenCalled();
  });
});
