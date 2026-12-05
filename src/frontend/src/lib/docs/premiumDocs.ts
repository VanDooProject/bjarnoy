// What the Premium docs page (/docs/premium) shows: the numbers it names and the demo data its illustrations are fed with.
// The illustrations are the game's own components; everything they need beyond a prop is built here from pure functions, so
// nothing on the page reads or writes the player's real game state.
import type { LonghouseMember, PickerIsland, PickerRealmInput, RealmStatus } from '../hud/realmPicker';
import { groupRealmsByIsland } from '../hud/realmPicker';
import type { ArmyResponse, BattleReportAttackerLine, BattleReportDefenderLine, QuestResponse } from '../../api/types';
import type { BuildingHudViewModel } from '../hud/buildingHud';
import type { RingCost } from '../map/ringAvailability';
import { MAX_WAYPOINTS, MAX_WAYPOINTS_PREMIUM } from '../units/armyDispatch';
import type { BattleReportCardData } from '../../components/battle/BattleReportCard.vue';

/** Days of Premium the register quest pays (`Quests.RegisterPremiumDays` in the backend). */
export const REGISTER_PREMIUM_DAYS = 14;
/**
 * The fewest orders that can wait behind busy construction slots with Premium (`Settlement.MinWaitingOrders` in the backend). The
 * queue holds as many as the settlement has slots, at least this many (`Settlement.MaxWaitingOrders = max(MinWaitingOrders, ConstructionSlots)`).
 * The demo settlement has two slots, so its queue holds exactly this many.
 */
export const BUILD_QUEUE_MIN_WAITING = 3;
/** Closed weeks a premium account can step back through on a weekly board (`LeaderboardService.PremiumHistoryWindows`). */
export const LEADERBOARD_HISTORY_WEEKS = 4;
/** Waypoints an order takes for a free and for a premium account. */
export const ARMY_WAYPOINTS = { free: MAX_WAYPOINTS, premium: MAX_WAYPOINTS_PREMIUM } as const;

/** The register quest as the server sends it once the account is registered: ready to claim, paying Premium instead of resources. */
export function demoRegisterQuest(): QuestResponse {
  return { id: 'register', completed: true, claimed: false, reward: { wood: 0, stone: 0, food: 0, iron: 0 }, premiumDays: REGISTER_PREMIUM_DAYS };
}

/** A Lumberjack of level 3 short of the wood for level 4 (`short`), or with the next level paid for (`ready`): what its box on the map shows. */
export function demoHudViewModel(state: 'short' | 'ready', cost: RingCost, buildSeconds: number, shortWood: number, woodPerHour: number): BuildingHudViewModel {
  const full = { wood: cost.wood ?? 0, stone: cost.stone ?? 0, food: cost.food ?? 0, iron: cost.iron ?? 0 };
  return {
    coord: { q: 0, r: 0 },
    type: 'lumberjack',
    level: 3,
    maxLevel: 25,
    dial: { kind: 'state', ring: state === 'ready' ? 'ready' : 'blocked' },
    upgrade:
      state === 'short'
        ? { state: 'short', missing: [{ resource: 'wood', amount: shortWood }], affordableInSeconds: Math.ceil((shortWood / woodPerHour) * 3600), targetLevel: 4, crown: false }
        : { state: 'ready', targetLevel: 4, crown: false, cost: full, buildSeconds },
    production: [{ resource: 'wood', perHour: woodPerHour }],
  };
}

/** An army on its way out, one hour into a ten hour trip: still marching, so redirecting it is a Premium order. */
export function demoMarchingArmy(now: number): ArmyResponse {
  const H = 3600 * 1000;
  const at = (hours: number) => new Date(now + hours * H).toISOString();
  return {
    id: 'demo-army',
    settlementId: 'demo-settlement',
    mission: 'move',
    targetSettlementId: null,
    atHome: false,
    supporting: false,
    position: { q: 2, r: 1 },
    provisions: 520,
    totalSpeed: 4,
    totalUpkeepPerHour: 48,
    visionRadius: 2,
    stacks: [
      { unit: 'spearman', count: 40 },
      { unit: 'axeman', count: 20 },
    ],
    movement: {
      departedAt: at(-1),
      path: [{ q: 0, r: 0 }, { q: 6, r: 2 }],
      cumulativeHours: [0, 3],
      edgeHours: [0, 3],
      arrivesAt: at(2),
      returnPath: [{ q: 6, r: 2 }, { q: 0, r: 0 }],
      returnCumulativeHours: [0, 3],
      returnEdgeHours: [0, 3],
      turnAroundAt: at(7),
      returnArrivesAt: at(10),
      isReturning: false,
      isStranded: false,
      isFleeing: false,
    },
    starvesAt: null,
  };
}

