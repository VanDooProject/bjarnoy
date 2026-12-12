// The 3D troop figures an army is drawn with on the settlement map (docs/design/ship-movement.md §4), read from the `units`
// atlas category of VanDooProject/3D_assets (docs/unit-models.md there). One unit file per land unit type, rendered by the
// tiles' own rig: its six cameras are the six headings, `levelNNN` the squad tiers (foot units 1/3/5/9 figures, cart and
// siege units 1-4 machines with their crew), `variant000` the plain squad and `variant001` the one with its banner bearer.
import { isoGridPosition } from '../hex/geometry';
import type { TileOrientation } from './types';

/**
 * The figure art of each land unit type (game key -> the unit file's name in the `units` atlas), in roster order
 * (docs/design/units-and-ships.md §1): on a tie in `armyFigure` the unit listed later wins. Ships have no entry.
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

export interface ArmyFigure {
  /** The figure art (`UNIT_FIGURE_FAMILY` value) of the army's most numerous land unit type. */
  family: string;
  tier: SquadTier;
}

/**
 * What an army is drawn as: its most numerous land unit type (a tie goes to the type later in the roster), as a squad
 * tier picked by how many land units it has in all. Null for an army with no land units (ships only).
 */
export function armyFigure(stacks: ReadonlyArray<{ unit: string; count: number }>): ArmyFigure | null {
  let best: { unit: string; count: number; rank: number } | null = null;
  let men = 0;
  for (const { unit, count } of stacks) {
    if (count <= 0 || !(unit in UNIT_FIGURE_FAMILY)) continue;
    men += count;
    const rank = ROSTER.indexOf(unit);
    if (!best || count > best.count || (count === best.count && rank > best.rank)) best = { unit, count, rank };
  }
  if (!best) return null;
  return { family: UNIT_FIGURE_FAMILY[best.unit]!, tier: squadTier(men) };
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
