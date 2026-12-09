// Issue #40 phase 2: pure helpers behind the dispatch/waypoint-editing flow
// (ArmyPanel.vue, stores/world.ts) — kept separate and dependency-free so
// they're unit-testable without mounting a component or a Pinia store, same
// reasoning as lib/units/trainingEconomy.ts.
import { hexDistance, type AxialCoord } from '../hex/coords';
import type {
  ArmyResponse,
  DispatchArmyRequest,
  DispatchFromSpot,
  FieldOrderRequest,
  HexPoint,
  MovementResponse,
  UnitDefinitionResponse,
} from '../../api/types';
import { i18n } from '../../i18n';
import { BEACH_CAMP_BUILD_SECONDS, CAMP_BUILDERS_PER_CAMP, campCostFor } from '../founding';
import { scaledBuildSeconds } from '../map/ringCatalogue';
import { isShoreBuildingHex, type TerrainLookup } from '../map/shoreline';

/**
 * Converts an ordered list of clicked hexes into the shape `DispatchArmyRequest`
 * wants: every hex but the last is an intermediate waypoint, the last is the
 * destination. Only meaningful for a `move` dispatch (the only mission this
 * phase's UI builds) — `waypoints`/`destination` are ignored by the backend
 * for attack/support/raid, whose destination is always the target
 * settlement's own hex.
 */
export function routeToWaypointsAndDestination(
  route: AxialCoord[],
): { waypoints: HexPoint[]; destination: HexPoint | undefined } {
  if (route.length === 0) return { waypoints: [], destination: undefined };
  const destination = route[route.length - 1];
  const waypoints = route.slice(0, -1).map((c) => ({ q: c.q, r: c.r }));
  return { waypoints, destination: { q: destination.q, r: destination.r } };
}

/** Shared body of the move-shaped dispatches: the last clicked hex is the destination, every hex before it a waypoint. */
function buildRouteDispatchRequest(
  mission: 'move' | 'found' | 'setupcamp',
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
): DispatchArmyRequest | null {
  if (from.length === 0 || route.length === 0) return null;

  const { waypoints, destination } = routeToWaypointsAndDestination(route);
  return {
    from,
    waypoints: waypoints.length > 0 ? waypoints : undefined,
    destination,
    provisions,
    mission,
  };
}

/** Builds a `move`-mission `DispatchArmyRequest` from the units grouped by spot, a clicked route, and provisions. */
export function buildMoveDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
): DispatchArmyRequest | null {
  return buildRouteDispatchRequest('move', from, route, provisions);
}

/**
 * Builds a `found`-mission `DispatchArmyRequest`: shaped exactly like a move (the route's last hex is where the
 * settlement is founded). The server checks the five settlers, renown and spacing.
 */
export function buildFoundDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
): DispatchArmyRequest | null {
  return buildRouteDispatchRequest('found', from, route, provisions);
}

/**
 * Builds a `setupcamp`-mission `DispatchArmyRequest`: move-shaped like a founding (the route's last hex is the camp's hex, the fleet's
 * route ends on it). The server checks the two camp builders, the site and the cost.
 */
export function buildCampDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
): DispatchArmyRequest | null {
  return buildRouteDispatchRequest('setupcamp', from, route, provisions);
}

/** Whether the clicked route's last hex is the destination: a move walks there, a founding settles there, a camp is set up there. */
export function isRouteDestination(mission: string | undefined, index: number, routeLength: number): boolean {
  return (mission === 'move' || mission === 'found' || mission === 'setupcamp') && index === routeLength - 1;
}

/**
 * Whether a dispatch draft has what its mission needs to aim at: a target settlement (attack/support), a camp (hunt),
 * or a plotted route (move/found — the last click is the destination).
 */
export function dispatchHasDestination(draft: {
  mission: string;
  targetSettlementId: string | null;
  targetCamp: AxialCoord | null;
  route: ReadonlyArray<AxialCoord>;
}): boolean {
  if (draft.mission === 'attack' || draft.mission === 'support') return !!draft.targetSettlementId;
  if (draft.mission === 'hunt') return !!draft.targetCamp;
  return draft.route.length > 0;
}


