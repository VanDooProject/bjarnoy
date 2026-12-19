// The building HUD's logic: what a marker over one own building shows. Pure — plain inputs in, a view model out — so the
// Vue layer only renders it. Rules come from the same helpers the ring menu uses (`upgradeRules`, `computeAvailability`,
// `buildingStatsFor`, `maxLevelFor`), see docs on `resolveUpgradeTarget`.
import type { AxialCoord } from '../hex/coords';
import type { BuildingDefinitionResponse, BuildOrderResponse, TrainingOrderResponse, UnitStackResponse } from '../../api/types';
import { DIAL_LABEL_BASE_PX, DIAL_MIN_LABEL_PX, dialLevelFontPx, dialRadiusPx, dialPhase, liftedScale, type ConstructionDial } from '../map/constructionDial';
import { buildingStatsFor, maxLevelFor, scaleOutput, type BuildingKind, type BuildingOutput } from '../map/buildingEconomy';
import {
  RING_RESOURCE_KEYS,
  computeAvailability,
  slotsNeeded,
  waitingOrderStartsInSeconds,
  type RingConstruction,
  type RingResourceKey,
  type RingStock,
} from '../map/ringAvailability';
import { isWallBuilding, scaledBuildSeconds } from '../map/ringCatalogue';
import { MAX_TRAINING_ORDERS_PER_BUILDING } from '../units/trainingEconomy';
import { isPendingOrder } from './pendingBuild';
import { upgradeVerdict } from './upgradeRules';

// ---- zoom tiers -------------------------------------------------------------------------------------------------------

/**
 * far: the dial's ring only; level: the level (or queue place) inside, a countdown is still too small and hidden (the progress
 * dial hides its label too); dial: level or time inside, no box yet; mid: the compact box; near: the full box.
 */
export type HudTier = 'near' | 'mid' | 'dial' | 'level' | 'far';

/** Smallest text of the box at zs = 1, in px; the box shows once this would be `DIAL_MIN_LABEL_PX` on screen. */
export const HUD_BOX_FONT_PX = 11;

/** The marker's tiers are measured on `zs`, the progress dial's own size factor (`dialScale`), so both change at the same zoom. */
export const HUD_TIER = {
  /** Below this zs the dial's level (its larger font) would be under `DIAL_MIN_LABEL_PX` on screen: far, ring only. */
  levelBelow: DIAL_MIN_LABEL_PX / dialLevelFontPx(dialRadiusPx(1)),
  /** Below this zs a countdown in the dial would be under `DIAL_MIN_LABEL_PX` on screen: level only (the progress dial's rule). */
  labelBelow: DIAL_MIN_LABEL_PX / DIAL_LABEL_BASE_PX,
  /** Below this zs the box text would be under `DIAL_MIN_LABEL_PX` on screen: the dial alone. */
  boxBelow: DIAL_MIN_LABEL_PX / HUD_BOX_FONT_PX,
  /** At or above this zs the full box shows. */
  nearAt: 1.3,
  /** A tier is only left once zs is this far past its threshold, so it does not flicker. */
  hysteresis: 0.03,
} as const;

/** The tier at size factor `zs`; `previous` (the marker's current tier) adds the hysteresis. */
export function tierFor(zs: number, previous: HudTier | null = null): HudTier {
  const { levelBelow, labelBelow, boxBelow, nearAt, hysteresis } = HUD_TIER;
  // A threshold the marker is already past stays crossed until zs is `hysteresis` back.
  const atLeast = (threshold: number, held: HudTier[]) => zs >= threshold - (previous !== null && held.includes(previous) ? hysteresis : 0);
  if (!atLeast(levelBelow, ['level', 'dial', 'mid', 'near'])) return 'far';
  if (!atLeast(labelBelow, ['dial', 'mid', 'near'])) return 'level';
  if (!atLeast(boxBelow, ['mid', 'near'])) return 'dial';
  return atLeast(nearAt, ['near']) ? 'near' : 'mid';
}

