// The area overlay on the settlement map: while one of the player's own radius-boost mills (Sawmill, Crop Mill, Hammer Forge) is
// selected, the renderer shows its reach and the buildings it boosts (lib/map/millReach.ts); while one of its own towers is selected
// and connected to a longhouse, the ground it claims and the line of its sight (lib/map/towerArea.ts). Any other selection, or none,
// clears it. The reverse of the mill reach: with one of the player's boosted producers selected, it marks the mills that boost it
// (`boostingMillsFor`). Returns the selected tower's numbers (cut off or not) for the card beside the ring, and the boosting mills for
// the tooltip next to their marks.
import { computed, ref, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { useWorldStore } from '../stores/world';
import type { AxialCoord } from '../lib/hex/coords';
import type { AreaOverlayData, MillSourcesData } from '../lib/map/HexMapRenderer';
import { boostingMillsFor, RADIUS_BOOST_RESOURCE, type BoostingMill } from '../lib/map/buildingEconomy';
import { millReachFor } from '../lib/map/millReach';
import { towerAreaFor, type TowerArea } from '../lib/map/towerArea';
import type { Tile } from '../lib/map/types';

/** The part of the map renderer this needs. */
export interface AreaOverlaySink {
  setAreaOverlay(data: AreaOverlayData | null): void;
  setMillSources(data: MillSourcesData | null): void;
}

export function useAreaOverlay(
  renderer: () => AreaOverlaySink | null | undefined,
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

  /** The selected own tower, connected or not. */
  const towerArea = computed<TowerArea | null>(() =>
    active() && coord.value
      ? towerAreaFor(coord.value, tile.value, {
          isOwn: (ownerId) => world.isRealmSettlement(ownerId),
          isConnected: (settlementId, at) => world.model.isTowerConnected(settlementId, at),
          ravensRings: (settlementId, at) => world.model.towerRavensRings(settlementId, at),
        })
      : null,
  );

  function overlayFor(): AreaOverlayData | null {
    if (!active() || !coord.value) return null;
    const tower = towerArea.value;
    if (tower) {
      return tower.connected ? { origin: tower.coord, area: tower.claim, highlighted: [], outlines: [tower.vision], label: null } : null;
    }
    const selected = tile.value;
    if (!selected || !world.isRealmSettlement(selected.ownerId)) return null;
    const reach = millReachFor(coord.value, selected, (q, r) => world.model.getTile(q, r));
    return reach
      ? {
          origin: reach.coord,
          area: reach.reach,
          highlighted: reach.boosted,
          outlines: [],
          label: t('hud.millReach.boost', { percent: Math.round(reach.percent) }),
        }
      : null;
  }

  /** The mills boosting the selected own producer; none while the selection shows an area of its own. */
  function boostingMillsForSelection(area: AreaOverlayData | null): BoostingMill[] {
    const selected = tile.value;
    if (area || !active() || !coord.value || !selected?.buildingType || !world.isRealmSettlement(selected.ownerId)) return [];
    return boostingMillsFor(selected.buildingType, { ...coord.value, ownerId: selected.ownerId }, (q, r) => world.model.getTile(q, r));
  }

  watch(
    [renderer, coord, tile, active, towerArea],
    () => {
      const sink = renderer();
      if (!sink) return;
      const area = overlayFor();
      sink.setAreaOverlay(area);
      const mills = boostingMillsForSelection(area);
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

  return { towerArea, boostingMills, boostResource };
}
