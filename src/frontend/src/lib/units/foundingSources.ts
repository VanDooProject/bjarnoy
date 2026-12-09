// Who can found a settlement or set up a beach camp at a hex: the one rule behind the ring's "Send settlers" / "Land here" / "Set up
// camp" bubbles (locked or not), the source picker's rows for those missions and the store's choice between a direct start and the
// picker. A source is the garrison of one of the player's realms or an army of theirs out in the field. Pure and without a route
// search, so opening a ring costs nothing; whether the way there is walkable is the picker's own verdict (`fieldOrderFeasibility`).
import type { AxialCoord } from '../hex/coords';
import type { ArmyResponse, ResourceLine, UnitDefinitionResponse } from '../../api/types';
import { BEACH_CAMP_COST, CAMP_BUILDERS_PER_CAMP, SETTLERS_PER_FOUNDING, campLock, type CampLock } from '../founding';
import { canFieldOrderArmy, isFieldOrderMidMarch, lootCapacity } from './armyDispatch';
import type { SendRealm } from './sendSources';

export type FoundingMission = 'found' | 'setupcamp';

/** Why a source cannot found / set up a camp (a sub-set of the picker's `SourceBlock`). */
export type FoundingBlock = 'needsSettlers' | 'needsBuilders' | 'needsCampCost' | 'needsCampCarry' | 'needsHome';

type Stacks = ReadonlyArray<{ unit: string; count: number }>;

export function isFoundingMission(mission: string | undefined): mission is FoundingMission {
  return mission === 'found' || mission === 'setupcamp';
}

/** The unit a founding mission is about and how many of it have to leave together. */
const REQUIRED: Record<FoundingMission, { unit: string; min: number }> = {
  found: { unit: 'settler', min: SETTLERS_PER_FOUNDING },
  setupcamp: { unit: 'campbuilder', min: CAMP_BUILDERS_PER_CAMP },
};

/** The unit a founding mission is about (settlers for a founding, camp builders for a camp), or `null` for any other mission. */
export function foundersUnit(mission: string | undefined): string | null {
  return isFoundingMission(mission) ? REQUIRED[mission].unit : null;
}

/** The fewest of `unit` that can leave on `mission` (settlers for a founding, camp builders for a camp), else 0. */
export function minLeaving(mission: string | undefined, unit: string): number {
  return isFoundingMission(mission) && REQUIRED[mission].unit === unit ? REQUIRED[mission].min : 0;
}

export function countOf(stacks: Stacks, unit: string): number {
  return stacks.reduce((sum, s) => (s.unit === unit ? sum + Math.max(0, s.count) : sum), 0);
}

/** Whether `loot` holds one camp cost (a camp builders' army carries it from home; plunder can take it away). */
export function lootHoldsCampCost(loot: Partial<ResourceLine> | undefined | null): boolean {
  return (loot?.wood ?? 0) >= BEACH_CAMP_COST.wood && (loot?.stone ?? 0) >= BEACH_CAMP_COST.stone;
}

/**
 * What keeps a realm's garrison from founding / setting up a camp, or `null`. A camp also needs its cost in the realm's free stock
 * and the camp builders themselves able to carry it (the smallest camp party is the builders alone; ships can only add to that
 * on land, and a fleet's own carrying is checked when the units are picked).
 */
export function homeFoundingBlock(
  mission: FoundingMission,
  garrison: Stacks,
  available: ResourceLine,
  byType: Record<string, UnitDefinitionResponse>,
): FoundingBlock | null {
  const have = countOf(garrison, REQUIRED[mission].unit);
  if (have < REQUIRED[mission].min) return mission === 'found' ? 'needsSettlers' : 'needsBuilders';
  if (mission === 'setupcamp' && campLock(have, available)) return 'needsCampCost';
  if (mission === 'setupcamp') {
    const cost = BEACH_CAMP_COST.wood + BEACH_CAMP_COST.stone + BEACH_CAMP_COST.food + BEACH_CAMP_COST.iron;
    if (lootCapacity({ [REQUIRED.setupcamp.unit]: REQUIRED.setupcamp.min }, byType) < cost) return 'needsCampCarry';
  }
  return null;
}

