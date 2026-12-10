// The quick build's verdict on one building for one hex: can it go there, and if not, why. It reads the ring's own model
// (useBuildRing: the Build action, the categories with each building's locks and availability) and never judges placement
// itself, so the ghost, a Ctrl+click and a build mode tap can never disagree with what the ring offers on that hex
// (docs/design/quick-build.md).
import type { RingAction, RingBuilding, RingCategory } from '../../components/hud/RingMenu.vue';
import type { ResourceLine } from '../../api/types';
import { isActionable, ringBuildingState } from './ringAvailability';
import { formatMissingResources } from './ringCatalogue';
import type { StatsTranslate } from './buildingStatsText';

export interface QuickBuildFit {
  /** The ring would let the player order this building here right now. */
  fits: boolean;
  /** Why not (when `fits` is false): the ring's own reason, or "can't be built here". */
  reason?: string;
  /** The ring's card for the building, when the hex lists it at all (its cost, build time, name). */
  building?: RingBuilding;
}

export interface QuickBuildInput {
  type: string;
  /** The hex is bare ground of the realm that is run now: the only ground whose ring offers Build. */
  ownGround: boolean;
  /** An order is still queued on the hex (a new building waiting for a slot leaves it bare): the hex takes no second order. */
  hexBusy: boolean;
  /** The hex's ring Build action (`useBuildRing.buildAction`); undefined where the ground takes nothing. */
  buildAction: RingAction | undefined;
  /** The hex's build categories (`useBuildRing.categories`). */
  categories: readonly RingCategory[];
  /** What can be spent now (`hud.available`), for the "needs ..." wording. */
  stock: ResourceLine;
  t: StatsTranslate;
}

/** The reason a listed building is blocked, worded as the Upgrade bubble words its own: a lock, the missing resources, the queue or the slots. */
function blockedReason(b: RingBuilding, stock: ResourceLine, t: StatsTranslate): string {
  const lock = b.locks?.[0] ?? b.lock;
  if (lock) return lock;
  if (b.hint) return b.hint;
  const cost = b.cost;
  const missing = cost ? formatMissingResources({ wood: cost.wood ?? 0, stone: cost.stone ?? 0, food: cost.food ?? 0, iron: cost.iron ?? 0 }, stock) : '';
  if (missing) return t('hud.ringMenu.actions.notEnough', { resources: missing });
  if (b.availability?.queue.locked) return t('hud.ringMenu.card.badgeQueueLocked');
  return t('hud.ringMenu.card.badgeNoSlot');
}

/**
 * Whether `type` can be ordered on the hex the model was evaluated for. Not offered on the hex (not own bare ground, no Build
 * action, or a type the hex's categories do not list) is "can't be built here"; a locked Build action or a listed but blocked
 * building (the ring's disabled bubble) carries that bubble's reason; a listed, actionable building fits.
 */
export function quickBuildFit({ type, ownGround, hexBusy, buildAction, categories, stock, t }: QuickBuildInput): QuickBuildFit {
  const cannot = t('hud.quickBuild.cannotBuildHere');
  if (!ownGround || !buildAction) return { fits: false, reason: cannot };
  if (hexBusy) return { fits: false, reason: t('hud.ringMenu.actions.hexBusy') };
  if (buildAction.disabled) return { fits: false, reason: buildAction.hint ?? cannot };
  const building = categories.flatMap((c) => c.buildings).find((b) => b.id === type);
  if (!building) return { fits: false, reason: cannot };
  if (building.disabled || !isActionable(ringBuildingState(building))) {
    return { fits: false, reason: blockedReason(building, stock, t), building };
  }
  return { fits: true, building };
}