/**
 * Builds an `attack`-mission `DispatchArmyRequest` from the units grouped by spot, a
 * clicked route, and provisions. Unlike `buildMoveDispatchRequest`, the
 * clicked route is never split into "waypoints + final destination" — the
 * backend ignores `destination` for an attack dispatch and always resolves
 * it server-side to the target settlement's own hex (see
 * `ArmyService.DispatchAsync`), so every clicked hex here is just an
 * intermediate waypoint on the way to `targetSettlementId`.
 *
 * `targetBuildingCoord` (issue #40 phase 5): the coordinate of a building
 * within the target settlement the player would prefer any surviving
 * catapults hit on arrival — see `DispatchArmyRequest.targetBuildingCoord`'s
 * own comment. Omit (or pass `null`/`undefined`) for "no preference", the
 * same as never having picked one; `SiegeResolver` then falls back to a
 * seeded random pick server-side. A fleet must always name one (a building on
 * the target's shore; the server rejects the dispatch without it). Not validated here against the target's
 * actual layout — that can change before the army arrives — only forwarded
 * as-is.
 */
export function buildAttackDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
  targetSettlementId: string | null,
  targetBuildingCoord?: HexPoint | null,
): DispatchArmyRequest | null {
  if (from.length === 0 || !targetSettlementId) return null;

  const waypoints = route.map((c) => ({ q: c.q, r: c.r }));
  return {
    from,
    waypoints: waypoints.length > 0 ? waypoints : undefined,
    provisions,
    mission: 'attack',
    targetSettlementId,
    targetBuildingCoord: targetBuildingCoord ?? undefined,
  };
}

/**
 * Builds a `hunt`-mission `DispatchArmyRequest` against a wildlife camp: the camp's own hex is the
 * `destination` (the server walks to the nearest reachable neighbour when the hex itself is not
 * walkable) and `route` holds only intermediate waypoints. `null` without units or a camp target.
 * Land units only against land camps and ships only against a water camp (the whale road) is enforced by the UI
 * (`isHuntUnit`) and by the server (`HuntRequiresLandUnits` / `HuntRequiresFleet`).
 */
export function buildHuntDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
  targetCamp: AxialCoord | null,
): DispatchArmyRequest | null {
  if (from.length === 0 || !targetCamp) return null;

  const waypoints = route.map((c) => ({ q: c.q, r: c.r }));
  return {
    from,
    waypoints: waypoints.length > 0 ? waypoints : undefined,
    destination: { q: targetCamp.q, r: targetCamp.r },
    provisions,
    mission: 'hunt',
  };
}

/**
 * Whether a unit type may join a hunt: land units against a land camp; against a water camp (`atSea`, the whale road) the
 * ships, and any land unit as their passenger; against a sand camp (`onSand`, a haul-out) the land units and ships as their
 * carriers (the ships take no part in the fight, so a fleet needs land troops aboard: `fleetLacksLandTroops`).
 */
export function isHuntUnit(
  type: string,
  byType: Record<string, UnitDefinitionResponse>,
  atSea = false,
  onSand = false,
): boolean {
  const definition = byType[type];
  if (!definition) return false;
  return atSea || onSand ? true : definition.class !== 'ship';
}

/**
 * Whether the selection is a fleet with no land troops aboard — refused for a hunt at a sand camp (`HuntRequiresLandUnits`),
 * since the ships do not fight there. The slots the troops need are checked by `exceedsShipCapacity`.
 */
export function fleetLacksLandTroops(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): boolean {
  let hasShip = false;
  let hasPassenger = false;
  for (const [type, count] of Object.entries(unitCounts)) {
    const definition = byType[type];
    if (count <= 0 || !definition) continue;
    if (definition.class === 'ship') hasShip = true;
    else hasPassenger = true;
  }
  return hasShip && !hasPassenger;
}

/**
 * Whether ships could carry a dispatch the server refused for want of a land route: the mission is one a fleet can sail
 * (not a move, which a fleet ends on water, nor a hunt at a land camp other than sand, which takes no ships), the selection
 * has no ship, and the garrison it leaves from has one to add.
 */
export function shipsCouldCarry(
  mission: 'move' | 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp',
  campOnSand: boolean,
  unitCounts: Record<string, number>,
  garrison: ReadonlyArray<{ unit: string; count: number }>,
  byType: Record<string, UnitDefinitionResponse>,
): boolean {
  if (mission === 'move' || (mission === 'hunt' && !campOnSand)) return false;
  const isShip = (type: string) => byType[type]?.class === 'ship';
  if (Object.entries(unitCounts).some(([type, count]) => count > 0 && isShip(type))) return false;
  return garrison.some((g) => g.count > 0 && isShip(g.unit));
}

