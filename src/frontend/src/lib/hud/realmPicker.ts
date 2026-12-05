// The data shaping behind the top bar's realm picker (components/hud/SettlementMenu.vue): the player's realms grouped by island,
// the Longhouses of one realm, a realm's build / army / garrison summary for the extended view and the empty-queue count. Plain
// functions over plain data, so each rule is tested without a component or a store.
import type { ArmyResponse, BuildOrderResponse, UnitStackResponse } from '../../api/types';

/** What the picker needs of one realm (a row of `world.realmList`). */
export interface PickerRealmInput {
  id: string;
  name: string;
  isBeachCamp: boolean;
  /** The island of the realm's oldest member; null when it is unknown. */
  islandId: string | null;
  q: number;
  r: number;
}

export interface PickerRealm extends PickerRealmInput {
  current: boolean;
}

export interface PickerIsland {
  /** The island id, or the empty string for realms whose island is unknown. */
  id: string;
  /** Null when the island has no known name. */
  name: string | null;
  /** The current realm stands on this island. */
  current: boolean;
  realms: PickerRealm[];
}

const byName = (a: string, b: string) => a.localeCompare(b);

/**
 * The realms grouped by island: islands by name (unnamed last), the realms of one island by name. The order never depends on which
 * realm is open, so a row stays where it was after a switch. An island with a single realm is shown as one row by the caller, one
 * with several as a header with the realms nested.
 */
export function groupRealmsByIsland(
  realms: readonly PickerRealmInput[],
  islands: readonly { id: string; name: string }[],
  currentRealmId: string | null,
): PickerIsland[] {
  const names = new Map(islands.map((i) => [i.id, i.name]));
  const groups = new Map<string, PickerIsland>();
  for (const realm of realms) {
    const key = realm.islandId ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { id: key, name: names.get(key) ?? null, current: false, realms: [] };
      groups.set(key, group);
    }
    const current = realm.id === currentRealmId;
    if (current) group.current = true;
    group.realms.push({ ...realm, current });
  }
  const list = [...groups.values()];
  for (const group of list) group.realms.sort((a, b) => byName(a.name, b.name));
  return list.sort((a, b) => {
    if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
    return byName(a.name ?? '', b.name ?? '');
  });
}

export interface LonghouseMember {
  id: string;
  name: string;
  level: number;
}

/** The settlements of one realm (`SettlementSummary` rows). */
export interface RealmMemberInput {
  id: string;
  realmId: string;
  name: string;
  longhouseLevel: number;
  isBeachCamp: boolean;
}

/** The Longhouses of a realm: every member that is not a beach camp, the highest level first (equal levels by name). */
export function longhousesOfRealm(settlements: readonly RealmMemberInput[], realmId: string): LonghouseMember[] {
  return settlements
    .filter((s) => (s.realmId ?? s.id) === realmId && !s.isBeachCamp)
    .map((s) => ({ id: s.id, name: s.name, level: s.longhouseLevel }))
    .sort((a, b) => b.level - a.level || byName(a.name, b.name));
}

/** Where a realm's data comes from; every part is null while it is unknown (no snapshot yet), so the caller can omit its line. */
export interface RealmStatusInput {
  queue: readonly BuildOrderResponse[] | null;
  /** `Date.now()` at which `queue` was read: the base its `completesInSeconds` count from. */
  queueFetchedAt: number;
  armies: readonly ArmyResponse[] | null;
  garrison: readonly UnitStackResponse[] | null;
}

export interface RealmBuildingNow {
  building: string;
  targetLevel: number;
  /** Seconds left at `now`; null when the order has no completion time. */
  remainingSeconds: number | null;
}

export interface RealmStatus {
  /** The first order under construction; null when none is (nothing queued, or only waiting orders), or the queue is unknown. */
  building: RealmBuildingNow | null;
  /** True when the realm has no orders at all; null while the queue is unknown. */
  queueEmpty: boolean | null;
  /** Armies that are not at home; null while unknown. */
  armiesOut: number | null;
  /** Units standing in the garrison; null while unknown. */
  garrison: number | null;
}

export function summarizeRealm(input: RealmStatusInput, now: number): RealmStatus {
  const { queue } = input;
  const order = queue?.find((o) => o.state === 'building') ?? null;
  const remainingSeconds =
    order && order.completesInSeconds !== null ? Math.max(0, order.completesInSeconds - (now - input.queueFetchedAt) / 1000) : null;
  return {
    building: order ? { building: order.building, targetLevel: order.targetLevel, remainingSeconds } : null,
    queueEmpty: queue ? queue.length === 0 : null,
    armiesOut: input.armies ? input.armies.filter((a) => !a.atHome).length : null,
    garrison: input.garrison ? input.garrison.reduce((sum, stack) => sum + stack.count, 0) : null,
  };
}

/**
 * Whether the extended view marks a realm for its empty build queue (the row's dot and the trigger's count). Beach camps are left
 * out: they have no Longhouse, so an idle camp is not a realm waiting for its next build.
 */
export function marksEmptyQueue(realm: Pick<PickerRealmInput, 'isBeachCamp'>, status: Pick<RealmStatus, 'queueEmpty'> | undefined): boolean {
  return !realm.isBeachCamp && status?.queueEmpty === true;
}

/** How many realms the extended view marks for an empty build queue (realms whose queue is unknown do not count). */
export function emptyQueueCount(
  realms: readonly Pick<PickerRealmInput, 'id' | 'isBeachCamp'>[],
  statuses: ReadonlyMap<string, Pick<RealmStatus, 'queueEmpty'>>,
): number {
  return realms.filter((r) => marksEmptyQueue(r, statuses.get(r.id))).length;
}

/** Hand-made blob outlines for the island icons (viewBox 0 0 36 26): outline only, no inner marks. */
export const ISLAND_OUTLINES: readonly string[] = [
  'M3 17c1-8 7-13 15-13 7 0 14 4 15 10 1 5-4 9-11 9-4 0-5-2-9-2s-6 2-8 1-3-2-2-5z',
  'M5 14c0-6 6-10 12-10s8 4 12 4 5 3 4 7-6 7-13 7S5 20 5 14z',
  'M7 7c5-4 11-3 14 1s8 1 10 6-3 9-9 9-7-4-12-4-7-2-7-6 2-4 4-6z',
  'M6 16c1-5 5-7 10-7 3 0 4-4 8-4s7 5 6 10-6 7-12 7-13-1-12-6z',
];

/** The same outline for the same island, always: picked by hashing the island id (FNV-1a). */
export function islandOutline(islandId: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < islandId.length; i++) {
    hash ^= islandId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ISLAND_OUTLINES[hash % ISLAND_OUTLINES.length]!;
}