// ---- hover size and hit ---------------------------------------------------------------------------------------------------

/** A hovered or tapped marker grows to at least this many times its size. */
const HUD_HOVER_SCALE = 1.3;

/**
 * The marker's size factor at map scale `mapScale` and hover progress `hoverT` (0..1). Unlike the progress dial (`dialScale`),
 * which only grows to its default-zoom size, the marker always grows by `HUD_HOVER_SCALE`; zoomed far out it lifts to the
 * smallest size at which the compact box with its text shows (`tierFor` gives 'mid'), so a hovered marker is always readable.
 */
export function markerScale(mapScale: number, hoverT: number): number {
  return liftedScale(mapScale, Math.max(mapScale * HUD_HOVER_SCALE, HUD_TIER.boxBelow + HUD_TIER.hysteresis), hoverT);
}

/** Screen rect of a marker's box: it starts on the dial's centre line (`x`, `y`), `w` x `h` is its unscaled size, `zs` the marker's size factor. */
export function markerBoxRect(x: number, y: number, size: { w: number; h: number }, zs: number): { x: number; y: number; w: number; h: number } {
  return { x, y: y - (size.h * zs) / 2, w: size.w * zs, h: size.h * zs };
}

/** Whether `point` is inside `rect` (edges included). */
export function pointInRect(point: { x: number; y: number }, rect: { x: number; y: number; w: number; h: number }): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

// ---- stacking ---------------------------------------------------------------------------------------------------------

/** Markers bottom to top: ascending screen x (right-most on top), the hovered/tapped one last. Stable, input untouched. */
export function stackOrder<T extends { x: number; hovered?: boolean }>(markers: readonly T[]): T[] {
  return [...markers].sort((a, b) => Number(!!a.hovered) - Number(!!b.hovered) || a.x - b.x);
}

/** One marker as the pointer sees it: its dial disc on screen (canvas px) and its stacking order (higher = on top). The box takes no pointer. */
export interface MarkerHitArea {
  key: string;
  /** The hex ("q,r") the marker stands for. */
  hexKey: string;
  disc: { cx: number; cy: number; r: number };
  z: number;
}

/** The top-most marker whose dial disc holds `point`, or null when the point is on none: the one hit test of hover and tap. */
export function markerAt<T extends MarkerHitArea>(point: { x: number; y: number }, areas: Iterable<T>): T | null {
  let best: T | null = null;
  for (const a of areas) {
    if (Math.hypot(point.x - a.disc.cx, point.y - a.disc.cy) <= a.disc.r && (best === null || a.z > best.z)) best = a;
  }
  return best;
}

// ---- view model -------------------------------------------------------------------------------------------------------

export type HudUpgradeState = 'ready' | 'short' | 'longhouse' | 'prereq' | 'storage' | 'upgrading' | 'queued' | 'max';
export type HudDialKind = 'state' | 'upgrading' | 'razing' | 'queued' | 'pending' | 'rejected' | 'finishing' | 'settling';
/** `none`: the dark hex with only a faint neutral track, no arc and no colour (`settling`). */
export type HudRing = 'ready' | 'blocked' | 'upgrading' | 'max' | 'none';

/** One thing the upgrade still needs. The view renders it through i18n (building name + level), never as an English string. */
export type HudRequirement = { kind: 'longhouse'; level: number } | { kind: 'building'; type: string; level: number };