/** Whether a garrison holds any unit that may lead the hunt (`atSea`: a ship for a water camp, a land unit otherwise). */
export function garrisonCanHunt(
  garrison: ReadonlyArray<{ unit: string; count: number }>,
  byType: Record<string, UnitDefinitionResponse>,
  atSea: boolean,
): boolean {
  return garrison.some((g) => {
    if (g.count <= 0 || !isHuntUnit(g.unit, byType, atSea)) return false;
    return !atSea || byType[g.unit]?.class === 'ship';
  });
}

/** What a field order is for, beyond the route: the mission and its target, and which units leave. */
export interface FieldOrderOptions {
  mission?: 'move' | 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp';
  targetSettlementId?: string | null;
  targetBuildingCoord?: AxialCoord | null;
  /** The units that leave (a standing army splits); omitted or `null` sends the whole army. */
  units?: Record<string, number> | null;
}

/**
 * Builds a `FieldOrderRequest` from a clicked route (issue #156 phase 1) —
 * same split as `routeToWaypointsAndDestination` (last click is the
 * destination, everything before it a waypoint), but for an army already out
 * in the field rather than one being dispatched from a garrison. `null` when
 * the order is incomplete: a move or hunt always needs a destination (a hunt's
 * is the camp's hex), an attack or support a target settlement (its destination
 * is derived server-side, so the route holds only waypoints), and a `units`
 * selection that leaves nothing sends nothing.
 */
export function buildFieldOrderRequest(route: AxialCoord[], options: FieldOrderOptions = {}): FieldOrderRequest | null {
  const { mission, targetSettlementId, targetBuildingCoord, units } = options;
  const leaving = units
    ? Object.entries(units)
        .filter(([, count]) => count > 0)
        .map(([unit, count]) => ({ unit, count }))
    : undefined;
  if (leaving && leaving.length === 0) return null;

  if (mission === 'attack' || mission === 'support') {
    if (!targetSettlementId) return null;
    // A support names the host's garrison spot it joins (docs/design/garrison.md).
    if (mission === 'support' && !targetBuildingCoord) return null;
    const waypoints = route.map((c) => ({ q: c.q, r: c.r }));
    return {
      waypoints: waypoints.length > 0 ? waypoints : undefined,
      mission,
      targetSettlementId,
      targetBuildingCoord: targetBuildingCoord ? { q: targetBuildingCoord.q, r: targetBuildingCoord.r } : undefined,
      units: leaving,
    };
  }

  if (route.length === 0) return null;
  const { waypoints, destination } = routeToWaypointsAndDestination(route);
  const request: FieldOrderRequest = { waypoints: waypoints.length > 0 ? waypoints : undefined, destination: destination! };
  if (mission) request.mission = mission;
  if (leaving) request.units = leaving;
  return request;
}

/**
 * Whether an army can be given a field order at all (issue #156 phase 1) —
 * standing at its destination or still travelling outbound, on a `move` or
 * `found` mission (see `Army.PlanFieldOrder`'s remarks on why attack/support/
 * raid are out of scope: their destination is always a target settlement's
 * own hex, re-validated by dispatch-time-only checks a bare "new hex" order
 * can't safely reuse). Mirrors the backend's own `NoActiveJourney`/
 * `MissionNotFieldOrderable` rejections closely enough to greylist the button
 * before a doomed request is even sent, the same reasoning
 * `isUnitSelectableFor` applies to fleet/land mixing.
 */
export function canFieldOrderArmy(army: {
  atHome: boolean;
  supporting: boolean;
  mission: string;
  movement: { isReturning: boolean; isFleeing?: boolean; isStranded?: boolean } | null;
}): boolean {
  if (army.atHome || army.supporting) return false;
  // A fleeing or stranded army's mission is over: it takes orders like any army in the field, even on its way home.
  if (army.movement?.isFleeing || army.movement?.isStranded) return true;
  if (army.movement?.isReturning) return false;
  return army.mission === 'move' || army.mission === 'found';
}

/**
 * Whether an army can be halted (`docs/design/troop-movement-range.md` section 3a): on its way out and not arrived, on its way
 * home, fleeing after a lost field battle, or a group of a gathering that has not left home yet. Not standing on its
 * destination, stranded, supporting or at home. Mirrors the backend's `NothingToHalt` rejection (`Army.Halt`). A gathering group
 * that has not left home is on the move with a route of its own spot alone (`Army.Halt` checks `Path == [HomeSpot]`).
 */
