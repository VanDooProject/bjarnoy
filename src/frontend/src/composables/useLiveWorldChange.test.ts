// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { useWorldStore } from '../stores/world';
import { useLiveWorldChange } from './useLiveWorldChange';

// The landing page stayed on the old world's preview after a switch in the world list (the list navigates to `/`
// again, so the page is not remounted): it has to drop the old world when the switch starts and load the new one
// once it is ready.
describe('useLiveWorldChange', () => {
  beforeEach(() => setActivePinia(createPinia()));

  function track() {
    const leave = vi.fn();
    const ready = vi.fn();
    useLiveWorldChange({ leave, ready });
    return { leave, ready };
  }

  it("ignores the view's own first load", async () => {
    const world = useWorldStore();
    const { leave, ready } = track();

    world.worldId = 'world-a';
    await nextTick();
    world.liveReady = true;
    await nextTick();

    expect(leave).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  });

  it('leaves when the switch starts and is ready once the new world is', async () => {
    const world = useWorldStore();
    world.worldId = 'world-a';
    world.liveReady = true;
    const { leave, ready } = track();

    // joinWorld: caches reset and the new id set; the new world's bootstrap has not run yet.
    world.liveReady = false;
    world.worldId = 'world-b';
    await nextTick();
    expect(leave).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();

    world.liveReady = true;
    await nextTick();
    expect(leave).toHaveBeenCalledOnce();
    expect(ready).toHaveBeenCalledOnce();
  });

  it('does nothing when the same world is bootstrapped again', async () => {
    const world = useWorldStore();
    world.worldId = 'world-a';
    world.liveReady = true;
    const { leave, ready } = track();

    world.liveReady = false;
    await nextTick();
    world.liveReady = true;
    await nextTick();

    expect(leave).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  });
});