export interface BuildingHudViewModel {
  coord: AxialCoord;
  type: string;
  level: number;
  maxLevel: number;
  dial: {
    /**
     * What the dial draws. `state`: the level on the ring of the upgrade state. The other kinds are the order dial of the hex,
     * the same states the canvas construction dial has: `upgrading` / `razing` a running order (arc and time), `queued` (plain
     * track and `#place`), `pending` (sweep and dots), `rejected` and `finishing` (their animations). `settling`: the time of an
     * upgrade or raze is up and the new state is not known yet (the next poll): no colour, no number.
     */
    kind: HudDialKind;
    ring: HudRing;
    /** Elapsed fraction 0..1 of a running upgrade or raze (the max ring reads as full). */
    progress?: number;
    secondsLeft?: number;
    targetLevel?: number;
    /** Length of the running order, so `ageViewModel` can move the arc along. */
    totalSeconds?: number;
    /** 1-based place of a queued order. */
    queuePosition?: number | null;
    /** The hex's canvas-side dial (`constructionDialsFromQueue`), whose animation frames `dialPhase` reads at draw time. */
    order?: ConstructionDial;
  };
  upgrade: {
    state: HudUpgradeState;
    /** What is missing against the spendable stock (state 'short'). */
    missing?: { resource: RingResourceKey; amount: number }[];
    /** Seconds until production covers every missing resource; null when a missing resource has no income. */
    affordableInSeconds?: number | null;
    /** Longhouse requirement first, then prerequisite buildings (states 'longhouse' and 'prereq'). */
    requirements?: HudRequirement[];
    targetLevel?: number;
    /** What the next level costs (the quick upgrade line of the hovered marker's box). */
    cost?: Readonly<Record<RingResourceKey, number>>;
    /** The next level's build time in seconds as this settlement runs it (`scaledBuildSeconds`); undefined without a catalogue entry. */
    buildSeconds?: number;
    /** State 'queued' with an order of this hex waiting: estimated seconds until it starts (`waitingOrderStartsInSeconds`); null: unknown. */
    startsInSeconds?: number | null;
    /** Only a maxed Longhouse wears the crown. */
    crown: boolean;
  };
  production?: { resource: RingResourceKey; perHour: number }[];
  /** Capacity per resource of a storage building. */
  storage?: number;
  feast?: { secondsLeft: number; total: number; renownGain: number };
  garrison?: { unit: string; count: number }[];
  training?: {
    slotsUsed: number;
    slotsMax: number;
    current?: { unit: string; count: number; secondsLeft: number; progress: number; totalSeconds: number };
  };
}

export interface BuildingHudInput {
  coord: AxialCoord;
  type: string;
  level: number;
  /** Catalogue entries of this building type (all levels); undefined while the catalogue has none. */
  definitions: readonly BuildingDefinitionResponse[] | undefined;
  /** The settlement's build queue (orders of every hex). */
  queue: readonly BuildOrderResponse[];
  longhouseLevel: number;
  /** Highest standing level per building type. */
  builtLevels: Readonly<Record<string, number | undefined>>;
  /** Spendable stock (`hud.available`). */
  available: RingStock;
  storageCap: RingStock;
  /** Income per hour of the whole settlement. */
  rates: RingStock;
  construction: RingConstruction;
  worldSpeedFactor: number;
  /** Odin's Wisdom: the settlement's build time factor (`WorldModel.wisdomFactor`); 1 when omitted. */
  wisdomFactor?: number;
  /** For `buildingStatsFor`. */
  onLake?: boolean;
  radiusBoostPercent?: number;
  feast?: { secondsLeft: number | null; totalSeconds: number; renownGain: number } | null;
  /** Settlement-wide garrison; only the Longhouse shows it for now. */
  garrison?: readonly UnitStackResponse[];
  /** Training orders of the whole settlement; the ones on this hex are picked here. */
  trainingQueue?: readonly TrainingOrderResponse[];
  /** The dial the construction dials hold for this hex (the renderer's list: queue orders, plus finishing and refused ones). */
  orderDial?: ConstructionDial | null;
  /** `Date.now()` for the order dial's phase; tests pin it. */
  nowMs?: number;
}

function sameHex(o: AxialCoord, c: AxialCoord): boolean {
  return o.q === c.q && o.r === c.r;
}

function productionOf(output: BuildingOutput | undefined, speedFactor: number): BuildingHudViewModel['production'] {
  if (output?.kind !== 'resourceRate') return undefined;
  const scaled = scaleOutput(output, speedFactor);
  return scaled.kind === 'resourceRate' ? [{ resource: scaled.resource, perHour: Math.round(scaled.amount) }] : undefined;
}