/** What keeps a field army from founding / setting up a camp, or `null`. A camp needs one cost in the army's loot. */
export function armyFoundingBlock(
  mission: FoundingMission,
  army: Pick<ArmyResponse, 'stacks' | 'loot' | 'settlementId'>,
): FoundingBlock | null {
  // An army that lost its home (its beach camp fell) cannot found or set up a camp: the server refuses it (`FoundingRequiresHome`,
  // `CampRequiresHome`).
  if (army.settlementId === null) return 'needsHome';
  if (countOf(army.stacks, REQUIRED[mission].unit) < REQUIRED[mission].min) return mission === 'found' ? 'needsSettlers' : 'needsBuilders';
  if (mission === 'setupcamp' && !lootHoldsCampCost(army.loot)) return 'needsCampCost';
  return null;
}

/** An army out in the field that takes a field order and holds what `mission` needs. Standing or marching, reachable or not. */
export function armyCanFoundOrCamp(mission: FoundingMission, army: ArmyResponse): boolean {
  return !army.atHome && canFieldOrderArmy(army) && armyFoundingBlock(mission, army) === null;
}

/**
 * The missions a field army's order can take, the plain move first: a Settle tab when it holds the settlers to found and a Set up camp
 * tab when it holds the builders and a camp cost in its loot. Only the move when it can do neither (no tabs to show then).
 */
export function fieldOrderMissionOptions(army: ArmyResponse): Array<'move' | FoundingMission> {
  const options: Array<'move' | FoundingMission> = ['move'];
  for (const mission of ['found', 'setupcamp'] as const) if (armyCanFoundOrCamp(mission, army)) options.push(mission);
  return options;
}

export interface FoundingSourceRef {
  /** `homeSourceId(realmId)` for a garrison, else the army's id. */
  kind: 'home' | 'field';
  realmId: string;
  armyId: string | null;
}

/** Every source that holds what `mission` needs, the open realm's first. No route search: the picker's rows say what can get there. */
export function foundingSources(
  mission: FoundingMission,
  realms: ReadonlyArray<SendRealm>,
  byType: Record<string, UnitDefinitionResponse>,
): FoundingSourceRef[] {
  const found: FoundingSourceRef[] = [];
  for (const realm of realms) {
    if (homeFoundingBlock(mission, realm.garrison, realm.available, byType) === null) found.push({ kind: 'home', realmId: realm.realmId, armyId: null });
    for (const army of realm.armies) {
      if (armyCanFoundOrCamp(mission, army)) found.push({ kind: 'field', realmId: realm.realmId, armyId: army.id });
    }
  }
  return found;
}

/** The hex an army stands on, or will once it arrives. */
export function armyStandingHex(army: Pick<ArmyResponse, 'position' | 'movement'>): AxialCoord {
  return army.movement && army.movement.path.length > 0 ? army.movement.path[army.movement.path.length - 1]! : army.position;
}

/** The own armies standing (arrived, not marching) on `coord` that can found / set up a camp there; these take the hex over the other sources. */
export function foundingArmiesStandingAt(
  mission: FoundingMission,
  realms: ReadonlyArray<SendRealm>,
  coord: AxialCoord,
  now: number,
): ArmyResponse[] {
  const here: ArmyResponse[] = [];
  const seen = new Set<string>();
  for (const realm of realms) {
    for (const army of realm.armies) {
      if (seen.has(army.id)) continue;
      seen.add(army.id);
      if (!armyCanFoundOrCamp(mission, army) || isFieldOrderMidMarch(army, now)) continue;
      const at = armyStandingHex(army);
      if (at.q === coord.q && at.r === coord.r) here.push(army);
    }
  }
  return here;
}

/** The settler count the founding bubble's lock reads: a full convoy when any source holds one, else what the open realm has. */
export function settlersForFoundingLock(realms: ReadonlyArray<SendRealm>, byType: Record<string, UnitDefinitionResponse>): number {
  if (foundingSources('found', realms, byType).length > 0) return SETTLERS_PER_FOUNDING;
  return countOf(realms.find((r) => r.current)?.garrison ?? [], 'settler');
}

/** The camp bubble's lock: none while any source can set one up, else the open realm's own shortfall. */
export function campLockAcross(realms: ReadonlyArray<SendRealm>, byType: Record<string, UnitDefinitionResponse>): CampLock | null {
  if (foundingSources('setupcamp', realms, byType).length > 0) return null;
  const open = realms.find((r) => r.current);
  return campLock(countOf(open?.garrison ?? [], 'campbuilder'), open?.available ?? { wood: 0, stone: 0, food: 0, iron: 0 });
}
