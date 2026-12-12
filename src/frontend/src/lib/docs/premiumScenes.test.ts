import { describe, expect, it } from 'vitest';
import { coordKey, hexDistance, type AxialCoord } from '../hex/coords';
import { StaticWorldModel } from '../map/StaticWorldModel';
import { applyRealmExampleBuildings, REALM_EXAMPLE_SETTLEMENT, type RealmExampleBuilding } from './realmExample';
import {
  BUILD_MODE_SCENE_STILL,
  BUILD_SCENE_BUILDINGS,
  QUICK_BUILD_SCENE_STILL,
  SCENE_CENTER,
  SCENE_RADIUS,
  UPGRADE_SCENE_BUILDINGS,
  UPGRADE_SCENE_STILL,
  UPGRADE_SCENE_TARGET,
  WALL_SCENE_BUILDINGS,
  WALL_SCENE_CENTER,
  buildModeSceneSteps,
  quickBuildSceneSteps,
  upgradeSceneDials,
  upgradeSceneSteps,
  wallScenePath,
  wallSceneSteps,
  wallSceneStill,
  type SceneStep,
} from './premiumScenes';

function sceneWorld(buildings: readonly RealmExampleBuilding[]): StaticWorldModel {
  const world = new StaticWorldModel();
  applyRealmExampleBuildings(world, buildings);
  return world;
}

/** Every hex a scene's steps point at or draw a ghost on. */
function sceneHexes(steps: readonly SceneStep[]): AxialCoord[] {
  return steps.flatMap((s) => [...(s.pointer ? [s.pointer] : []), ...s.ghosts.map((g) => g.coord)]);
}

describe('premium scenes', () => {
  it.each([
    ['upgrade', upgradeSceneSteps(), SCENE_CENTER],
    ['quick build', quickBuildSceneSteps(), SCENE_CENTER],
    ['build mode', buildModeSceneSteps(), SCENE_CENTER],
    ['walls', wallSceneSteps(), WALL_SCENE_CENTER],
  ] as const)('keeps every hex of the %s scene inside its frame', (_name, steps, center) => {
    for (const hex of sceneHexes(steps)) expect(hexDistance(hex, center)).toBeLessThanOrEqual(SCENE_RADIUS);
  });

  it('stands still on the most telling step of each scene', () => {
    const upgrade = upgradeSceneSteps()[UPGRADE_SCENE_STILL]!;
    expect(upgrade.keys).toEqual(['shift']);
    expect(upgrade.pointer).toEqual({ q: UPGRADE_SCENE_TARGET.q, r: UPGRADE_SCENE_TARGET.r });

    const again = quickBuildSceneSteps()[QUICK_BUILD_SCENE_STILL]!;
    expect(again.keys).toEqual(['ctrl']);
    expect(again.ghosts).toEqual([{ coord: again.pointer, type: 'farm', fits: true }]);

    const mode = buildModeSceneSteps()[BUILD_MODE_SCENE_STILL]!;
    expect(mode.orders).toHaveLength(3);
    expect(mode.press).toBeFalsy();

    const walls = wallSceneSteps()[wallSceneStill()]!;
    expect(walls.confirm).toBe(true);
    expect(walls.ghosts).toHaveLength(wallScenePath().length);
  });

  it('shows the quick upgrade glyphs only while Shift is held, and the running upgrade once ordered', () => {
    const steps = upgradeSceneSteps();
    const glyphs = (i: number) => upgradeSceneDials(steps[i]!).map((d) => d.glyph);
    expect(glyphs(0).every((g) => g === undefined)).toBe(true);
    // Longhouse, Lumberjack and Quarry can be paid, the Farm not yet.
    expect(glyphs(UPGRADE_SCENE_STILL)).toEqual(['up', 'up', 'wait', 'up']);
    const ordered = steps.findIndex((s) => s.ordered);
    const lumberjack = upgradeSceneDials(steps[ordered]!).find((d) => coordKey(d.coord) === coordKey(UPGRADE_SCENE_TARGET))!;
    expect(lumberjack).toMatchObject({ ring: 'upgrading', upgrading: true });
    expect(lumberjack.glyph).toBeUndefined();
    // The click comes before the order shows.
    expect(steps[ordered - 1]!.press).toBe(true);
  });

  it('builds the Farm in hand only on bare ground of the realm, and shows it red on the mountain', () => {
    const world = sceneWorld(BUILD_SCENE_BUILDINGS);
    for (const step of [...quickBuildSceneSteps(), ...buildModeSceneSteps()]) {
      for (const g of step.ghosts) {
        const tile = world.getTile(g.coord.q, g.coord.r);
        expect(g.fits).toBe(tile.terrain !== 'mountain' && !tile.buildingType && tile.ownerId === REALM_EXAMPLE_SETTLEMENT);
      }
      for (const o of step.orders) {
        const tile = world.getTile(o.q, o.r);
        expect(tile.buildingType).toBeUndefined();
        expect(tile.terrain).toBe('grass');
        expect(tile.ownerId).toBe(REALM_EXAMPLE_SETTLEMENT);
      }
    }
    expect(quickBuildSceneSteps().some((s) => s.ghosts.some((g) => !g.fits))).toBe(true);
  });

  it('stands the scene buildings on ground of the realm', () => {
    for (const buildings of [UPGRADE_SCENE_BUILDINGS, BUILD_SCENE_BUILDINGS, WALL_SCENE_BUILDINGS]) {
      const world = sceneWorld(buildings);
      for (const b of buildings) {
        const tile = world.getTile(b.q, b.r);
        expect(tile.buildingType).toBe(b.type);
        expect(tile.ownerId).toBe(REALM_EXAMPLE_SETTLEMENT);
      }
    }
  });

  it('lays the wall as two straight lines joined by one wide bend, red only on the building in its way', () => {
    const path = wallScenePath();
    const steps = path.slice(1).map((c, i) => ({ q: c.q - path[i]!.q, r: c.r - path[i]!.r }));
    for (const s of steps) expect(hexDistance(s, { q: 0, r: 0 })).toBe(1);
    const turns = steps.slice(1).filter((s, i) => s.q !== steps[i]!.q || s.r !== steps[i]!.r);
    expect(turns).toHaveLength(1);

    const world = sceneWorld(WALL_SCENE_BUILDINGS);
    const last = wallSceneSteps()[wallSceneStill()]!;
    for (const g of last.ghosts) {
      const tile = world.getTile(g.coord.q, g.coord.r);
      expect(tile.ownerId).toBe(REALM_EXAMPLE_SETTLEMENT);
      expect(g.fits).toBe(!tile.buildingType);
    }
    expect(last.ghosts.filter((g) => !g.fits)).toHaveLength(1);
  });
});
