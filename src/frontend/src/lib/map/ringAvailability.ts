// Whether a ring-menu bubble (a building, or the root Upgrade action) can be
// used right now, and if not, why. Pure and text-free on purpose: the ring
// card renders the wording through vue-i18n, and the rules here only mirror
// the backend's `Settlement.PlanBuild` decision (nothing is re-derived):
//
//  - progression blockers (longhouse level, prerequisite buildings, the
//    tower / shrine / storage house / wall limits) are `locked` — they only
//    change when the player builds something else;
//  - a temporary shortage — not enough AVAILABLE resources (stock minus what
//    the waiting queue has reserved), or not enough free construction slots
//    and no room in the premium waiting queue — is `waiting`;
//  - enough resources but no free slots while the waiting queue has room is
//    `queues`: the click is accepted, as a waiting order;
//  - everything else is `ready`.

export type RingResourceKey = 'wood' | 'stone' | 'food' | 'iron';
export type RingCost = Partial<Record<RingResourceKey, number>>;
export type RingStock = Record<RingResourceKey, number>;

export const RING_RESOURCE_KEYS: readonly RingResourceKey[] = ['wood', 'stone', 'food', 'iron'];

export type RingAvailabilityState = 'ready' | 'queues' | 'waiting' | 'locked';

export interface RingConstruction {
  slots: number;
  slotsUsed: number;
  maxWaitingOrders: number;
  waitingOrders: number;
}

export interface RingQueueOrder {
  state: 'building' | 'waiting';
  completesInSeconds: number | null;
}

export interface RingAvailability {
  state: RingAvailabilityState;
  /** Per resource, how much is missing against the available stock (only the short ones). */
  shortfall: Partial<Record<RingResourceKey, number>>;
  slots: {
    needed: number;
    total: number;
    /** Free right now; never negative. */
    free: number;
    /** Needed more than are free (or an earlier order on the same hex is still unfinished). */
    short: boolean;
  };
  queue: {
    /** The premium waiting queue can take one more order. */
    hasRoom: boolean;
    waiting: number;
    max: number;
    /** No Premium (no waiting room) but earlier orders are still waiting: nothing new can be added until they have started. */
    locked: boolean;
  };
  /** Seconds until the soonest building order frees its slot(s); null when unknown (demo mode, nothing building). */
  nextSlotFreeInSeconds: number | null;
  /**
   * Seconds until every short resource is covered at the current production rates; null when nothing is short, or when
   * some shortfall never closes (rate ≤ 0, or the cost exceeds the storage cap), or the account is not premium.
   */
  resourcesReadyInSeconds: number | null;
}

/** Slots one order of this definition occupies: 90 % of the slots (rounded down, min 1) for an `occupiesMostSlots` level, else its `slotCost` (default 1). Mirrors `Settlement.LonghouseSlotCost`. */
export function slotsNeeded(
  definition: { slotCost?: number; occupiesMostSlots?: boolean } | undefined,
  totalSlots: number,
): number {
  if (definition?.occupiesMostSlots) return Math.max(1, Math.floor(totalSlots * 0.9));
  return Math.max(1, definition?.slotCost ?? 1);
}

/** The resources `cost` exceeds `available` by (only the short ones, rounded up). */
export function resourceShortfall(cost: RingCost | undefined, available: RingStock | undefined): Partial<Record<RingResourceKey, number>> {
  const short: Partial<Record<RingResourceKey, number>> = {};
  if (!cost || !available) return short;
  for (const key of RING_RESOURCE_KEYS) {
    const need = cost[key] ?? 0;
    if (need > available[key]) short[key] = Math.ceil(need - available[key]);
  }
  return short;
}

/**
 * How long until production (`rates`, per hour) covers every `shortfall`. The slowest resource decides. Null when a
 * shortfall never closes: no positive rate, or a cost above the storage cap (the stock can't grow past it).
 */
export function resourcesReadyInSeconds(
  shortfall: Partial<Record<RingResourceKey, number>>,
  rates: RingStock | undefined,
  cost: RingCost | undefined,
  storageCap: RingStock | undefined,
): number | null {
  let longest = 0;
  for (const key of RING_RESOURCE_KEYS) {
    const missing = shortfall[key];
    if (!missing) continue;
    const rate = rates?.[key] ?? 0;
    if (rate <= 0) return null;
    if (storageCap && (cost?.[key] ?? 0) > storageCap[key]) return null;
    longest = Math.max(longest, (missing / rate) * 3600);
  }
  return Object.keys(shortfall).length === 0 ? null : Math.ceil(longest);
}

/** Soonest completion among orders that are under construction, or null when none reports a time. */
export function nextSlotFreeInSeconds(queue: readonly RingQueueOrder[]): number | null {
  let soonest: number | null = null;
  for (const order of queue) {
    if (order.state !== 'building' || order.completesInSeconds === null) continue;
    soonest = soonest === null ? order.completesInSeconds : Math.min(soonest, order.completesInSeconds);
  }
  return soonest === null ? null : Math.max(0, soonest);
}

/** A queue order as `waitingOrderStartsInSeconds` reads it (`BuildOrderResponse` fits). */
export interface QueuePlanOrder {
  id: string;
  q: number;
  r: number;
  state: 'building' | 'waiting';
  slotCost: number;
  completesInSeconds: number | null;
  totalSeconds: number;
}