export function canHaltArmy(
  army: Partial<ArmyGatheringFields> & {
    atHome: boolean;
    supporting: boolean;
    mission: string;
    movement: (ArmyTimingMovement & Pick<MovementResponse, 'path'> & { isFleeing?: boolean }) | null;
  },
  now: number,
): boolean {
  if (army.supporting || army.atHome) return false;
  const movement = army.movement;
  if (movement === null || movement.isStranded) return false;
  if (army.gatheringId && !movement.isReturning && movement.path.length === 1) return true;
  return isFieldOrderMidMarch({ movement }, now) || isArmyHeadingHome(army, now) || movement.isFleeing === true;
}

/** The most waypoints one order takes (`Army.MaxWaypoints` in the backend). */
export const MAX_WAYPOINTS = 5;
/** The most waypoints one order takes for a premium account (`Army.MaxWaypointsPremium` in the backend). */
export const MAX_WAYPOINTS_PREMIUM = 10;

export function maxWaypoints(isPremium: boolean): number {
  return isPremium ? MAX_WAYPOINTS_PREMIUM : MAX_WAYPOINTS;
}

/**
 * How many waypoints a plotted route sends: a route that ends on the destination (a move) holds one hex less than it has
 * clicks as waypoints, a route that only holds waypoints (attack, support, a dispatched hunt) sends all of them.
 */
export function routeWaypointCount(routeLength: number, routeEndsOnDestination: boolean): number {
  return Math.max(0, routeEndsOnDestination ? routeLength - 1 : routeLength);
}

/** Whether a route of this length, once one more hex is plotted, would carry more waypoints than the account's order takes. */
export function wouldExceedWaypointLimit(routeLength: number, routeEndsOnDestination: boolean, isPremium: boolean): boolean {
  return routeWaypointCount(routeLength + 1, routeEndsOnDestination) > maxWaypoints(isPremium);
}

/**
 * Whether a field-order-eligible army is still travelling to its current
 * destination (an "append goal" order) rather than already standing there
 * (a "move on" order) — mirrors the `arrived` check `Army.PlanFieldOrder`
 * makes server-side. `Army.PlanFieldOrder`'s own rule table has no free cell
 * for appending onto an in-progress leg: unlike a standing "move on" (free
 * with no extra waypoints), *any* mid-march field order costs premium, so
 * this is what `ArmyPanel.vue` greys its "Append goal" button on rather than
 * only learning about `FieldOrderRejection.PremiumRequired` after a click.
 */
export function isFieldOrderMidMarch(
  army: { movement: { isReturning: boolean; arrivesAt: string } | null },
  now: number,
): boolean {
  // A fleeing army on its way home is ordered like a standing one (a fresh leg from where it is), so it never counts as mid-march.
  return army.movement !== null && !army.movement.isReturning && Date.parse(army.movement.arrivesAt) > now;
}

/** The movement fields `isArmyHeadingHome`, `isArmyStanding` and `armyStatusLabel` read — all of them required in `MovementResponse`. */
type ArmyTimingMovement = Pick<MovementResponse, 'isReturning' | 'isStranded' | 'arrivesAt' | 'turnAroundAt'>;

/** The gathering fields of `ArmyResponse` that `isArmyWaitingToGather` reads. */
type ArmyGatheringFields = Pick<ArmyResponse, 'gatheringId' | 'gatherDepartsAt'>;

/**
 * Whether an army is a group of a gathering army (assembled from several garrison spots) that has reached the meeting hex and
 * waits there for the gathering to leave: outbound, arrived, not stranded, and `gatherDepartsAt` (the gathering's departure from
 * the meeting hex, `Gathering.DepartAt`) not passed yet. The backend keeps such a group standing past its own `turnAroundAt`
 * until then (`Army.SettleTo`), and it moves on to the target afterwards, it does not go home.
 */
export function isArmyWaitingToGather(
  army: ArmyGatheringFields & { movement: ArmyTimingMovement | null },
  now: number,
): boolean {
  const movement = army.movement;
  if (!army.gatheringId || !army.gatherDepartsAt) return false;
  if (movement === null || movement.isStranded || movement.isReturning) return false;
  return now >= Date.parse(movement.arrivesAt) && now <= Date.parse(army.gatherDepartsAt);
}

/**
 * Whether an army is on its way home: on the return leg, or past `turnAroundAt`, when the backend turns it home by itself
 * (`Army.SettleTo`) and the next refresh will report `isReturning`. A stranded army has no way home, and a group waiting
 * for its gathering does not turn around on its own.
 */
export function isArmyHeadingHome(
  army: Partial<ArmyGatheringFields> & { movement: ArmyTimingMovement | null },
  now: number,
): boolean {
  const movement = army.movement;
  if (movement === null || movement.isStranded) return false;
  if (isArmyWaitingToGather(army, now)) return false;
  return movement.isReturning || now >= Date.parse(movement.turnAroundAt);
}

