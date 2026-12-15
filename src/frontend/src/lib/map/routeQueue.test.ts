import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRouteCache, MAX_SLICE_MS, QUICK_MS, routeCacheVersion, routeKey, routeOrQueue, SLICE_MS, type RouteJob } from './routeQueue';

const RESULT = { path: [{ q: 0, r: 0 }, { q: 1, r: 0 }], cost: 1 };

/** A job that needs `slices` resumes before it finishes. */
function job(slices: number, result: typeof RESULT | null, started?: () => void): () => RouteJob {
  return function* () {
    started?.();
    for (let i = 0; i < slices; i++) yield;
    return result;
  };
}

describe('routeQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearRouteCache();
  });
  afterEach(() => {
    clearRouteCache();
    vi.useRealTimers();
  });

  it('is pending first, then answers from the cache once the runner has worked, and bumps the version', async () => {
    const before = routeCacheVersion.value;
    expect(routeOrQueue('a', job(3, RESULT))).toBeUndefined();
    expect(routeCacheVersion.value).toBe(before);
    await vi.runAllTimersAsync();
    expect(routeOrQueue('a', job(0, null))).toEqual(RESULT);
    expect(routeCacheVersion.value).toBe(before + 1);
  });

  it('caches "no route" as null, distinct from pending', async () => {
    routeOrQueue('none', job(1, null));
    await vi.runAllTimersAsync();
    expect(routeOrQueue('none', job(0, RESULT))).toBeNull();
  });

  it('starts a job once per key however often it is asked', async () => {
    const started = vi.fn();
    for (let i = 0; i < 5; i++) routeOrQueue('dup', job(2, RESULT, started));
    await vi.runAllTimersAsync();
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('gives every search its first step before a started one goes on, then works through the long ones first in, first out', async () => {
    const order: string[] = [];
    const tagged = (name: string, slices: number): (() => RouteJob) =>
      function* () {
        for (let i = 0; i < slices; i++) yield;
        order.push(name);
        return RESULT;
      };
    routeOrQueue('first', tagged('first', 2));
    routeOrQueue('second', tagged('second', 3));
    routeOrQueue('short', tagged('short', 0));
    // The fake clock never advances inside a slice, so a slice only ends when the queue is empty: advance it per step instead.
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
    await vi.runAllTimersAsync();
    expect(order).toEqual(['short', 'first', 'second']);
    expect(routeOrQueue('second', job(0, null))).toEqual(RESULT);
  });

  // The send picker asks for a fleet's way home only once its outbound leg is known. Queued behind the other fleets' long searches, that
  // one-step search held back every row's travel time until the last search had ended.
  it('answers a short search queued while long ones run before the long ones end', async () => {
    const order: string[] = [];
    const tagged = (name: string, slices: number, then?: () => void): (() => RouteJob) =>
      function* () {
        for (let i = 0; i < slices; i++) yield;
        order.push(name);
        then?.();
        return RESULT;
      };
    routeOrQueue('out-0', tagged('out-0', 2, () => routeOrQueue('home', tagged('home', 0))));
    for (let i = 1; i < 4; i++) routeOrQueue(`out-${i}`, tagged(`out-${i}`, 20));
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
    await vi.runAllTimersAsync();
    expect(order).toEqual(['out-0', 'home', 'out-1', 'out-2', 'out-3']);
  });

  it('lets a search that has worked less than QUICK_MS go before one that has worked more, even if it needs several steps', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const order: string[] = [];
    // Every step of a job costs `stepMs` on the mocked clock.
    const timed = (name: string, steps: number, stepMs: number): (() => RouteJob) =>
      function* () {
        for (let i = 0; i < steps; i++) {
          now += stepMs;
          yield;
        }
        order.push(name);
        return RESULT;
      };
    routeOrQueue('long', timed('long', 40, QUICK_MS / 4));
    routeOrQueue('short', timed('short', 6, QUICK_MS / 20));
    await vi.runAllTimersAsync();
    expect(order).toEqual(['short', 'long']);
  });

  it('works as long as the page was away since the previous slice, at least SLICE_MS and at most MAX_SLICE_MS', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    // One step costs 1 ms; the job never ends on its own here.
    const steps: number[] = [];
    routeOrQueue('long', function* () {
      for (;;) {
        steps.push(now);
        now += 1;
        yield;
      }
    });
    const sliceAfter = async (awayMs: number) => {
      now += awayMs;
      const before = steps.length;
      await vi.advanceTimersToNextTimerAsync();
      return steps.length - before;
    };
    expect(await sliceAfter(0)).toBe(SLICE_MS); // the first slice: nothing to measure yet
    expect(await sliceAfter(2)).toBe(SLICE_MS); // a page that is back at once
    expect(await sliceAfter(30)).toBe(30); // a slow frame in between
    expect(await sliceAfter(500)).toBe(MAX_SLICE_MS); // a long task in between
    clearRouteCache();
  });

  it('does not work the whole queue in one timer callback', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
    for (let i = 0; i < 10; i++) routeOrQueue(`k${i}`, job(0, RESULT));
    await vi.advanceTimersByTimeAsync(0);
    const doneAfterFirstSlice = [...Array(10).keys()].filter((i) => routeOrQueue(`k${i}`, job(0, RESULT)) !== undefined).length;
    expect(doneAfterFirstSlice).toBeGreaterThan(0);
    expect(doneAfterFirstSlice).toBeLessThan(10);
    await vi.runAllTimersAsync();
    expect(routeOrQueue('k9', job(0, null))).toEqual(RESULT);
  });

  it('clearRouteCache forgets results and abandons queued and running searches', async () => {
    const started = vi.fn();
    routeOrQueue('done', job(0, RESULT));
    await vi.runAllTimersAsync();
    routeOrQueue('queued', job(3, RESULT, started));
    clearRouteCache();
    await vi.runAllTimersAsync();
    expect(started).not.toHaveBeenCalled();
    expect(routeOrQueue('done', job(0, null))).toBeUndefined();
    expect(routeOrQueue('queued', job(0, null))).toBeUndefined();
  });

  it('drops a search that throws, answers null for it and carries on with the rest of the queue', async () => {
    const before = routeCacheVersion.value;
    const boom = function* (): RouteJob {
      yield;
      throw new Error('boom');
    };
    routeOrQueue('boom', boom);
    routeOrQueue('after', job(1, RESULT));
    await vi.runAllTimersAsync();
    expect(routeOrQueue('boom', job(0, RESULT))).toBeNull();
    expect(routeOrQueue('after', job(0, null))).toEqual(RESULT);
    expect(routeCacheVersion.value).toBe(before + 2);
  });

  it('keys a route by both ends and the fleet flag', () => {
    const a = { q: 1, r: 2 };
    const b = { q: 3, r: 4 };
    expect(new Set([routeKey(a, b, false), routeKey(a, b, true), routeKey(b, a, false)]).size).toBe(3);
  });
});
