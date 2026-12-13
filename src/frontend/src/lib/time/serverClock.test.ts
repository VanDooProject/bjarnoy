import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerClock, SERVER_CLOCK_SAMPLES, serverClockOffsetMs, serverNow } from './serverClock';

describe('serverClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    resetServerClock();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetServerClock();
  });

  it('is the client clock without a sample', () => {
    expect(serverClockOffsetMs()).toBe(0);
    expect(serverNow()).toBe(1_000_000);
  });

  it('shifts the client clock by server time minus arrival time', () => {
    noteServerTime(1_000_000 - 30_000, 1_000_000);
    expect(serverClockOffsetMs()).toBe(-30_000);
    expect(serverNow()).toBe(970_000);
    vi.setSystemTime(1_005_000);
    expect(serverNow()).toBe(975_000);
  });

  it('keeps the sample with the least latency (the largest offset) of the latest few', () => {
    noteServerTime(5_000, 1_000); // 4000 (slow)
    noteServerTime(5_000, 1_300); // 3700
    noteServerTime(5_000, 1_050); // 3950
    expect(serverClockOffsetMs()).toBe(4_000);
  });

  it('forgets samples older than the window', () => {
    noteServerTime(9_000, 1_000); // 8000, the best, but old
    for (let i = 0; i < SERVER_CLOCK_SAMPLES; i++) noteServerTime(5_000 + i, 1_000);
    expect(serverClockOffsetMs()).toBe(4_000 + SERVER_CLOCK_SAMPLES - 1);
  });

  it('ignores non-finite readings and starts over on reset', () => {
    noteServerTime(Number.NaN, 1);
    expect(serverClockOffsetMs()).toBe(0);
    noteServerTime(2_000, 1_000);
    expect(serverClockOffsetMs()).toBe(1_000);
    resetServerClock();
    expect(serverClockOffsetMs()).toBe(0);
  });
});