/**
 * Whether an army is standing on its destination: outbound, arrived, not stranded and not yet heading home. A hunt army
 * never stands: it fights the camp on arrival. See `docs/design/troop-movement-range.md` section 2.
 */
export function isArmyStanding(
  army: Partial<ArmyGatheringFields> & { mission: string; movement: ArmyTimingMovement | null },
  now: number,
): boolean {
  const movement = army.movement;
  if (
    movement === null ||
    movement.isStranded ||
    army.mission === 'hunt' ||
    isArmyHeadingHome(army, now) ||
    isArmyWaitingToGather(army, now)
  ) {
    return false;
  }
  return !isFieldOrderMidMarch({ movement }, now);
}

/**
 * Whether a dispatch selection is a fleet: any ship among the selected units makes it one, and the land units selected
 * with it are its passengers (`ShipCargo` in the backend). `'land'` when only land units are selected, `'none'` when
 * nothing is selected yet.
 */
export type FleetSelectionKind = 'none' | 'fleet' | 'land';

export function classifyUnitSelection(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): FleetSelectionKind {
  let hasShip = false;
  let hasNonShip = false;
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    const definition = byType[type];
    if (!definition) continue;
    if (definition.class === 'ship') hasShip = true;
    else hasNonShip = true;
  }
  if (hasShip) return 'fleet';
  if (hasNonShip) return 'land';
  return 'none';
}

/** Whether an army of these stacks is a fleet (any ship: its land units are passengers), i.e. its marker is a ship. */
export function armyStacksAreFleet(
  stacks: ReadonlyArray<{ unit: string; count: number }>,
  byType: Record<string, UnitDefinitionResponse>,
): boolean {
  return classifyUnitSelection(Object.fromEntries(stacks.map((s) => [s.unit, s.count])), byType) === 'fleet';
}

/** How big an army is: its men (every unit that is not a ship; a unit type the catalogue does not know counts as one) and its ships. */
export function armyStacksSize(
  stacks: ReadonlyArray<{ unit: string; count: number }>,
  byType: Record<string, UnitDefinitionResponse>,
): { men: number; ships: number } {
  let men = 0;
  let ships = 0;
  for (const s of stacks) {
    if (s.count <= 0) continue;
    if (byType[s.unit]?.class === 'ship') ships += s.count;
    else men += s.count;
  }
  return { men, ships };
}

/**
 * The troop slots of a selection that includes ships: `needed` by the land units aboard against `offered` by the ships
 * (`ShipCargo.SlotsNeeded`/`SlotsOffered` in the backend). `null` when no ship is selected (a land army needs no slots).
 */
export function shipSlotUsage(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): { needed: number; offered: number } | null {
  let needed = 0;
  let offered = 0;
  let hasShip = false;
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    const definition = byType[type];
    if (!definition) continue;
    if (definition.class === 'ship') hasShip = true;
    needed += definition.cargoSlots * count;
    offered += definition.shipSlots * count;
  }
  return hasShip ? { needed, offered } : null;
}

/** Whether the land units selected need more slots than the selected ships offer — the backend refuses it (`InsufficientShipCapacity`). */
export function exceedsShipCapacity(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): boolean {
  const usage = shipSlotUsage(unitCounts, byType);
  return usage !== null && usage.needed > usage.offered;
}

/** The kinds of building a siege engine can damage — mirrors `SiegeTargets` (`UnitDefinition.SiegeTargets`) in the backend. */
export type SiegeTargetKind = 'walls' | 'towers' | 'buildings';

/**
 * Which kind of siege target a building type is — mirrors `SiegeResolver.KindOf`: wall hexes (palisade, gate), the tower, and
 * every other building (the Longhouse and bridges included).
 */
export function siegeTargetKindOf(buildingType: string): SiegeTargetKind {
  if (buildingType === 'palisade' || buildingType === 'palisadegate') return 'walls';
  if (buildingType === 'tower') return 'towers';
  return 'buildings';
}

/** The kinds of building the selected siege engines (units with siege targets, count above zero) can damage together. */
export function selectedSiegeTargets(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): Set<SiegeTargetKind> {
  const kinds = new Set<SiegeTargetKind>();
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    for (const kind of byType[type]?.siegeTargets ?? []) kinds.add(kind as SiegeTargetKind);
  }
  return kinds;
}

