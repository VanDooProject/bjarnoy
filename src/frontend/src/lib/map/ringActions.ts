import { isDockBuilding } from '../units/garrisonSpots';

// Muscle memory: Build (an empty tile) and Upgrade (a built tile; Cancel while it has an order) are the ring's primary actions and always sit in
// the first slot of the inner lane, straight above the tile (12 o'clock; `fullCircle` in ringLayout.ts puts slot 0
// at -90 degrees). Whatever else a tile offers (Train, Raze, Hunt, Send army ...) follows after them, in its own order.
const PRIMARY_IDS = ['build', 'upgrade', 'cancel-build'];

export function primaryActionFirst<T extends { id: string }>(actions: T[]): T[] {
  return [...actions.filter((a) => PRIMARY_IDS.includes(a.id)), ...actions.filter((a) => !PRIMARY_IDS.includes(a.id))];
}

// Send army (Attack on a rival's tile, Send army here on a rival army's ring) is the ring's other fixed spot: straight below the tile
// (6 o'clock), on every ring that offers it.
const BOTTOM_IDS = ['send-army', 'attack', 'send-here'];

/** The ring slot that sits at 6 o'clock (`bottomIndex` in ringLayout.ts), or -1 when the ring offers no Send army. */
export function bottomActionIndex(actions: readonly { id: string }[]): number {
  return actions.findIndex((a) => BOTTOM_IDS.includes(a.id));
}

const TRAINING_BUILDINGS = new Set(['archeryrange', 'siegeworkshop', 'barracks', 'cartworkshop']);

/**
 * The building-specific entry a built tile adds to the ring, next to Upgrade and Raze: Train on every building a unit
 * is trained at (the longhouse trains none), Feasts on a finished Town Square (opens its BuildingModal, where the feast is held).
 */
/** Whether a building of the player's own can be upgraded or razed from the ring: a beach camp is fixed, it has no levels and nothing to tear down. */
export function offersUpgradeAndRaze(buildingType: string): boolean {
  return buildingType !== 'beachcamp';
}

export function buildingEntryId(buildingType: string, level: number): 'train' | 'feasts' | null {
  if (TRAINING_BUILDINGS.has(buildingType) || isDockBuilding(buildingType)) return 'train';
  if (buildingType === 'townsquare' && level >= 1) return 'feasts';
  return null;
}

/** The order the ring's Cancel bubble takes back on a hex: the newest one, since an earlier order stays while a later one builds on it. */
export function cancellableOrder<T extends { q: number; r: number }>(queue: readonly T[], at: { q: number; r: number }): T | undefined {
  return queue.filter((o) => o.q === at.q && o.r === at.r).at(-1);
}

/** The i18n key of the ring's Cancel bubble for `order`: a raze, a new building (level 1) or an upgrade. */
export function cancelLabelKey(order: { kind: string; targetLevel: number }): string {
  if (order.kind === 'raze') return 'hud.ringMenu.actions.cancelRaze';
  return order.targetLevel <= 1 ? 'hud.ringMenu.actions.cancelBuild' : 'hud.ringMenu.actions.cancelUpgrade';
}
