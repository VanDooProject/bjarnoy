// The Premium docs page's map scenes (PremiumScene.vue and the three scenes built on it): a small realm of the reader's own on the
// realm example island (lib/docs/realmExample.ts), and for each scene the loop it plays: where the mouse is, which keys are held,
// what the quick build ghosts show. Kept out of the components as plain data and pure functions so they can be tested.
import { hexLine, type AxialCoord } from '../hex/coords';
import type { BuildGhost } from '../map/HexMapRenderer';
import type { HudRing } from '../hud/buildingHud';
import { REALM_EXAMPLE_LONGHOUSE, REALM_EXAMPLE_LONGHOUSE_LEVEL, type RealmExampleBuilding } from './realmExample';

/** A key the scene shows held: Ctrl (Cmd on a Mac) for quick build and wall painting, Shift for quick upgrade (and, after a Shift+click pick, like Ctrl). */
export type SceneKey = 'ctrl' | 'shift';

/** One step of a scene's loop: how long it lasts and what the mouse and keyboard do meanwhile. */
export interface SceneStep {
  ms: number;
  /** The hex under the mouse; null: no mouse on the map. */
  pointer: AxialCoord | null;
  /** The mouse clicks (or a finger taps) in this step. */
  press?: boolean;
  /** The keys held. */
  keys: readonly SceneKey[];
  /** The quick build's ghosts on the map. */
  ghosts: readonly BuildGhost[];
}

/** The hex the scenes are framed on: between the longhouse and the edge of the realm. */
export const SCENE_CENTER: AxialCoord = { q: 1, r: 0 };
/** How far round the centre the scenes are framed: every hex a scene uses lies within it. */
export const SCENE_RADIUS = 2;

// ---- quick upgrade ----------------------------------------------------------------------------------------------------------

/** A building of the quick upgrade scene and whether its next level can be paid now (`ready`) or not yet (`short`). */
export interface UpgradeSceneBuilding extends RealmExampleBuilding {
  upgrade: 'ready' | 'short';
}

/** The buildings round the longhouse in the quick upgrade scene. The Lumberjack is the one that gets upgraded. */
export const UPGRADE_SCENE_BUILDINGS: readonly UpgradeSceneBuilding[] = [
  { q: 2, r: 1, type: 'lumberjack', level: 3, upgrade: 'ready' },
  { q: 1, r: -1, type: 'farm', level: 2, upgrade: 'short' },
  { q: 2, r: -1, type: 'quarry', level: 1, upgrade: 'ready' },
];
/** The longhouse's own upgrade in the scene: it can be paid. */
export const UPGRADE_SCENE_LONGHOUSE_UPGRADE = 'ready' as const;
/** The building the scene upgrades. */
export const UPGRADE_SCENE_TARGET = UPGRADE_SCENE_BUILDINGS[0]!;

/** A building marker's dial in the scene, in the props BuildingHudDial takes. */
export interface SceneDial {
  coord: AxialCoord;
  ring: HudRing;
  level: number;
  /** The quick upgrade glyph in place of the level. */
  glyph?: 'up' | 'wait';
  /** The upgrade runs: the dial shows the time left instead. */
  upgrading?: boolean;
}

/** A step of the quick upgrade loop: on top of the mouse and keys, whether the target's upgrade has been ordered. */
export interface UpgradeSceneStep extends SceneStep {
  ordered: boolean;
}

/**
 * Shift is pressed: every building that can be upgraded now shows the gold arrow, the others a clock. A click on the Lumberjack
 * orders its next level; Shift is let go and the levels come back.
 */
