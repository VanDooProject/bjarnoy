// The 3D troop figures an army is drawn with on the settlement map (docs/design/ship-movement.md §4), read from the `units`
// atlas category of VanDooProject/3D_assets (docs/unit-models.md there). One unit file per land unit type, rendered by the
// tiles' own rig: its six cameras are the six headings, `levelNNN` the squad tiers (foot units 1/3/5/9 figures, cart and
// siege units 1-4 machines with their crew), `variant000` the plain squad and `variant001` the one with its banner bearer.
import { isoGridPosition } from '../hex/geometry';
import { UNIT_ANCHOR, type UnitFigureMeta } from './troopGrey';
import type { TileOrientation } from './types';

/**
 * The figure art of each land unit type (game key -> the unit file's name in the `units` atlas), in roster order
 * (docs/design/units-and-ships.md §1): on a tie in `armyFigures` the unit listed later wins. Ships have no entry.
 */
export const UNIT_FIGURE_FAMILY: Readonly<Record<string, string>> = {
  thrall: 'thrall',
  spearman: 'spearman',
  axeman: 'axeman',
  shieldman: 'shieldman',
  berserker: 'berserker',
  bowman: 'bowman',
  skirmisher: 'skirmisher',
  provisioner: 'provisioner',
  settler: 'settler',
  campbuilder: 'campbuilder',
  catapult: 'catapult',
  ram: 'ram',
};

const ROSTER = Object.keys(UNIT_FIGURE_FAMILY);

/**
 * The smallest number of land units an army needs for each squad tier (`levelNNN`): tier 0 below the first threshold.
 */
export const SQUAD_TIER_MIN_UNITS: readonly number[] = [10, 50, 200];

export type SquadTier = 0 | 1 | 2 | 3;

/** The unit types drawn as machines (carts and siege engines, `unit_machines` on their levels); the others are foot figures. */
export const MACHINE_UNITS: ReadonlySet<string> = new Set(['provisioner', 'settler', 'campbuilder', 'catapult', 'ram']);

/**
 * Where a mixed army's figures stand (3D_assets docs/unit-models.md, "A mixed army is one of each, in a triangle"): frame pixels
 * from the top face's centre (`UNIT_ANCHOR`), which each figure's feet are moved onto. The centre figure stands furthest back,
 * the other two a little in front of it on either side.
 */
export const MIXED_SLOTS = {
  centre: { x: 0, y: 0 },
  left: { x: -40, y: 6 },
  right: { x: 40, y: 6 },
} as const;

export type MixedSlot = keyof typeof MIXED_SLOTS;

/**
 * How many frames of the shared walk clock a mixed army's figure is behind, so its three figures do not stride in step. A squad's
 * own figures already differ in phase inside the clip, so a single-type army plays it as it is.
 */
export const SLOT_PHASE: Readonly<Record<MixedSlot, number>> = { centre: 0, left: 3, right: 5 };

export interface ArmyFigurePart {
  /** The figure art (`UNIT_FIGURE_FAMILY` value). */
  family: string;
  tier: SquadTier;
  /** The army's biggest stack: the one that carries the banner bearer. */
  leader: boolean;
  /** Where its feet stand in a mixed army; null for a single-type squad, drawn on the frame's anchor like a tile. */
  slot: MixedSlot | null;
}

/**
 * What an army is drawn as, back to front (empty for an army with no land units). A single-type army is one squad of its
 * type, its tier set by how many it has. An army of several types draws one figure (or one machine) of each of its three
 * biggest stacks (a tie goes to the type later in the roster) in a triangle: a machine in the centre if it has one, else the
 * biggest stack, and the others either side of it, left then right. Ships neither count nor show.
 */