/**
 * What the marker over one own building shows. The upgrade rows and ring come from the building's own state; the dial then
 * takes over the order dial of its hex (queued, pending, refused, finishing, raze), the way the canvas dial draws them.
 */
export function buildingHudViewModel(input: BuildingHudInput): BuildingHudViewModel {
  const vm = standingViewModel(input);
  const order = input.orderDial;
  const phase = order ? dialPhase(order, input.nowMs ?? Date.now(), false) : null;
  if (!order || !phase) return vm;
  switch (phase.kind) {
    case 'finish':
      vm.dial = { kind: 'finishing', ring: 'upgrading', order };
      break;
    case 'reject':
      vm.dial = { kind: 'rejected', ring: 'upgrading', order };
      break;
    case 'pending':
      vm.dial = { kind: 'pending', ring: 'upgrading', order };
      break;
    case 'queued':
      vm.dial = { kind: 'queued', ring: 'upgrading', queuePosition: phase.position, order };
      break;
    case 'building': {
      // A running upgrade already is the dial; the order only lets it play its finish at the end.
      if (vm.dial.kind === 'upgrading' || vm.dial.kind === 'settling') vm.dial.order = order;
      else {
        const raze = input.queue.find((o) => sameHex(o, input.coord) && o.kind === 'raze' && o.state === 'building');
        if (raze) {
          const left = raze.completesInSeconds ?? undefined;
          const razing: BuildingHudViewModel['dial'] = {
            kind: 'razing',
            ring: 'upgrading',
            secondsLeft: left,
            totalSeconds: raze.totalSeconds,
            progress: left !== undefined && raze.totalSeconds > 0 ? clamp01(1 - left / raze.totalSeconds) : 0,
            order,
          };
          vm.dial = left !== undefined && left <= 0 ? settlingDial(razing) : razing;
        }
      }
      break;
    }
  }
  return vm;
}

/**
 * The view model with its countdowns moved on by the seconds since the data they came from was fetched. Only a running upgrade
 * or raze, the estimated start of a waiting upgrade, the training order in progress and a feast tick; every other view model comes back as the same object, so the
 * caller keeps what it worked out from it (the rows).
 */
export function ageViewModel(vm: BuildingHudViewModel, since: { queue: number; training: number; feast: number }): BuildingHudViewModel {
  const left = (seconds: number, elapsed: number) => Math.max(0, seconds - elapsed);
  const d = vm.dial;
  const ticksDial = (d.kind === 'upgrading' || d.kind === 'razing') && d.secondsLeft !== undefined;
  const ticksStart = typeof vm.upgrade.startsInSeconds === 'number';
  if (!ticksDial && !ticksStart && !vm.training?.current && !vm.feast) return vm;
  const aged: BuildingHudViewModel = { ...vm };
  if (ticksStart) aged.upgrade = { ...vm.upgrade, startsInSeconds: left(vm.upgrade.startsInSeconds!, since.queue) };
  if (ticksDial) {
    const secondsLeft = left(d.secondsLeft!, since.queue);
    const next = { ...d, secondsLeft, progress: d.totalSeconds && d.totalSeconds > 0 ? clamp01(1 - secondsLeft / d.totalSeconds) : 0 };
    aged.dial = secondsLeft <= 0 ? settlingDial(next) : next;
  }
  if (vm.training?.current) {
    const current = vm.training.current;
    const secondsLeft = left(current.secondsLeft, since.training);
    aged.training = {
      ...vm.training,
      current: { ...current, secondsLeft, progress: current.totalSeconds > 0 ? clamp01(1 - secondsLeft / current.totalSeconds) : 1 },
    };
  }
  if (vm.feast) aged.feast = { ...vm.feast, secondsLeft: left(vm.feast.secondsLeft, since.feast) };
  return aged;
}