/**
 * Estimated seconds until the waiting order `orderId` starts, replaying the queue the way the server promotes it
 * (`Settlement.NextPromotable`): strictly first in, first out, the oldest waiting order starts once its slots are free and no
 * earlier order on its hex is unfinished. Waiting orders ahead run their `totalSeconds`. Null when the order is not waiting or
 * a running order reports no time, or when `slotsUsed` counts more slots than the listed running orders take (a linked realm's
 * other members build on the pooled slots, and their orders are not in this queue). An estimate: new orders, cancels and
 * raids change it.
 */
export function waitingOrderStartsInSeconds(queue: readonly QueuePlanOrder[], slots: number, slotsUsed: number, orderId: string): number | null {
  const target = queue.find((o) => o.id === orderId);
  if (!target || target.state !== 'waiting') return null;
  // Orders under construction, each with the moment it frees its slots.
  const running: { q: number; r: number; slotCost: number; endsAt: number }[] = [];
  for (const o of queue) {
    if (o.state !== 'building') continue;
    if (o.completesInSeconds === null) return null;
    running.push({ q: o.q, r: o.r, slotCost: o.slotCost, endsAt: Math.max(0, o.completesInSeconds) });
  }
  if (slotsUsed > running.reduce((sum, r) => sum + r.slotCost, 0)) return null;
  let now = 0;
  for (const o of queue) {
    if (o.state !== 'waiting') continue;
    const fits = () =>
      slots - running.filter((r) => r.endsAt > now).reduce((sum, r) => sum + r.slotCost, 0) >= Math.min(o.slotCost, slots) &&
      !running.some((r) => r.endsAt > now && r.q === o.q && r.r === o.r);
    while (!fits()) {
      const next = Math.min(...running.filter((r) => r.endsAt > now).map((r) => r.endsAt));
      if (!Number.isFinite(next)) break;
      now = next;
    }
    if (o.id === orderId) return Math.ceil(now);
    running.push({ q: o.q, r: o.r, slotCost: o.slotCost, endsAt: now + o.totalSeconds });
  }
  return null;
}

/**
 * Prerequisites (all required) not yet met, judged on the settlement's
 * highest level of each type — mirrors `Settlement.HighestLevelOf`.
 */
export function missingPrerequisites(
  prerequisites: readonly { type: string; level: number }[] | undefined,
  highestLevels: Readonly<Record<string, number | undefined>>,
): { type: string; level: number }[] {
  return (prerequisites ?? []).filter((p) => (highestLevels[p.type] ?? 0) < p.level).map((p) => ({ type: p.type, level: p.level }));
}

export interface RingAvailabilityInput {
  cost: RingCost | undefined;
  /** `hud.available` — stock minus the waiting queue's reservation. */
  available: RingStock | undefined;
  /** `hud.rates` — production per hour, for the "enough in ..." estimate. */
  rates?: RingStock;
  /** `hud.storageCap` — a cost above it can never be reached. */
  storageCap?: RingStock;
  /** Slots one order occupies (see `slotsNeeded`). */
  slotsNeeded: number;
  construction: RingConstruction;
  queue: readonly RingQueueOrder[];
  /** Any progression blocker applies. */
  locked: boolean;
  /** An earlier order on the same hex is unfinished, so this one cannot start now whatever the slots say. */
  hexBusy?: boolean;
  /** The account is premium: only then is the "enough in ..." time (`resourcesReadyInSeconds`) given. Defaults to free. */
  premium?: boolean;
}

export function computeAvailability(input: RingAvailabilityInput): RingAvailability {
  const { construction } = input;
  const free = Math.max(0, construction.slots - construction.slotsUsed);
  // FIFO: with any order already waiting, a new one waits behind it even when it would fit the free slots.
  const slotsShort = !!input.hexBusy || construction.waitingOrders > 0 || input.slotsNeeded > free;
  const queueHasRoom = construction.maxWaitingOrders > 0 && construction.waitingOrders < construction.maxWaitingOrders;
  const shortfall = resourceShortfall(input.cost, input.available);
  const resourcesShort = Object.keys(shortfall).length > 0;

  let state: RingAvailabilityState = 'ready';
  if (input.locked) state = 'locked';
  else if (resourcesShort) state = 'waiting';
  else if (slotsShort) state = queueHasRoom ? 'queues' : 'waiting';

  return {
    state,
    shortfall,
    slots: { needed: input.slotsNeeded, total: construction.slots, free, short: slotsShort },
    queue: {
      hasRoom: queueHasRoom,
      waiting: construction.waitingOrders,
      max: construction.maxWaitingOrders,
      locked: construction.maxWaitingOrders === 0 && construction.waitingOrders > 0,
    },
    nextSlotFreeInSeconds: slotsShort ? nextSlotFreeInSeconds(input.queue) : null,
    resourcesReadyInSeconds: resourcesShort && input.premium ? resourcesReadyInSeconds(shortfall, input.rates, input.cost, input.storageCap) : null,
  };
}

/** Whether a click on a bubble in this state may go through. */
export function isActionable(state: RingAvailabilityState | undefined): boolean {
  return state === undefined || state === 'ready' || state === 'queues';
}

/**
 * What state a build-ring building is in: a lock wins, otherwise whatever its availability says. The one reading of a bubble's
 * state, for the ring itself and for the quick build's "can it go here" verdict.
 */
export function ringBuildingState(b: {
  lock?: string;
  locks?: readonly string[];
  state?: RingAvailabilityState;
  availability?: { state: RingAvailabilityState };
}): RingAvailabilityState {
  if (b.lock || b.locks?.length) return 'locked';
  return b.state ?? b.availability?.state ?? 'ready';
}
