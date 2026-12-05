// The mill reach on the settlement map: while one of the player's own radius-boost mills (Sawmill, Crop Mill, Hammer Forge) is
// selected, the renderer shows its reach and the buildings it boosts (lib/map/millReach.ts); any other selection, or none, clears it.
import { watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { useWorldStore } from '../stores/world';
import type { AxialCoord } from '../lib/hex/coords';
import type { MillReachData } from '../lib/map/HexMapRenderer';
import { millReachFor } from '../lib/map/millReach';
import type { Tile } from '../lib/map/types';

/** The part of the map renderer this needs. */
export interface MillReachSink {
  setMillReach(data: MillReachData | null): void;
}

export function useMillReachOverlay(
  renderer: () => MillReachSink | null | undefined,
  coord: Ref<AxialCoord | null>,
  tile: Ref<Tile | null>,
  /** The overlay is the settlement view's: the world map shows none. */
  active: () => boolean,
) {
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
  const world = useWorldStore();

  watch(
    [renderer, coord, tile, active],
    () => {
      const sink = renderer();
      if (!sink) return;
      const selected = tile.value;
      const reach =
        active() && coord.value && selected && world.isRealmSettlement(selected.ownerId)
          ? millReachFor(coord.value, selected, (q, r) => world.model.getTile(q, r))
          : null;
      sink.setMillReach(
        reach
          ? {
              origin: reach.coord,
              reach: reach.reach,
              boosted: reach.boosted,
              label: t('hud.millReach.boost', { percent: Math.round(reach.percent) }),
            }
          : null,
      );
    },
    { immediate: true },
  );
}