function standingViewModel(input: BuildingHudInput): BuildingHudViewModel {
  const { coord, type, level } = input;
  const maxLevel = maxLevelFor(type as BuildingKind);
  const isLonghouse = type === 'longhouse';
  const crown = false;
  const stats = buildingStatsFor(type as BuildingKind, level, input.onLake ?? false, input.radiusBoostPercent ?? 0);

  const vm: BuildingHudViewModel = {
    coord,
    type,
    level,
    maxLevel,
    dial: { kind: 'state', ring: 'ready' },
    upgrade: { state: 'ready', crown },
  };

  const production = productionOf(stats.output, input.worldSpeedFactor);
  if (production) vm.production = production;
  if (stats.output?.kind === 'storageCapacity') vm.storage = Math.round(scaleOutput(stats.output, input.worldSpeedFactor).amount);
  if (type === 'townsquare' && input.feast && input.feast.secondsLeft !== null) {
    vm.feast = { secondsLeft: input.feast.secondsLeft, total: input.feast.totalSeconds, renownGain: input.feast.renownGain };
  }
  if (isLonghouse && input.garrison?.some((g) => g.count > 0)) {
    vm.garrison = input.garrison.filter((g) => g.count > 0).map((g) => ({ unit: g.unit, count: g.count }));
  }

  const orders = (input.trainingQueue ?? []).filter((o) => sameHex(o, coord));
  const trains = stats.modifier?.kind === 'trainsLandTroops' || stats.modifier?.kind === 'trainsShips' || stats.modifier?.kind === 'trainsCivilians';
  if (trains || orders.length > 0) {
    const first = orders[0];
    vm.training = {
      slotsUsed: Math.min(orders.length, MAX_TRAINING_ORDERS_PER_BUILDING),
      slotsMax: MAX_TRAINING_ORDERS_PER_BUILDING,
      current:
        first && first.completesInSeconds !== null
          ? {
              unit: first.unit,
              count: first.count,
              secondsLeft: first.completesInSeconds,
              progress: first.totalSeconds > 0 ? clamp01(1 - first.completesInSeconds / first.totalSeconds) : 1,
              totalSeconds: first.totalSeconds,
            }
          : undefined,
    };
  }

  // A running upgrade of this building wins over every other state.
  const running = input.queue.find((o) => sameHex(o, coord) && (o.kind ?? 'build') === 'build' && o.state === 'building' && o.targetLevel > level);
  if (running) {
    const left = running.completesInSeconds ?? undefined;
    vm.upgrade = { state: 'upgrading', targetLevel: running.targetLevel, crown };
    const upgrading: BuildingHudViewModel['dial'] = {
      kind: 'upgrading',
      ring: 'upgrading',
      targetLevel: running.targetLevel,
      secondsLeft: left,
      totalSeconds: running.totalSeconds,
      progress: left !== undefined && running.totalSeconds > 0 ? clamp01(1 - left / running.totalSeconds) : 0,
    };
    vm.dial = left !== undefined && left <= 0 ? settlingDial(upgrading) : upgrading;
    return vm;
  }

  // An upgrade of this building waiting for slots: the marker is about that order, not the level after it.
  // A just-clicked order (not accepted yet) has no place in the server's queue: no estimate for it, and it delays nothing.
  const waiting = input.queue.find((o) => sameHex(o, coord) && (o.kind ?? 'build') === 'build' && o.state === 'waiting' && o.targetLevel > level);
  const accepted = input.queue.filter((o) => !isPendingOrder(o));
  if (waiting) {
    vm.upgrade = {
      state: 'queued',
      targetLevel: waiting.targetLevel,
      startsInSeconds: isPendingOrder(waiting) ? null : waitingOrderStartsInSeconds(accepted, input.construction.slots, input.construction.slotsUsed, waiting.id),
      crown,
    };
    vm.dial = { kind: 'state', ring: 'upgrading' };
    return vm;
  }

  // Max and the crown are about the level the building stands at: an order already waiting for the last level does not make it so.
  const verdict = upgradeVerdict({
    type,
    builtLevel: level,
    queue: input.queue,
    at: coord,
    definitions: input.definitions,
    longhouseLevel: input.longhouseLevel,
    builtLevels: input.builtLevels,
    storageCap: input.storageCap,
  });
  if (verdict.atMax) {
    vm.upgrade = { state: 'max', crown: isLonghouse };
    vm.dial = { kind: 'state', ring: 'max', progress: 1 };
    return vm;
  }
  if (verdict.maxed) {
    // Below the last level, yet there is nothing after the level an order already waits for: nothing more to queue.
    vm.upgrade = { state: 'queued', targetLevel: verdict.level, crown };
    vm.dial = { kind: 'state', ring: 'upgrading' };
    return vm;
  }

  const definition = verdict.definition;
  const blockers = verdict.blockers;
  const requirements: HudRequirement[] = [
    ...(blockers.longhouse !== undefined ? [{ kind: 'longhouse', level: blockers.longhouse } as const] : []),
    ...blockers.prerequisites.map((p) => ({ kind: 'building', type: p.type, level: p.level }) as const),
  ];
  const cost = verdict.cost;
  const hexBusy = input.queue.some((o) => sameHex(o, coord));
  const availability = computeAvailability({
    cost,
    available: input.available,
    slotsNeeded: slotsNeeded(definition, input.construction.slots),
    construction: input.construction,
    queue: input.queue,
    locked: requirements.length > 0,
    hexBusy,
    rates: input.rates,
    storageCap: input.storageCap,
    // The view model keeps the time for every account; `rowsFor` shows it to premium accounts only.
    premium: true,
  });
  const base = {
    targetLevel: verdict.nextLevel,
    crown,
    cost,
    buildSeconds: definition ? scaledBuildSeconds(definition.buildSeconds, input.wisdomFactor ?? 1, input.worldSpeedFactor) : undefined,
  };

  if (requirements.length > 0) {
    vm.upgrade = { ...base, state: blockers.longhouse !== undefined ? 'longhouse' : 'prereq', requirements };
  } else if (verdict.storageShort) {
    // The stores cannot hold the next level's price, so waiting would never get there.
    vm.upgrade = { ...base, state: 'storage' };
  } else if (Object.keys(availability.shortfall).length > 0) {
    const missing = RING_RESOURCE_KEYS.filter((key) => availability.shortfall[key] !== undefined).map((key) => ({
      resource: key,
      amount: availability.shortfall[key]!,
    }));
    vm.upgrade = { ...base, state: 'short', missing, affordableInSeconds: availability.resourcesReadyInSeconds };
  } else {
    // Affordable but maybe unable to start right now (slots busy, hex waits behind an order): still "ready" — it queues.
    vm.upgrade = { ...base, state: 'ready' };
  }
  vm.dial = { kind: 'state', ring: vm.upgrade.state === 'ready' ? 'ready' : 'blocked' };
  return vm;
}

