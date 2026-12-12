// The mill reach on the settlement map: while one of the player's own radius-boost mills (Sawmill, Crop Mill, Hammer Forge) is
// selected, the renderer shows its reach and the buildings it boosts (lib/map/millReach.ts). The reverse: with one of the player's
// boosted producers selected, it marks the mills that boost it (`boostingMillsFor`). Any other selection, or none, clears both.
import { ref, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { useWorldStore } from '../stores/world';
import type { AxialCoord } from '../lib/hex/coords';
import type { MillReachData, MillSourcesData } from '../lib/map/HexMapRenderer';
import { boostingMillsFor, RADIUS_BOOST_RESOURCE, type BoostingMill } from '../lib/map/buildingEconomy';
import { millReachFor } from '../lib/map/millReach';
import type { Tile } from '../lib/map/types';

/** The part of the map renderer this needs. */
export interface MillReachSink {
  setMillReach(data: MillReachData | null): void;
  setMillSources(data: MillSourcesData | null): void;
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
  /** The mills boosting the selected producer, for the tooltip next to the map marks. */
  const boostingMills = ref<BoostingMill[]>([]);
  /** What the selected producer's mills raise: wood, food or iron. */
  const boostResource = ref<'wood' | 'food' | 'iron' | null>(null);

  watch(
    [renderer, coord, tile, active],
    () => {
      const sink = renderer();
      if (!sink) return;
      const selected = tile.value;
      const own = active() && coord.value && selected && world.isRealmSettlement(selected.ownerId) ? selected : null;
      const reach = own && coord.value ? millReachFor(coord.value, own, (q, r) => world.model.getTile(q, r)) : null;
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
      const mills =
        !reach && own?.buildingType && coord.value
          ? boostingMillsFor(own.buildingType, { ...coord.value, ownerId: own.ownerId }, (q, r) => world.model.getTile(q, r))
          : [];
      boostingMills.value = mills;
      boostResource.value = mills[0] ? (RADIUS_BOOST_RESOURCE[mills[0].type] ?? null) : null;
      sink.setMillSources(
        mills.length > 0
          ? { sources: mills.map((m) => ({ coord: m.coord, label: t('hud.millReach.boost', { percent: Math.round(m.percent) }) })) }
          : null,
      );
    },
    { immediate: true },
  );

  return { boostingMills, boostResource };
}
