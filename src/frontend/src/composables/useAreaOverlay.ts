// The area overlay on the settlement map: while one of the player's own radius-boost mills (Sawmill, Crop Mill, Hammer Forge) is
// selected, the renderer shows its reach and the buildings it boosts (lib/map/millReach.ts); while one of its own towers is selected
// and connected to a longhouse, the ground it claims and the line of its sight (lib/map/towerArea.ts). Any other selection, or none,
// clears it. Returns the selected tower's numbers (cut off or not) for the card beside the ring.
import { computed, watch, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { useWorldStore } from '../stores/world';
import type { AxialCoord } from '../lib/hex/coords';
import type { AreaOverlayData } from '../lib/map/HexMapRenderer';
import { millReachFor } from '../lib/map/millReach';
import { towerAreaFor, type TowerArea } from '../lib/map/towerArea';
import type { Tile } from '../lib/map/types';

/** The part of the map renderer this needs. */
export interface AreaOverlaySink {
  setAreaOverlay(data: AreaOverlayData | null): void;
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

  /** The selected own tower, connected or not. */
  const towerArea = computed<TowerArea | null>(() =>
    active() && coord.value
      ? towerAreaFor(coord.value, tile.value, {
          isOwn: (ownerId) => world.isRealmSettlement(ownerId),
          isConnected: (settlementId, at) => world.model.isTowerConnected(settlementId, at),
          ravensRings: (settlementId) => world.model.ravensRingsFor(settlementId),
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

  watch([renderer, coord, tile, active, towerArea], () => renderer()?.setAreaOverlay(overlayFor()), { immediate: true });

  return { towerArea };
}
