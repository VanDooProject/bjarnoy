import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '../stores/auth';
import { useWorldStore } from '../stores/world';
import { buildingName } from '../i18n/catalogueNames';
import type { MessageSchema } from '../i18n/schema';
import { formatCountdown } from '../lib/hud/countdown';
import {
  emptyQueueCount,
  groupRealmsByIsland,
  longhousesOfRealm,
  summarizeRealm,
  type PickerIsland,
  type PickerRealmInput,
  type RealmBuildingNow,
  type RealmStatus,
} from '../lib/hud/realmPicker';

/** A realm's name as the picker lists it: a beach camp says what it is. */
export function realmLabel(realm: Pick<PickerRealmInput, 'name' | 'isBeachCamp'>): string {
  return realm.isBeachCamp ? `${realm.name} · ${buildingName('beachcamp')}` : realm.name;
}

/**
 * The data of the top bar's realm picker, read from the stores: the player's realms by island (islands and realms by name),
 * each realm's Longhouses and its build / army / garrison summary, and the number of realms with an empty build queue. The extended
 * view (premium accounts) shows the summary; the open realm reads its live HUD data, the others the snapshots the world store already
 * keeps (`otherBuildOrders`, `otherRealms`). Nothing is fetched here.
 */
export function useRealmPicker(fallbackName: () => string) {
  const world = useWorldStore();
  const auth = useAuthStore();
  const now = ref(Date.now());

  /** The open realm; empty while nothing is selected (the fallback row below has that id too). */
  const currentRealmId = computed(() => {
    const open = world.selectedSettlementId;
    return open ? (world.ownRealmOf(open) ?? open) : '';
  });

  /** With no list of realms yet (demo mode, or before it loads) the one realm being run, from what the bar already knows. */
  const realms = computed<PickerRealmInput[]>(() => {
    if (world.realmList.length) return world.realmList;
    const open = world.selectedSettlementId;
    return [
      {
        id: open ?? '',
        name: fallbackName(),
        isBeachCamp: !!open && world.model.isBeachCamp(open),
        islandId: (open && world.model.getSettlement(open)?.islandId) || null,
        q: (open && world.model.getSettlement(open)?.q) || 0,
        r: (open && world.model.getSettlement(open)?.r) || 0,
      },
    ];
  });

  const islands = computed<PickerIsland[]>(() => groupRealmsByIsland(realms.value, world.model.listIslands(), currentRealmId.value));

  const extended = computed(() => auth.isPremium);

  const statuses = computed(() => {
    const map = new Map<string, RealmStatus>();
    for (const realm of realms.value) {
      const isCurrent = realm.id === currentRealmId.value;
      const snapshot = isCurrent ? undefined : world.otherRealms.find((r) => r.realmId === realm.id);
      map.set(
        realm.id,
        summarizeRealm(
          isCurrent
            ? { queue: world.hud.queue, queueFetchedAt: world.hud.queueFetchedAt, armies: world.armies, garrison: world.hud.garrison }
            : {
                queue: world.otherBuildOrders.find((o) => o.settlementId === realm.id)?.queue ?? null,
                queueFetchedAt: world.otherBuildOrdersFetchedAt,
                // Every realm's armies come with the one armies read; null until it has answered once.
                armies: world.armiesFetchedAt > 0 ? world.ownArmies.filter((a) => a.settlementId === realm.id) : null,
                garrison: snapshot?.garrison ?? null,
              },
          now.value,
        ),
      );
    }
    return map;
  });

  const emptyCount = computed(() => emptyQueueCount(realms.value, statuses.value));
  const currentIslandName = computed(() => islands.value.find((i) => i.current)?.name ?? null);
  const longhouses = (realmId: string) => longhousesOfRealm(world.myRealms, realmId);

  /** The remaining times are read against this moment: call it when the picker opens. */
  const refreshNow = () => {
    now.value = Date.now();
  };

  return { currentRealmId, islands, extended, statuses, emptyCount, currentIslandName, longhouses, refreshNow };
}

/** The wording of a realm's summary, for the picker's detail pane and the phone cards. */
export function useRealmText() {
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

  const buildingText = (building: RealmBuildingNow): string => {
    const order = t('hud.buildQueue.orderName', { name: buildingName(building.building), level: building.targetLevel });
    return building.remainingSeconds === null ? order : t('hud.settlementMenu.buildingTime', { order, time: formatCountdown(building.remainingSeconds) });
  };
  const armiesText = (armiesOut: number): string => (armiesOut === 0 ? t('hud.settlementMenu.none') : String(armiesOut));
  /** One line for a card: what is being built (or the empty queue), the armies out and the garrison; unknown parts are left out. */
  const statusLine = (status: RealmStatus): string => {
    const parts: string[] = [];
    if (status.building) parts.push(buildingText(status.building));
    else if (status.queueEmpty) parts.push(t('hud.settlementMenu.queueEmpty'));
    if (status.armiesOut !== null && status.armiesOut > 0) parts.push(t('hud.settlementMenu.armiesOutCount', { count: status.armiesOut }, status.armiesOut));
    if (status.garrison !== null) parts.push(t('hud.settlementMenu.garrisonCount', { count: status.garrison }));
    return parts.join(' · ');
  };
  return { buildingText, armiesText, statusLine };
}