/**
 * True when `unitCounts` sends at least one siege engine (a catapult or a ram) — the gate `ArmyPanel.vue` uses to decide whether
 * the "preferred target building" picker is even worth showing (issue #40 phase 5): an attack without one does no siege damage
 * regardless of what's requested, per `SiegeResolver.Resolve`.
 */
export function hasSiegeEngineSelected(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): boolean {
  return selectedSiegeTargets(unitCounts, byType).size > 0;
}

/**
 * Whether the selected siege engines can damage a `buildingType` building: rams breach walls and towers, catapults the rest. Never a
 * beach camp — mirrors `SiegeResolver.CanDamage`: a camp falls only to an attack that leaves nobody in it, siege engines never take it down.
 */
export function canSiegeDamage(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
  buildingType: string,
): boolean {
  return buildingType !== 'beachcamp' && selectedSiegeTargets(unitCounts, byType).has(siegeTargetKindOf(buildingType));
}

/** Whether a unit type is a ram-like engine: one that can breach walls. */
export function breachesWalls(type: string, byType: Record<string, UnitDefinitionResponse>): boolean {
  return byType[type]?.siegeTargets?.includes('walls') ?? false;
}

/**
 * Whether the dispatch needs the player to name a building of the target settlement. A fleet attack is always sent at
 * one building on the target's shore (`'required'`); a land attack may name a building for its siege engines to hit
 * (`'optional'`, only worth offering when siege engines are along); everything else names none.
 */
export type TargetBuildingPickerMode = 'none' | 'optional' | 'required';

export function targetBuildingPickerMode(
  mission: string | undefined,
  hasTargetSettlement: boolean,
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
  selection: FleetSelectionKind,
): TargetBuildingPickerMode {
  if (mission !== 'attack' || !hasTargetSettlement) return 'none';
  if (selection === 'fleet') return 'required';
  return hasSiegeEngineSelected(unitCounts, byType) ? 'optional' : 'none';
}

/** The buildings a fleet can be sent at: only those on the target's shore (see `isShoreBuildingHex`). */
export function shoreBuildings<T extends { q: number; r: number }>(buildings: T[], terrain: TerrainLookup): T[] {
  return buildings.filter((b) => isShoreBuildingHex({ q: b.q, r: b.r }, terrain));
}

/**
 * Builds a `support`-mission `DispatchArmyRequest` — identical shape to
 * `buildAttackDispatchRequest` (a target settlement plus optional waypoints,
 * no split-off "destination" the way `move` gets), since both missions
 * resolve their real destination server-side to the target settlement's own
 * hex (see `ArmyService.DispatchAsync`). Kept as its own function rather than
 * reusing `buildAttackDispatchRequest` under the hood so each mission's
 * request-building stays a one-line, self-contained read at the call site —
 * mirrors why `buildAttackDispatchRequest` doesn't share `buildMoveDispatchRequest`. `targetBuildingCoord` is the host's garrison
 * spot (its longhouse, a tower or a dock) the army joins; the server refuses a support without one.
 */
export function buildSupportDispatchRequest(
  from: DispatchFromSpot[],
  route: AxialCoord[],
  provisions: number,
  targetSettlementId: string | null,
  targetBuildingCoord: HexPoint | null,
): DispatchArmyRequest | null {
  if (from.length === 0 || !targetSettlementId || !targetBuildingCoord) return null;

  const waypoints = route.map((c) => ({ q: c.q, r: c.r }));
  return {
    from,
    waypoints: waypoints.length > 0 ? waypoints : undefined,
    provisions,
    mission: 'support',
    targetSettlementId,
    targetBuildingCoord: { q: targetBuildingCoord.q, r: targetBuildingCoord.r },
  };
}

/**
 * The most food a dispatch can carry: capped by the units' combined
 * `foodCarryCapacity` (what they can physically carry) and by what the
 * settlement's own food stock can afford — mirrors the backend's
 * `ProvisionsExceedCarryCapacity`/`InsufficientResources` rejections, so the
 * default the dispatch UI proposes is (almost) never refused for either
 * reason on its own (the round-trip-upkeep check still runs server-side).
 */
export function maxAffordableProvisions(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
  foodStock: number,
): number {
  return Math.max(0, Math.min(foodCarryCapacity(unitCounts, byType), foodStock));
}

/** How much food the chosen units can carry together: the sum of their `foodCarryCapacity` (the backend's `ProvisionsExceedCarryCapacity` limit). */
export function foodCarryCapacity(unitCounts: Record<string, number>, byType: Record<string, UnitDefinitionResponse>): number {
  let capacity = 0;
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    const definition = byType[type];
    if (!definition) continue;
    capacity += definition.foodCarryCapacity * count;
  }
  return capacity;
}