export function upgradeSceneSteps(): UpgradeSceneStep[] {
  const target = { q: UPGRADE_SCENE_TARGET.q, r: UPGRADE_SCENE_TARGET.r };
  const idle = { keys: [], ghosts: [] };
  return [
    { ms: 1400, pointer: { q: 0, r: 1 }, ordered: false, ...idle },
    { ms: 1000, pointer: { q: 0, r: 1 }, ordered: false, keys: ['shift'], ghosts: [] },
    { ms: 1000, pointer: target, ordered: false, keys: ['shift'], ghosts: [] },
    { ms: 500, pointer: target, press: true, ordered: false, keys: ['shift'], ghosts: [] },
    { ms: 1300, pointer: target, ordered: true, keys: ['shift'], ghosts: [] },
    { ms: 1800, pointer: target, ordered: true, ...idle },
  ];
}
/** The step shown when the loop does not play (reduced motion): Shift held over the Lumberjack, the arrows out. */
export const UPGRADE_SCENE_STILL = 2;

/** The dials of the quick upgrade scene in `step`: the level, the quick upgrade glyphs while Shift is held, the running upgrade once ordered. */
export function upgradeSceneDials(step: UpgradeSceneStep): SceneDial[] {
  const shift = step.keys.includes('shift');
  const longhouse: UpgradeSceneBuilding = { ...REALM_EXAMPLE_LONGHOUSE, type: 'longhouse', level: REALM_EXAMPLE_LONGHOUSE_LEVEL, upgrade: UPGRADE_SCENE_LONGHOUSE_UPGRADE };
  const all: UpgradeSceneBuilding[] = [longhouse, ...UPGRADE_SCENE_BUILDINGS];
  return all.map((b) => {
    const coord = { q: b.q, r: b.r };
    if (step.ordered && b === UPGRADE_SCENE_TARGET) return { coord, ring: 'upgrading', level: b.level, upgrading: true };
    return {
      coord,
      ring: b.upgrade === 'ready' ? 'ready' : 'blocked',
      level: b.level,
      glyph: shift ? (b.upgrade === 'ready' ? 'up' : 'wait') : undefined,
    };
  });
}

// ---- quick build ------------------------------------------------------------------------------------------------------------

/** The buildings standing in the quick build and build mode scenes. */
export const BUILD_SCENE_BUILDINGS: readonly RealmExampleBuilding[] = [
  { q: 2, r: 1, type: 'lumberjack', level: 3 },
  { q: 1, r: -1, type: 'farm', level: 2 },
];
/** The building in hand: the last one built. */
export const BUILD_SCENE_TYPE = 'farm';
/** Bare ground of the realm, where the Farm fits. */
const FREE_HEX: AxialCoord = { q: 1, r: 0 };
/** A mountain, where it does not. */
const MOUNTAIN_HEX: AxialCoord = { q: 2, r: -2 };
/** Bare ground where the loop orders the Farm. */
const ORDER_HEX: AxialCoord = { q: 0, r: 1 };

/** A step of the quick build loops: on top of the mouse and keys, the hexes where a build has been ordered so far. */
export interface BuildSceneStep extends SceneStep {
  orders: readonly AxialCoord[];
}

const ghost = (coord: AxialCoord, fits: boolean): BuildGhost => ({ coord, type: BUILD_SCENE_TYPE, fits });

/**
 * Build again: Ctrl is pressed and the Farm follows the mouse, green on free ground, red on the mountain; a click on free ground
 * orders it there.
 */
export function quickBuildSceneSteps(): BuildSceneStep[] {
  return [
    { ms: 1200, pointer: FREE_HEX, keys: [], ghosts: [], orders: [] },
    { ms: 1300, pointer: FREE_HEX, keys: ['ctrl'], ghosts: [ghost(FREE_HEX, true)], orders: [] },
    { ms: 1300, pointer: MOUNTAIN_HEX, keys: ['ctrl'], ghosts: [ghost(MOUNTAIN_HEX, false)], orders: [] },
    { ms: 900, pointer: ORDER_HEX, keys: ['ctrl'], ghosts: [ghost(ORDER_HEX, true)], orders: [] },
    { ms: 400, pointer: ORDER_HEX, press: true, keys: ['ctrl'], ghosts: [ghost(ORDER_HEX, true)], orders: [] },
    { ms: 2000, pointer: ORDER_HEX, keys: ['ctrl'], ghosts: [ghost(ORDER_HEX, true)], orders: [ORDER_HEX] },
  ];
}
/** Still frame: Ctrl held, the Farm green on free ground. */
export const QUICK_BUILD_SCENE_STILL = 1;

