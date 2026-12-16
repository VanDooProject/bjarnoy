// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Container, Sprite, Texture } from 'pixi.js';
import { HexMapRenderer, type ArmyOverlayMarker } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { Tile } from './types';
import { coordKey, type AxialCoord } from '../hex/coords';
import type { TroopFigureDraw, UnitFigureAtlas } from './troopFigureLayer';
import { GUILD_REALM_COLOR, OWN_REALM_COLOR } from './realmColours';

/** The renderer's own path from an army to the figures it draws, and the top cache they are drawn in. */
interface Internals {
  unitAtlas: UnitFigureAtlas | null;
  unitAtlasRequested: boolean;
  options: { mode: 'world' | 'settlement' };
  troops: { groundGrey: Container };
  bogEdgeLayer: Container;
  terrainTop: { container: Container; active: Map<string, Sprite> };
  groundCache: { nodes: readonly Container[] };
  terrainBase: { container: Container };
  app: unknown;
  hoveredKey: string | null;
  hoveredArmyIds: string[];
  tappedTroops: { key: string; armyIds: string[] } | null;
  troopTopFades: Map<string, number>;
  troopPointedAt(army: ArmyOverlayMarker, hex: AxialCoord): boolean;
  syncTroopTopFades(faded: ReadonlySet<string>): void;
  setSimpleTroops(enabled: boolean): void;
  setArmyOverlay(data: { armies: ArmyOverlayMarker[]; route: AxialCoord[]; draftWaypoints: AxialCoord[] } | null): void;
  armyHudScreenPoint(armyId: string): { x: number; y: number } | null;
  dialScreenPoint(coord: AxialCoord): { x: number; y: number };
  troopFigureOf(
    army: ArmyOverlayMarker,
    point: { x: number; y: number; interpolated: boolean; heading: { x: number; y: number } | null; hexes: AxialCoord[]; t: number },
  ): TroopFigureDraw | null;
}

/** (1, 0) holds a building and (2, 0) is forest; every other hex is plain grass. */
function setup() {
  const model = new WorldModel();
  model.getTile = (q: number, r: number) =>
    ({
      ...WorldModel.prototype.getTile.call(model, q, r),
      terrain: q === 2 && r === 0 ? 'forest' : 'grass',
      ...(q === 1 && r === 0 ? { buildingType: 'smithy' } : {}),
    }) as Tile;
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
  const frames: string[] = [];
  const texture = Texture.EMPTY;
  renderer.unitAtlas = {
    frame(name) {
      frames.push(name);
      return { texture, meta: { feet: [100, 186], box: [90, 150, 110, 190] } };
    },
  };
  renderer.unitAtlasRequested = true;
  return { renderer, frames };
}

