import { watch } from 'vue';
import { useWorldStore } from '../stores/world';

/**
 * Calls `onChange` once the store's live world has become another world than the one this view first loaded, e.g.
 * after a switch in the world list (`joinWorld`) or `recoverFromMissingWorld`. Fires when the new world is ready
 * (`liveReady`), not when `worldId` is first reassigned: at that point the new world's bootstrap has not run yet.
 *
 * A view that stays mounted across the switch (the world list navigates to the same route) uses it to load the new
 * world instead of keeping the old one's state on screen.
 */
export function useLiveWorldChange(onChange: (worldId: string) => void) {
  const world = useWorldStore();
  let shownWorldId: string | null = null;
  watch(
    () => (world.liveReady ? world.worldId : null),
    (worldId) => {
      if (worldId === null) return;
      if (shownWorldId === null) {
        shownWorldId = worldId;
        return;
      }
      if (worldId === shownWorldId) return;
      shownWorldId = worldId;
      onChange(worldId);
    },
    { immediate: true },
  );
}