/** The dial of an upgrade or raze whose time is up: nothing to show until the poll brings the new state. */
function settlingDial(d: BuildingHudViewModel['dial']): BuildingHudViewModel['dial'] {
  return { ...d, kind: 'settling', ring: 'none', secondsLeft: 0, progress: undefined };
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

// ---- rows -------------------------------------------------------------------------------------------------------------

export type HudRow =
  | {
      kind: 'upgrade';
      state: HudUpgradeState;
      crown: boolean;
      targetLevel?: number;
      /** The listed requirements; the rest is folded into `moreCount`. */
      requirements: HudRequirement[];
      moreCount: number;
      missing?: { resource: RingResourceKey; amount: number }[];
      /** Premium only: time until production covers the missing resources (null: never). */
      affordableInSeconds?: number | null;
      /** State 'queued' with a waiting order: estimated seconds until it starts (null: unknown). */
      startsInSeconds?: number | null;
      /** Free account short of resources: the dimmed premium marker instead of a time. */
      premiumHint: boolean;
      /**
       * The quick upgrade line of the hovered marker (`rowsFor`'s `quick`): `premium` + a ready upgrade shows the next level's
       * `cost` and `buildSeconds`; `locked` (a free account holding Shift) shows the premium line instead.
       */
      quick?: { mode: 'premium' | 'locked'; /** Shift is held: the title reads "Shift+click: upgrade to level n". */ shift: boolean; cost?: Readonly<Record<RingResourceKey, number>>; buildSeconds?: number };
    }
  | { kind: 'production'; production: { resource: RingResourceKey; perHour: number }[] }
  | { kind: 'storage'; capacity: number }
  | { kind: 'feast'; secondsLeft: number; total: number; renownGain: number }
  | { kind: 'garrison'; /** Two per line, two lines. */ entries: { unit: string; count: number }[] }
  | { kind: 'training'; slotsUsed: number; slotsMax: number; current?: NonNullable<BuildingHudViewModel['training']>['current'] }
  /** Mid's second row: the numbers side by side. */
  | {
      kind: 'compact';
      production?: { resource: RingResourceKey; perHour: number }[];
      storage?: number;
      feastSecondsLeft?: number;
      garrisonTotal?: number;
      queue?: { slotsUsed: number; slotsMax: number };
    };

/** How many requirement lines each tier lists before folding the rest into "+n more". */
function listRequirements(all: readonly HudRequirement[], tier: 'near' | 'mid'): { shown: HudRequirement[]; more: number } {
  if (tier === 'near') {
    if (all.length <= 3) return { shown: [...all], more: 0 };
    return { shown: all.slice(0, 2), more: all.length - 2 };
  }
  if (all.length <= 2) return { shown: [...all], more: 0 };
  return { shown: all.slice(0, 1), more: all.length - 1 };
}

function upgradeRow(vm: BuildingHudViewModel, tier: 'near' | 'mid', premium: boolean, quick: 'premium' | 'locked' | undefined, shift: boolean): HudRow {
  const u = vm.upgrade;
  const { shown, more } = listRequirements(u.requirements ?? [], tier);
  return {
    kind: 'upgrade',
    state: u.state,
    crown: u.crown,
    targetLevel: u.targetLevel,
    requirements: shown,
    moreCount: more,
    missing: u.missing,
    affordableInSeconds: u.state === 'short' && premium ? (u.affordableInSeconds ?? null) : undefined,
    startsInSeconds: u.state === 'queued' ? u.startsInSeconds : undefined,
    premiumHint: u.state === 'short' && !premium,
    quick:
      quick === 'locked'
        ? { mode: 'locked', shift: true }
        : quick === 'premium' && u.state === 'ready'
          ? { mode: 'premium', shift, cost: u.cost, buildSeconds: u.buildSeconds }
          : undefined,
  };
}

/**
 * The rows a marker shows at `tier` (none without a box: far, level and dial). Near takes up to three rows, mid two. `quick` is set
 * on the hovered marker while quick upgrade applies (`premium`), or while a free account holds Shift (`locked`).
 */
/**
 * The rows a marker's box shows at `tier`. `army`: an army stands on the hex, so its line takes the foot of the box (lib/hud/armyHud.ts):
 * mid then keeps only the compact numbers row (and a quick upgrade's line); near keeps its rows and BuildingHudBox drops those that
 * no longer fit the dial's height.
 */
export function rowsFor(
  vm: BuildingHudViewModel,
  tier: HudTier,
  opts: { premium: boolean; quick?: 'premium' | 'locked'; shift?: boolean; army?: boolean },
): HudRow[] {
  if (tier === 'far' || tier === 'level' || tier === 'dial') return [];
  const upgrade = upgradeRow(vm, tier, opts.premium, opts.quick, opts.shift ?? false);
  // The Longhouse with a garrison shows the garrison instead of its production.
  const showProduction = !vm.garrison;

  if (tier === 'mid') {
    const compact: HudRow = {
      kind: 'compact',
      production: showProduction ? vm.production : undefined,
      storage: showProduction ? vm.storage : undefined,
      feastSecondsLeft: vm.feast?.secondsLeft,
      garrisonTotal: vm.garrison?.reduce((sum, g) => sum + g.count, 0),
      queue: vm.training ? { slotsUsed: vm.training.slotsUsed, slotsMax: vm.training.slotsMax } : undefined,
    };
    const hasNumbers = compact.production || compact.storage !== undefined || compact.feastSecondsLeft !== undefined || compact.garrisonTotal !== undefined || compact.queue;
    // The quick upgrade's line (the hovered marker) stays: it is what the player is about to click.
    if (opts.army && !opts.quick) return hasNumbers ? [compact] : [];
    return hasNumbers ? [upgrade, compact] : [upgrade];
  }

  const rows: HudRow[] = [upgrade];
  if (vm.feast) rows.push({ kind: 'feast', ...vm.feast });
  else if (showProduction && vm.production) rows.push({ kind: 'production', production: vm.production });
  else if (showProduction && vm.storage !== undefined) rows.push({ kind: 'storage', capacity: vm.storage });
  if (vm.garrison) rows.push({ kind: 'garrison', entries: vm.garrison.slice(0, 4) });
  if (vm.training) rows.push({ kind: 'training', ...vm.training });
  return rows.slice(0, 3);
}

// ---- hand-over of the upgrade dial ------------------------------------------------------------------------------------

/** Walls (palisade pieces and gates) and level-0 sites get no marker; every other standing building, bridges included, does. */
export function hasHudMarker(b: { type: string; level: number }): boolean {
  return b.level >= 1 && !isWallBuilding(b.type);
}

/**
 * Hex keys (`q,r`) that have a HUD marker: a standing building of level 1 or more that is no wall. The marker's dial draws every
 * order state of its hex (running, queued, pending, refused, finishing, raze); a hex without one (a new build, a wall) shows its
 * construction dial as a dial-only marker of the layer.
 */
export function hudMarkerKeys(buildings: readonly { q: number; r: number; type: string; level: number }[]): Set<string> {
  const keys = new Set<string>();
  for (const b of buildings) if (hasHudMarker(b)) keys.add(`${b.q},${b.r}`);
  return keys;
}

// ---- structure of a marker's box ---------------------------------------------------------------------------------------

function quickSignature(quick: Extract<HudRow, { kind: 'upgrade' }>['quick']): string {
  if (!quick) return '-';
  return quick.mode === 'locked' ? 'locked' : `premium:${quick.shift ? 1 : 0}:${RING_RESOURCE_KEYS.filter((k) => quick.cost?.[k]).join('+')}:${quick.buildSeconds === undefined ? 0 : 1}`;
}

/**
 * What a box is made of, without the text that ticks: the same string = the same layout, so no resize. A countdown or a
 * resource amount changing is not a change; another row, another state chip, a training order starting is.
 */
export function rowsSignature(tier: HudTier, rows: readonly HudRow[]): string {
  const part = (row: HudRow): string => {
    switch (row.kind) {
      case 'upgrade':
        return `upgrade:${row.state}:${row.crown ? 1 : 0}:${row.requirements.length}:${row.moreCount}:${row.premiumHint ? 1 : 0}:${quickSignature(row.quick)}`;
      case 'production':
        return `production:${row.production.map((p) => p.resource).join('+')}`;
      case 'storage':
        return 'storage';
      case 'feast':
        return 'feast';
      case 'garrison':
        return `garrison:${row.entries.map((e) => e.unit).join('+')}`;
      case 'training':
        return `training:${row.slotsMax}:${row.current ? row.current.unit : '-'}`;
      case 'compact':
        return `compact:${row.production?.length ?? '-'}:${row.storage !== undefined ? 1 : 0}:${row.feastSecondsLeft !== undefined ? 1 : 0}:${row.garrisonTotal !== undefined ? 1 : 0}:${row.queue ? 1 : 0}`;
    }
  };
  return `${tier}|${rows.map(part).join('|')}`;
}
