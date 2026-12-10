import { watch } from 'vue';
import { useWorldStore } from '../stores/world';

/**
 * Follows the store's world for a view that stays mounted while the player switches worlds (the world list navigates
 * to the route already showing). `leave` runs as soon as `worldId` moves away from the world the view shows, so the
 * view can drop that world's state before the new one is loaded; `ready` runs once the new world's bootstrap has
 * finished (`liveReady`), so the view can load it. The view's own first load triggers neither.
 */
export function useLiveWorldChange(hooks: { leave: () => void; ready: () => void }) {
  const world = useWorldStore();
  let shownWorldId: string | null = null;
  let leaving = false;
  watch(
    () => world.worldId,
    (worldId) => {
      if (leaving || shownWorldId === null || worldId === shownWorldId) return;
      leaving = true;
      hooks.leave();
    },
  );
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
      leaving = false;
      hooks.ready();
    },
    { immediate: true },
  );
}
