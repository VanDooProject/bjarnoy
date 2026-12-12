// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { motionPreferences } from '../lib/perf/motionPreferences';
import { useSceneLoop } from './useSceneLoop';

const STEPS = [{ ms: 100 }, { ms: 200 }, { ms: 300 }];

function mountLoop(still: number) {
  let loop!: ReturnType<typeof useSceneLoop<{ ms: number }>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        loop = useSceneLoop(STEPS, still);
        return () => null;
      },
    }),
  );
  return { wrapper, loop };
}

describe('useSceneLoop', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    motionPreferences.hud = 'auto';
  });

  it('plays each step for its own time and starts over after the last', () => {
    motionPreferences.hud = 'on';
    const { wrapper, loop } = mountLoop(2);
    expect(loop.index.value).toBe(0);
    vi.advanceTimersByTime(100);
    expect(loop.index.value).toBe(1);
    vi.advanceTimersByTime(199);
    expect(loop.index.value).toBe(1);
    vi.advanceTimersByTime(1);
    expect(loop.index.value).toBe(2);
    vi.advanceTimersByTime(300);
    expect(loop.index.value).toBe(0);
    wrapper.unmount();
  });

  it('stands on the still step while HUD motion is off, and follows the setting when it changes', async () => {
    motionPreferences.hud = 'off';
    const { wrapper, loop } = mountLoop(2);
    expect(loop.playing.value).toBe(false);
    expect(loop.step.value).toBe(STEPS[2]);
    vi.advanceTimersByTime(5000);
    expect(loop.index.value).toBe(2);

    motionPreferences.hud = 'on';
    await nextTick();
    expect(loop.index.value).toBe(0);
    vi.advanceTimersByTime(100);
    expect(loop.index.value).toBe(1);

    motionPreferences.hud = 'off';
    await nextTick();
    expect(loop.index.value).toBe(2);
    vi.advanceTimersByTime(5000);
    expect(loop.index.value).toBe(2);
    wrapper.unmount();
  });
});
