import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PushKind } from '../../api/eventStream';
import { createPushDispatcher, PUSH_COALESCE_MS, type PushHandlers } from './pushDispatcher';

function handlers() {
  const calls = {} as Record<PushKind, ReturnType<typeof vi.fn>>;
  const kinds: PushKind[] = ['settlement', 'armies', 'foreignArmies', 'reports', 'renown', 'trade', 'worldSettlements', 'claims', 'camps', 'world', 'resync'];
  for (const k of kinds) calls[k] = vi.fn();
  return { calls, handlers: calls as unknown as PushHandlers };
}

describe('createPushDispatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs nothing before the window ends, then each kind once', () => {
    const { calls, handlers: h } = handlers();
    const d = createPushDispatcher(h);
    d.push('trade');
    d.push('trade');
    d.push('reports');
    vi.advanceTimersByTime(PUSH_COALESCE_MS - 1);
    expect(calls.trade).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(calls.trade).toHaveBeenCalledTimes(1);
    expect(calls.reports).toHaveBeenCalledTimes(1);
    expect(calls.camps).not.toHaveBeenCalled();
  });

  it('starts a new window for an event after the previous one ran', () => {
    const { calls, handlers: h } = handlers();
    const d = createPushDispatcher(h);
    d.push('trade');
    vi.advanceTimersByTime(PUSH_COALESCE_MS);
    d.push('trade');
    vi.advanceTimersByTime(PUSH_COALESCE_MS);
    expect(calls.trade).toHaveBeenCalledTimes(2);
  });

  it('a resync in the window runs only the resync handler', () => {
    const { calls, handlers: h } = handlers();
    const d = createPushDispatcher(h);
    d.push('trade');
    d.push('resync');
    d.push('camps');
    vi.advanceTimersByTime(PUSH_COALESCE_MS);
    expect(calls.resync).toHaveBeenCalledTimes(1);
    expect(calls.trade).not.toHaveBeenCalled();
    expect(calls.camps).not.toHaveBeenCalled();
  });

  it('dispose drops waiting events and ignores later ones', () => {
    const { calls, handlers: h } = handlers();
    const d = createPushDispatcher(h);
    d.push('trade');
    d.dispose();
    d.push('camps');
    vi.advanceTimersByTime(PUSH_COALESCE_MS * 2);
    expect(calls.trade).not.toHaveBeenCalled();
    expect(calls.camps).not.toHaveBeenCalled();
  });
});
