import type { ForeignArmyResponse } from '../../api/types';
import { routeProgressAt } from '../units/armyProgress';
import type { ArmyOverlayMarker, ArmyOverlayMovement } from './HexMapRenderer';
import { relationColor } from './realmColours';

/**
 * Issue #94: hands the renderer the whole frozen leg, not a position — it interpolates along it every frame (see HexMapRenderer's
 * `resolveArmyPoint`). `path` is always the *active* leg, outbound or return (the backend rebuilds Movement on turn-around), so there is
 * no leg-picking to do here. One mapping for own armies (`MovementResponse`) and the visible stretch of a foreign one (`ForeignMovementResponse`).
 */
export function armyOverlayMovement(m: {
  path: { q: number; r: number }[];
  cumulativeHours?: number[];
  edgeHours?: number[];
  departedAt: string;
  arrivesAt: string;
}): ArmyOverlayMovement {
  return {
    path: m.path.map((p) => ({ q: p.q, r: p.r })),
    cumulativeHours: m.cumulativeHours ?? [],
    edgeHours: m.edgeHours ?? [],
    departedAtMs: Date.parse(m.departedAt),
    arrivesAtMs: Date.parse(m.arrivesAt),
  };
}

/**
 * The marker of another player's army marching inside our sight (docs/design/map-fog-v2.md §1g): in its owner's realm colour (own, guild,
 * treaty or rival, like the realm borders, from the relation the server sends: an army without a home wears it too), never selected, and
 * flagged `foreign`. A rival's army lifts none of our fog; a guildmate's (the server sends a `visionRadius` only for those, §1a) does, live,
 * like our own (`sharesVision`).
 */
export function foreignArmyMarker(army: ForeignArmyResponse): ArmyOverlayMarker {
  return {
    id: army.id,
    position: army.position,
    selected: false,
    returning: false,
    isFleet: army.isFleet,
    stacks: army.stacks,
    // Only a guildmate's army carries a radius; for any other foreign army it is never read.
    visionRadius: army.visionRadius ?? 0,
    sharesVision: army.visionRadius != null,
    movement: armyOverlayMovement(army.movement),
    foreign: true,
    color: relationColor(army.relation),
  };
}

/**
 * A fleet on its way to set up a beach camp stops one hex short: the route's last hex is the camp's sand hex, the ships wait on the
 * water hex before it. The same leg with its last hex dropped; the fleet reaches the water hex at the schedule's own time for it
 * (a sand hex costs a fleet 2, so that is earlier than the leg's arrival). A leg of one hex or none is left as it is.
 */
export function campFleetMovement(movement: ArmyOverlayMovement): ArmyOverlayMovement {
  const n = movement.path.length;
  if (n < 2) return movement;
  const hours =
    movement.cumulativeHours.length === n && movement.cumulativeHours[0] === 0 && movement.cumulativeHours[n - 1] > 0
      ? movement.cumulativeHours
      : movement.path.map((_, i) => i);
  const fraction = hours[n - 2] / hours[n - 1];
  return {
    path: movement.path.slice(0, n - 1),
    cumulativeHours: hours.slice(0, n - 1),
    edgeHours: movement.edgeHours.length === n ? movement.edgeHours.slice(0, n - 1) : [],
    departedAtMs: movement.departedAtMs,
    arrivesAtMs: movement.departedAtMs + fraction * (movement.arrivesAtMs - movement.departedAtMs),
  };
}

/** Marker id of the land troops that stand on the camp hex while the fleet of the same army waits out on the water. */
export const campLandMarkerId = (armyId: string): string => `${armyId}:camp-land`;

/** Whether marker `id` is such a second, land marker (`campLandMarkerId`): the army itself is its fleet's marker. */
export const isCampLandMarkerId = (id: string): boolean => id.endsWith(':camp-land');

/**
 * The one place an own army becomes map marker(s) for a beach camp army (`setupcamp`). A land army stands on the camp hex as any army
 * does. A fleet (ships carrying the builders and troops) is drawn on the route's second-to-last hex, the water next to the camp
 * (`campFleetMovement`); once it has arrived and the camp is being built, the troops on board stand on the camp hex as a second,
 * land marker (`campLandMarkerId`, not tappable) next to it. Any other army, or one that was recalled, is `marker` as it is.
 */
export function campArmyMarkers(
  marker: ArmyOverlayMarker,
  army: { mission: string; movement: { isReturning: boolean; arrivesAt: string; path: { q: number; r: number }[] } | null },
  now: number,
): ArmyOverlayMarker[] {
  const movement = army.movement;
  if (army.mission !== 'setupcamp' || !marker.isFleet || !marker.movement || !movement || movement.isReturning) return [marker];
  const path = movement.path;
  const fleet: ArmyOverlayMarker = { ...marker, movement: campFleetMovement(marker.movement) };
  if (path.length >= 2) fleet.position = { q: path[path.length - 2].q, r: path[path.length - 2].r };
  if (!(now >= Date.parse(movement.arrivesAt)) || path.length === 0) return [fleet];
  const site = path[path.length - 1];
  const land: ArmyOverlayMarker = {
    ...marker,
    id: campLandMarkerId(marker.id),
    position: { q: site.q, r: site.r },
    isFleet: false,
    pick: undefined,
    movement: undefined,
  };
  return [fleet, land];
}

/**
 * The hex a camp fleet's marker is on at `now` (the half of its leg it has reached): read off the same trimmed leg the marker is drawn
 * on (`campFleetMovement`), so a pan or flash on the army lands where the marker is. `army` is an outbound `setupcamp` fleet.
 */
export function campFleetLiveCoord(
  army: { position: { q: number; r: number }; movement: Parameters<typeof armyOverlayMovement>[0] },
  now: number,
): { q: number; r: number } {
  return markerLiveCoord({ position: army.position, movement: campFleetMovement(armyOverlayMovement(army.movement)) }, now);
}

/** The hex a foreign army's marker is on at `now`: the half of its visible step it has reached (same rule as for our own armies). */
export function foreignArmyLiveCoord(army: ForeignArmyResponse, now: number): { q: number; r: number } {
  return markerLiveCoord({ position: army.position, movement: armyOverlayMovement(army.movement) }, now);
}

/**
 * The hex an army marker counts as standing on at `now`: on the march, the end of its current step it is nearer to (the half it has
 * reached); without a movement, its own hex. The one rule for every marker (the camp fleet's and a foreign army's above, the HUD's).
 */
export function markerLiveCoord(marker: { position: { q: number; r: number }; movement?: ArmyOverlayMovement }, now: number): { q: number; r: number } {
  const m = marker.movement;
  const progress = m ? routeProgressAt(m.path, m.cumulativeHours, m.edgeHours, m.departedAtMs, m.arrivesAtMs, now) : null;
  if (!progress) return marker.position;
  return progress.arrived || progress.t >= 0.5 ? progress.to : progress.from;
}