/**
 * How much loot the chosen units can carry together — mirrors `BattleResolver.LootCapacity`: a fleet carries with its ships alone (the
 * troops aboard do not count), any other army with every unit's `carryCapacity`.
 */
export function lootCapacity(unitCounts: Record<string, number>, byType: Record<string, UnitDefinitionResponse>): number {
  const chosen = Object.entries(unitCounts)
    .filter(([type, count]) => count > 0 && byType[type])
    .map(([type, count]) => ({ definition: byType[type]!, count }));
  const ships = chosen.filter((c) => c.definition.class === 'ship');
  return (ships.length > 0 ? ships : chosen).reduce((sum, c) => sum + c.definition.carryCapacity * c.count, 0);
}

/** What stops a dispatch's camp materials from setting out: the realm can't pay them, or the army's loot capacity can't hold them. */
export type CampMaterialsBlock = 'resources' | 'capacity';

/**
 * The camp materials a dispatch takes along (one camp cost per full set of camp builders, `campCostFor`) and what blocks them, or
 * `null` when fewer than a full set of builders is chosen. `available` is what the realm has free to spend.
 */
export function campMaterialsFor(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
  available: { wood: number; stone: number; food: number; iron: number },
): { cost: ReturnType<typeof campCostFor>; block: CampMaterialsBlock | null } | null {
  const builders = unitCounts.campbuilder ?? 0;
  if (builders < CAMP_BUILDERS_PER_CAMP) return null;
  const cost = campCostFor(builders);
  if (available.wood < cost.wood || available.stone < cost.stone) return { cost, block: 'resources' };
  if (cost.wood + cost.stone + cost.food + cost.iron > lootCapacity(unitCounts, byType)) return { cost, block: 'capacity' };
  return { cost, block: null };
}

/**
 * Hexes/hour a dispatch would travel at — mirrors `ShipCargo.Pace` (`Army.TotalSpeed`): the slowest selected unit type sets
 * the pace (a catapult army crawls at catapult speed); a fleet moves at its slowest ship and its passengers do not slow it.
 * `0` for an empty selection.
 */
export function totalSpeed(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): number {
  const selected = Object.entries(unitCounts)
    .filter(([type, count]) => count > 0 && byType[type])
    .map(([type]) => byType[type]);
  const ships = selected.filter((d) => d.class === 'ship');
  const pacing = ships.length > 0 ? ships : selected;
  return pacing.length === 0 ? 0 : Math.min(...pacing.map((d) => d.speed));
}

/** Total upkeep/hour for a chosen unit-count map, for an at-a-glance "this costs N food/h" line. */
export function totalUpkeepPerHour(
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): number {
  let total = 0;
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    const definition = byType[type];
    if (!definition) continue;
    total += definition.upkeepPerHour * count;
  }
  return total;
}

/** `"2h 14m"` / `"14m 6s"` / `"6s"` / `"Arriving"` for a countdown to an ISO timestamp, as of `now` (ms epoch). */
export function formatEta(targetIso: string, now: number): string {
  const totalSeconds = Math.round((new Date(targetIso).getTime() - now) / 1000);
  if (totalSeconds <= 0) return i18n.global.t('hud.armyStatus.arriving');
  return formatDurationShort(totalSeconds);
}