export function armyFigures(stacks: ReadonlyArray<{ unit: string; count: number }>): ArmyFigurePart[] {
  const counts = new Map<string, number>();
  for (const { unit, count } of stacks) {
    if (count > 0 && unit in UNIT_FIGURE_FAMILY) counts.set(unit, (counts.get(unit) ?? 0) + count);
  }
  const ranked = [...counts].sort(([a, ca], [b, cb]) => cb - ca || ROSTER.indexOf(b) - ROSTER.indexOf(a));
  const family = (unit: string) => UNIT_FIGURE_FAMILY[unit]!;
  if (ranked.length === 0) return [];
  if (ranked.length === 1) {
    const [unit, count] = ranked[0]!;
    return [{ family: family(unit), tier: squadTier(count), leader: true, slot: null }];
  }
  const top = ranked.slice(0, 3);
  const centre = top.find(([unit]) => MACHINE_UNITS.has(unit)) ?? top[0]!;
  const sides = top.filter((entry) => entry !== centre);
  const slots: MixedSlot[] = ['centre', 'left', 'right'];
  return [centre, ...sides].map(([unit], i) => ({ family: family(unit), tier: 0, leader: unit === top[0]![0], slot: slots[i]! }));
}

/** How far (frame px) a part's frame is moved so its figures' feet stand on its slot; a single-type squad is not moved. */
export function partOffset(meta: UnitFigureMeta, slot: MixedSlot | null): { dx: number; dy: number } {
  if (!slot) return { dx: 0, dy: 0 };
  const at = MIXED_SLOTS[slot];
  return { dx: UNIT_ANCHOR.x + at.x - meta.feet[0], dy: UNIT_ANCHOR.y + at.y - meta.feet[1] };
}

export function squadTier(landUnits: number): SquadTier {
  let tier = 0;
  while (tier < SQUAD_TIER_MIN_UNITS.length && landUnits >= SQUAD_TIER_MIN_UNITS[tier]!) tier++;
  return tier as SquadTier;
}

/**
 * Which rig camera renders a unit facing each map heading (3D_assets docs/unit-models.md, "Facings"): the projection
 * mirrors the direction wheel, so E and W are themselves and NE/SE, NW/SW swap.
 */
const HEADING_CAMERA: ReadonlyArray<{ step: { q: number; r: number }; camera: TileOrientation }> = [
  { step: { q: 1, r: 0 }, camera: 'E' },
  { step: { q: 0, r: 1 }, camera: 'NE' },
  { step: { q: -1, r: 1 }, camera: 'NW' },
  { step: { q: -1, r: 0 }, camera: 'W' },
  { step: { q: 0, r: -1 }, camera: 'SW' },
  { step: { q: 1, r: -1 }, camera: 'SE' },
];

/** A standing army faces down-right on screen (heading E). */
export const STANDING_CAMERA: TileOrientation = 'E';

/**
 * The camera whose heading is nearest on screen to `direction` (world units, y down; any length): the step between two
 * hex centres, or an interpolated leg's direction. A zero direction is a standing army.
 */
export function figureCamera(direction: { x: number; y: number } | null, tileW: number, tileH: number): TileOrientation {
  if (!direction || (direction.x === 0 && direction.y === 0)) return STANDING_CAMERA;
  const origin = isoGridPosition({ q: 0, r: 0 }, tileW, tileH);
  const len = Math.hypot(direction.x, direction.y);
  let best: TileOrientation = STANDING_CAMERA;
  let bestDot = -Infinity;
  for (const { step, camera } of HEADING_CAMERA) {
    const p = isoGridPosition(step, tileW, tileH);
    const sx = p.x - origin.x;
    const sy = p.y - origin.y;
    const dot = (sx * direction.x + sy * direction.y) / (Math.hypot(sx, sy) * len);
    if (dot > bestDot) {
      bestDot = dot;
      best = camera;
    }
  }
  return best;
}

/** The atlas frame of one figure render: `<family>_<CAM>_levelNNN_variantNNN`. */
export function unitFrameName(family: string, camera: TileOrientation, tier: SquadTier, banner: boolean): string {
  return `${family}_${camera}_level${String(tier).padStart(3, '0')}_variant${banner ? '001' : '000'}`;
}

/** The plain squad's frame (`variant000`) of a figure frame with its banner bearer; any other name as it is. */
export function plainFrameName(name: string): string {
  return name.replace(/_variant001$/, '_variant000');
}