/** Bare ground the build mode loop taps, one after the other. */
const MODE_HEXES: readonly AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 0, r: 1 },
  { q: 1, r: 1 },
];

/** Build mode: no key, every tap on a field orders the Farm there. */
export function buildModeSceneSteps(): BuildSceneStep[] {
  const steps: BuildSceneStep[] = [];
  MODE_HEXES.forEach((hex, i) => {
    const before = MODE_HEXES.slice(0, i);
    steps.push({ ms: 900, pointer: hex, keys: [], ghosts: [], orders: before });
    steps.push({ ms: 400, pointer: hex, press: true, keys: [], ghosts: [], orders: before });
  });
  steps.push({ ms: 2200, pointer: MODE_HEXES[MODE_HEXES.length - 1]!, keys: [], ghosts: [], orders: MODE_HEXES });
  return steps;
}
/** Still frame: the three Farms ordered. */
export const BUILD_MODE_SCENE_STILL = 6;

// ---- wall painting ----------------------------------------------------------------------------------------------------------

/** The Lumberjack standing in the wall's way in the wall painting scene. */
export const WALL_SCENE_BUILDINGS: readonly RealmExampleBuilding[] = [{ q: 2, r: 1, type: 'lumberjack', level: 3 }];
/** The wall scene is framed a row lower than the others, so the confirm card under the line stays on the map. */
export const WALL_SCENE_CENTER: AxialCoord = { q: 1, r: 1 };
/** Where the drag starts, where it bends and where it ends: two straights joined by one wide bend. */
const WALL_START: AxialCoord = { q: -1, r: 2 };
const WALL_BEND: AxialCoord = { q: 1, r: 2 };
const WALL_END: AxialCoord = { q: 3, r: 0 };

/** The wall line's hexes in drag order: east along the coast, then north-east past the Lumberjack. */
export function wallScenePath(): AxialCoord[] {
  return [...hexLine(WALL_START, WALL_BEND), ...hexLine(WALL_BEND, WALL_END).slice(1)];
}

/** Whether a wall fits the hex in the scene: everywhere on the line but the Lumberjack's hex. */
export function wallSceneFits(hex: AxialCoord): boolean {
  return !WALL_SCENE_BUILDINGS.some((b) => b.q === hex.q && b.r === hex.r);
}

/** A step of the wall painting loop: on top of the mouse and keys, whether the confirm card is up. */
export interface WallSceneStep extends SceneStep {
  confirm: boolean;
}

/**
 * Ctrl is pressed and the drag runs from the start to the end, one hex of the line after the other, each with its Palisade ghost;
 * on letting go the confirm card asks for the order.
 */
export function wallSceneSteps(): WallSceneStep[] {
  const path = wallScenePath();
  const ghosts = (n: number): BuildGhost[] => path.slice(0, n).map((coord) => ({ coord, type: 'palisade', fits: wallSceneFits(coord) }));
  const steps: WallSceneStep[] = [
    { ms: 1100, pointer: path[0]!, keys: [], ghosts: [], confirm: false },
    { ms: 700, pointer: path[0]!, keys: ['ctrl'], ghosts: [], confirm: false },
  ];
  for (let n = 1; n <= path.length; n++) steps.push({ ms: 380, pointer: path[n - 1]!, press: true, keys: ['ctrl'], ghosts: ghosts(n), confirm: false });
  steps.push({ ms: 2800, pointer: path[path.length - 1]!, keys: [], ghosts: ghosts(path.length), confirm: true });
  return steps;
}
/** Still frame: the whole line laid, the confirm card up. */
export function wallSceneStill(): number {
  return wallSceneSteps().length - 1;
}