/** A span of seconds as "2h 40m", "5m 12s" or "9s": the countdown style of the army rows. */
export function formatDurationShort(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * When a beach camp army's camp is up (ms epoch): the army's arrival plus the build time at the world's speed — `null` unless it is a
 * `setupcamp` army standing on its site (arrived and not recalled). Mirrors `Army.PlanCampBuild`.
 */
export function campReadyAtMs(
  army: { mission: string; movement: { isReturning: boolean; arrivesAt: string } | null },
  now: number,
  worldSpeedFactor: number,
): number | null {
  const movement = army.movement;
  if (army.mission !== 'setupcamp' || !movement || movement.isReturning) return null;
  const arrivedAt = Date.parse(movement.arrivesAt);
  if (!(now >= arrivedAt)) return null;
  return arrivedAt + scaledBuildSeconds(BEACH_CAMP_BUILD_SECONDS, 1, worldSpeedFactor) * 1000;
}

/**
 * A short status label for an army row — mirrors the backend's own
 * mutually-exclusive location states (`AtHome`/`Supporting`/`InTransit`,
 * with `Movement.IsReturning` distinguishing outbound from the trip home).
 *
 * `targetSettlementName` (issue #40 phase 4): when a Support army has
 * arrived (`supporting: true`), the row should read "Supporting <name>"
 * rather than the bare "Supporting" — the whole point of the owner's
 * "armies abroad" view is knowing *where* each army sits. Pass the name
 * resolved from `army.targetSettlementId` (e.g. via `WorldModel.getSettlement`)
 * when it's known; omit it (or pass `null`, e.g. before the world-settlements
 * list has loaded that settlement) to fall back to the bare label rather than
 * showing a misleading placeholder.
 */
export function armyStatusLabel(
  army: {
    atHome: boolean;
    supporting: boolean;
    position: HexPoint;
    movement: (ArmyTimingMovement & Pick<MovementResponse, 'isFleeing'>) | null;
    mission: string;
    gatheringId?: string | null;
    gatherDepartsAt?: string | null;
  },
  now: number,
  targetSettlementName?: string | null,
): string {
  if (army.atHome) return i18n.global.t('hud.armyStatus.atHome');
  if (army.movement?.isStranded) return i18n.global.t('hud.armyStatus.cannotGetHome');
  // Fleeing after a lost field battle: on its way home, but not by the player's order.
  if (army.movement?.isFleeing) return i18n.global.t('hud.armyStatus.fleeing');
  if (army.supporting) {
    return targetSettlementName
      ? i18n.global.t('hud.armyStatus.supportingNamed', { name: targetSettlementName })
      : i18n.global.t('hud.armyStatus.supporting');
  }
  if (isArmyWaitingToGather(army, now)) {
    return i18n.global.t('hud.armyStatus.waitingToGather', { q: army.position.q, r: army.position.r });
  }
  if (isArmyHeadingHome(army, now)) return i18n.global.t('hud.armyStatus.returning');
  if (isArmyStanding(army, now)) {
    return i18n.global.t('hud.armyStatus.standingAt', { q: army.position.q, r: army.position.r });
  }
  if (army.mission === 'hunt') return i18n.global.t('hud.armyStatus.hunting');
  return i18n.global.t('hud.armyStatus.inTransit');
}

/**
 * The hex a land army leaves from and returns to: the building that trained its slowest unit type
 * (ties: the unit type listed first in the catalogue, which `/api/v1/units` serves in backend
 * `UnitType` enum order), the one nearest `centre` when there are several (ties by Q, then R), and
 * the centre when that building is gone or nothing is selected. Mirrors `Army.TrainingSite`.
 */
export function trainingSite(
  centre: AxialCoord,
  buildings: ReadonlyArray<{ q: number; r: number; type: string }>,
  unitCounts: Record<string, number>,
  byType: Record<string, UnitDefinitionResponse>,
): AxialCoord {
  const order = Object.keys(byType);
  let slowest: UnitDefinitionResponse | null = null;
  for (const [type, count] of Object.entries(unitCounts)) {
    if (count <= 0) continue;
    const definition = byType[type];
    if (!definition) continue;
    if (
      slowest === null ||
      definition.speed < slowest.speed ||
      (definition.speed === slowest.speed && order.indexOf(type) < order.indexOf(slowest.type))
    ) {
      slowest = definition;
    }
  }
  if (!slowest) return centre;

  const required = slowest.requiredBuildingType;
  const candidates = buildings
    .filter((b) => b.type === required)
    .sort((a, b) => hexDistance(a, centre) - hexDistance(b, centre) || a.q - b.q || a.r - b.r);
  return candidates.length > 0 ? { q: candidates[0].q, r: candidates[0].r } : centre;
}

/**
 * The hex a dispatch draft is aimed at, which decides the spots its units leave from (nearest first): the last clicked hex of a
 * move or founding, the camp of a hunt, the target settlement's hex (or its named garrison spot) of an attack or support.
 * `null` while the draft has no target yet.
 */
export function dispatchTargetCoord(
  draft: {
    mission: string;
    targetSettlementId: string | null;
    targetCamp: AxialCoord | null;
    targetBuildingCoord: AxialCoord | null;
    route: ReadonlyArray<AxialCoord>;
  },
  settlementCoord: (settlementId: string) => AxialCoord | undefined,
): AxialCoord | null {
  if (draft.mission === 'attack' || draft.mission === 'support') {
    if (draft.mission === 'support' && draft.targetBuildingCoord) return draft.targetBuildingCoord;
    return draft.targetSettlementId ? settlementCoord(draft.targetSettlementId) ?? null : null;
  }
  if (draft.mission === 'hunt') return draft.targetCamp;
  return draft.route.length > 0 ? draft.route[draft.route.length - 1] : null;
}