const army = (stacks: { unit: string; count: number }[], extra: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker => ({
  id: 'a',
  position: { q: 0, r: 0 },
  selected: false,
  returning: false,
  isFleet: false,
  stacks,
  visionRadius: 2,
  ...extra,
});

const standing = { x: 0, y: 0, interpolated: false, heading: null, hexes: [{ q: 0, r: 0 }], t: 0 };

describe('HexMapRenderer troop figures', () => {
  it('shades the greyed grounds with the ground layer, right over the hex grounds', () => {
    const { renderer } = setup();
    expect(renderer.groundCache.nodes).toEqual([renderer.terrainBase.container, renderer.bogEdgeLayer, renderer.troops.groundGrey]);
  });

  it('draws a single-type army as its squad, the banner bearer only on the selected army', () => {
    const { renderer, frames } = setup();
    expect(renderer.troopFigureOf(army([{ unit: 'spearman', count: 60 }]), standing)?.figures).toHaveLength(1);
    renderer.troopFigureOf(army([{ unit: 'spearman', count: 60 }], { selected: true }), standing);
    expect(frames).toEqual(['spearman_E_level002_variant000', 'spearman_E_level002_variant001']);
  });

  it('draws a mixed army as one figure of each of its three biggest stacks, the machine in the centre, the banner on the biggest', () => {
    const { renderer, frames } = setup();
    const stacks = [
      { unit: 'bowman', count: 20 },
      { unit: 'spearman', count: 40 },
      { unit: 'catapult', count: 3 },
    ];
    const draw = renderer.troopFigureOf(army(stacks, { selected: true }), standing);
    expect(frames).toEqual(['catapult_E_level000_variant000', 'spearman_E_level000_variant001', 'bowman_E_level000_variant000']);
    // Each frame is moved so its feet (100, 186) stand on its slot: centre, left, right.
    expect(draw?.figures.map((f) => [f.dx, f.dy])).toEqual([
      [0, 0],
      [-40, 6],
      [40, 6],
    ]);
  });

  it('rings an army in its owner colour, dashed while it marches', () => {
    const { renderer } = setup();
    const own = renderer.troopFigureOf(army([{ unit: 'spearman', count: 5 }], { selected: true }), standing);
    expect(own?.ring).toEqual({ color: OWN_REALM_COLOR, dashed: false });
    const guild = army([{ unit: 'spearman', count: 5 }], { foreign: true, color: GUILD_REALM_COLOR });
    const marching = { ...standing, interpolated: true, heading: { x: 1, y: 0 }, hexes: [{ q: 0, r: 0 }, { q: 1, r: 0 }], t: 0 };
    expect(renderer.troopFigureOf(guild, marching)?.ring).toEqual({ color: GUILD_REALM_COLOR, dashed: true });
  });

  it('puts an army\'s HUD pill over the point it stands on this frame: its hex standing, along its leg on the march', () => {
    const { renderer } = setup();
    expect(renderer.armyHudScreenPoint('a')).toBeNull();
    const now = Date.now();
    const hour = 3_600_000;
    const marching = army([{ unit: 'spearman', count: 5 }], {
      id: 'm',
      movement: { path: [{ q: 0, r: 0 }, { q: 1, r: 0 }], cumulativeHours: [0, 2], edgeHours: [0, 1], departedAtMs: now - hour, arrivesAtMs: now + hour },
    });
    renderer.setArmyOverlay({ armies: [army([{ unit: 'spearman', count: 5 }], { position: { q: 3, r: 1 } }), marching], route: [], draftWaypoints: [] });
    expect(renderer.armyHudScreenPoint('a')).toEqual(renderer.dialScreenPoint({ q: 3, r: 1 }));
    const from = renderer.dialScreenPoint({ q: 0, r: 0 });
    const to = renderer.dialScreenPoint({ q: 1, r: 0 });
    const pill = renderer.armyHudScreenPoint('m')!;
    expect(pill.x).toBeCloseTo((from.x + to.x) / 2, 0);
    expect(pill.y).toBeCloseTo((from.y + to.y) / 2, 0);
    expect(renderer.armyHudScreenPoint('gone')).toBeNull();
  });

  it('keeps the marker for a fleet, with Simple troops on, and on the world map', () => {
    const { renderer } = setup();
    const land = army([{ unit: 'spearman', count: 5 }]);
    expect(renderer.troopFigureOf(army([{ unit: 'spearman', count: 5 }], { isFleet: true }), standing)).toBeNull();
    renderer.setSimpleTroops(true);
    expect(renderer.troopFigureOf(land, standing)).toBeNull();
    renderer.setSimpleTroops(false);
    expect(renderer.troopFigureOf(land, standing)).not.toBeNull();
    renderer.options.mode = 'world';
    expect(renderer.troopFigureOf(land, standing)).toBeNull();
  });

  describe('fade on point', () => {
    const building = { q: 1, r: 0 };
    const forest = { q: 2, r: 0 };
    const grass = { q: 0, r: 0 };

    it('fades the top of a building or forest hex while its army is selected, hovered or tapped', () => {
      const { renderer } = setup();
      const land = army([{ unit: 'spearman', count: 5 }]);
      expect(renderer.troopPointedAt(land, building)).toBe(false);
      expect(renderer.troopPointedAt({ ...land, selected: true }, building)).toBe(true);
      expect(renderer.troopPointedAt({ ...land, selected: true }, forest)).toBe(true);
      renderer.hoveredKey = coordKey(building);
      expect(renderer.troopPointedAt(land, building)).toBe(true);
      expect(renderer.troopPointedAt(land, forest)).toBe(false);
      renderer.hoveredKey = null;
      renderer.hoveredArmyIds = [land.id];
      expect(renderer.troopPointedAt(land, forest)).toBe(true);
      renderer.hoveredArmyIds = [];
      renderer.tappedTroops = { key: coordKey(forest), armyIds: [] };
      expect(renderer.troopPointedAt(land, forest)).toBe(true);
      expect(renderer.troopPointedAt(land, building)).toBe(false);
    });

    it('never fades a hex with nothing on it to hide the figures', () => {
      const { renderer } = setup();
      renderer.hoveredKey = coordKey(grass);
      expect(renderer.troopPointedAt(army([{ unit: 'spearman', count: 5 }], { selected: true }), grass)).toBe(false);
    });

    it('eases the top to 0.35 and back to opaque, then forgets it', () => {
      const { renderer } = setup();
      renderer.app = { ticker: { deltaMS: 50 } };
      const top = new Sprite();
      const key = coordKey(building);
      renderer.terrainTop.active.set(key, top);
      renderer.syncTroopTopFades(new Set([key]));
      expect(top.alpha).toBeLessThan(1);
      expect(top.alpha).toBeGreaterThan(0.35);
      for (let i = 0; i < 40; i++) renderer.syncTroopTopFades(new Set([key]));
      expect(top.alpha).toBe(0.35);
      for (let i = 0; i < 40; i++) renderer.syncTroopTopFades(new Set());
      expect(top.alpha).toBe(1);
      expect(renderer.troopTopFades.size).toBe(0);
    });
  });
});
