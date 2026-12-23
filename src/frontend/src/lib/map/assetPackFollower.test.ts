// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { assetPackPreference, setWorldAssetPack } from './assetPack';
import { followAssetPack, MAX_TIMER_MS } from './assetPackFollower';

const { switchAssetPack } = vi.hoisted(() => ({ switchAssetPack: vi.fn() }));
vi.mock('./assetPackSwitch', () => ({ switchAssetPack }));

const NOW = Date.parse('2026-11-30T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

let stop: (() => void) | undefined;

/** Runs the watcher and the lazy import behind a switch. */
async function settle() {
  await nextTick();
  await vi.dynamicImportSettled();
}

async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
}

const switches = () => switchAssetPack.mock.calls.map(([pack]) => pack);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  switchAssetPack.mockReset().mockResolvedValue(undefined);
  setWorldAssetPack(null);
  assetPackPreference.setting = 'world';
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
  localStorage.clear();
});

describe('followAssetPack', () => {
  it('switches when the schedule starts and again when it ends', async () => {
    setWorldAssetPack({ pack: 'snow', from: iso(NOW + DAY), until: iso(NOW + 3 * DAY) });
    stop = followAssetPack();
    await pass(DAY - 1);
    expect(switches()).toEqual([]);
    await pass(1);
    expect(switches()).toEqual(['snow']);
    await pass(2 * DAY);
    expect(switches()).toEqual(['snow', 'default']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('follows a new schedule and the player turning it off and on again', async () => {
    stop = followAssetPack();
    setWorldAssetPack({ pack: 'snow', from: null, until: null });
    await settle();
    assetPackPreference.setting = 'default';
    await settle();
    assetPackPreference.setting = 'world';
    await settle();
    expect(switches()).toEqual(['snow', 'default', 'snow']);
  });

  it('asks once for a schedule that is read again unchanged', async () => {
    stop = followAssetPack();
    setWorldAssetPack({ pack: 'snow', from: null, until: null });
    await settle();
    setWorldAssetPack({ pack: 'snow', from: null, until: null });
    await settle();
    expect(switches()).toEqual(['snow']);
  });

  it('waits for a start further away than the longest timer', async () => {
    const from = NOW + MAX_TIMER_MS + DAY;
    setWorldAssetPack({ pack: 'snow', from: iso(from), until: null });
    stop = followAssetPack();
    await pass(MAX_TIMER_MS);
    expect(switches()).toEqual([]);
    await pass(DAY);
    expect(switches()).toEqual(['snow']);
  });
});
