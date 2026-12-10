// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { useWorldStore } from '../stores/world';
import { useLiveWorldChange } from './useLiveWorldChange';

// The landing page stayed on the old world's preview after a switch in the world list (the list navigates to `/`
// again, so the page is not remounted): it has to hear that the live world changed and load the new one.
describe('useLiveWorldChange', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("ignores the view's own first load and fires once another world is ready", async () => {
    const world = useWorldStore();
    const onChange = vi.fn();
    useLiveWorldChange(onChange);

    // First load: the bootstrap picks a world and becomes ready.
    world.worldId = 'world-a';
    world.liveReady = true;
    await nextTick();
    expect(onChange).not.toHaveBeenCalled();

    // joinWorld: caches reset, new id set, then the new world's bootstrap finishes.
    world.liveReady = false;
    world.worldId = 'world-b';
    await nextTick();
    expect(onChange).not.toHaveBeenCalled();
    world.liveReady = true;
    await nextTick();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('world-b');
  });

  it('does not fire when the same world is bootstrapped again', async () => {
    const world = useWorldStore();
    world.worldId = 'world-a';
    world.liveReady = true;
    const onChange = vi.fn();
    useLiveWorldChange(onChange);

    world.liveReady = false;
    await nextTick();
    world.liveReady = true;
    await nextTick();
    expect(onChange).not.toHaveBeenCalled();
  });
});