/** A plausible simulated attack of axemen on a spearmen defence, in the shape the simulator returns (no siege, no ships). */
export function demoBattleReport(): BattleReportCardData {
  const attackerLines: BattleReportAttackerLine[] = [
    { unit: 'axeman', sent: 60, lost: 18, survived: 42, volleyLost: 0 },
    { unit: 'bowman', sent: 20, lost: 3, survived: 17, volleyLost: 0 },
  ];
  const defenderLines: BattleReportDefenderLine[] = [{ unit: 'spearman', lost: 45, survived: 0, volleyLost: 0 }];
  return {
    mission: 'attack',
    winner: 'attacker',
    attackPower: 1480,
    defensePower: 820,
    attackerVolleyPower: 90,
    defenderVolleyPower: 0,
    lootTaken: { wood: 0, stone: 0, food: 0, iron: 0 },
    attackerLines,
    defenderLines,
    siege: null,
  };
}

/** The start instants of the closed weeks a premium account can step back through, newest first, counted back from `now`. */
export function demoClosedWeekStarts(now: number, weeks = LEADERBOARD_HISTORY_WEEKS): string[] {
  const week = 7 * 24 * 3600 * 1000;
  return Array.from({ length: weeks }, (_, i) => new Date(now - (i + 1) * week).toISOString());
}

/**
 * The realm picker's data for a player with three realms on two islands, the open one first: what the picker's components take as
 * props. Realm two has an empty build queue (the extended view's gold dot). `statuses` is what the extended view reads; the plain
 * list ignores it.
 */
export function demoRealmPicker(): {
  islands: PickerIsland[];
  statuses: Map<string, RealmStatus>;
  longhouses: (realmId: string) => LonghouseMember[];
} {
  const realms: PickerRealmInput[] = [
    { id: 'realm-1', name: 'Hafrsvik', isBeachCamp: false, islandId: 'island-1', q: 0, r: 0 },
    { id: 'realm-2', name: 'Eikheim', isBeachCamp: false, islandId: 'island-1', q: 9, r: 3 },
    { id: 'realm-3', name: 'Vindfjord', isBeachCamp: false, islandId: 'island-2', q: 40, r: -6 },
  ];
  const islands = groupRealmsByIsland(
    realms,
    [
      { id: 'island-1', name: 'Brandskar' },
      { id: 'island-2', name: 'Skarnes' },
    ],
    'realm-1',
  );
  const statuses = new Map<string, RealmStatus>([
    ['realm-1', { building: { building: 'longhouse', targetLevel: 6, remainingSeconds: 42 * 60 }, queueEmpty: false, armiesOut: 1, garrison: 35 }],
    ['realm-2', { building: null, queueEmpty: true, armiesOut: 0, garrison: 12 }],
    ['realm-3', { building: { building: 'lumberjack', targetLevel: 5, remainingSeconds: 13 * 60 }, queueEmpty: false, armiesOut: 0, garrison: 0 }],
  ]);
  const members: Record<string, LonghouseMember[]> = {
    'realm-1': [
      { id: 's-1', name: 'Hafrsvik', level: 6 },
      { id: 's-4', name: 'Nordvik', level: 3 },
    ],
    'realm-2': [{ id: 's-2', name: 'Eikheim', level: 4 }],
    'realm-3': [{ id: 's-3', name: 'Vindfjord', level: 2 }],
  };
  return { islands, statuses, longhouses: (realmId) => members[realmId] ?? [] };
}
