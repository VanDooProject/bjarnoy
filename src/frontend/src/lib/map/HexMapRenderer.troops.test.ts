// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container, Sprite, Texture } from 'pixi.js';
import { HexMapRenderer, type ArmyOverlayMarker } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { Tile } from './types';
import { coordKey, type AxialCoord } from '../hex/coords';
import { requestUnitWalkClips, type TroopFigureDraw, type UnitFigureAtlas, type UnitWalkClip } from './troopFigureLayer';
import { GUILD_REALM_COLOR, OWN_REALM_COLOR } from './realmColours';

vi.mock('./troopFigureLayer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./troopFigureLayer')>()),
  requestUnitWalkClips: vi.fn(),
}));
const requestWalk = vi.mocked(requestUnitWalkClips);

/** The renderer's own path from an army to the figures it draws, and the top cache they are drawn in. */
interface Internals {
  unitAtlas: UnitFigureAtlas | null;
  unitAtlasRequested: boolean;
  unitWalkClips: ReadonlyMap<string, UnitWalkClip>;
  unitWalkRequested: Set<string>;
  unitWalkWanted: Set<string>;
  troopsWalkingNow: boolean;
  requestWantedUnitWalkClips(): void;
  retryFailedUnitWalkClips(): void;
  animClockMs: number;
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
  armyHudScreenPoint(army: ArmyOverlayMarker): { x: number; y: number };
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

const marchingE = { ...standing, interpolated: true, heading: { x: 1, y: 0 }, hexes: [{ q: 0, r: 0 }, { q: 1, r: 0 }], t: 0 };

/** Names of the walk clips' textures: what the walk tests compare, since two textures alike in every field are deep-equal. */
const textureNames = new Map<Texture, string>();
const named = (name: string) => {
  const texture = new Texture();
  textureNames.set(texture, name);
  return texture;
};
/** What a draw's figures show: a walk texture's name, or `static` for the stub atlas's standing sprite. */
const shown = (draw: TroopFigureDraw | null) =>
  draw?.figures.map((f) => textureNames.get(f.texture) ?? (f.texture === Texture.EMPTY ? 'static' : '?'));

/** A walk clip of 8 frames at the thrall's 6 fps loop, its textures named `<name>:rest` and `<name>:f<i>`. */
function walkClip(name: string): UnitWalkClip {
  return {
    rest: named(`${name}:rest`),
    frames: Array.from({ length: 8 }, (_, i) => named(`${name}:f${i}`)),
    timing: { frameCount: 8, fps: 6, playback: 'loop', pause: 0 },
  };
}

describe('HexMapRenderer troop figures', () => {
  describe('walk clips', () => {
    const squad = [{ unit: 'spearman', count: 60 }];
    const squadName = 'spearman_E_level002_variant000';

    beforeEach(() => {
      requestWalk.mockReset();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** One overlay frame's part of the walk: the army's figures, then the request for the clips it lacked. */
    const frame = (renderer: Internals) => {
      const draw = renderer.troopFigureOf(army(squad), marchingE);
      renderer.requestWantedUnitWalkClips();
      return draw;
    };

    it('draws a standing army as its static sprite only, even when a clip exists', () => {
      const { renderer } = setup();
      renderer.unitWalkClips = new Map([[squadName, walkClip('spearman')]]);
      expect(shown(renderer.troopFigureOf(army(squad), standing))).toEqual(['static']);
      expect(renderer.unitWalkWanted.size).toBe(0);
    });

    it('draws a marching army as the rest image and the frame its clock is on', () => {
      const { renderer } = setup();
      renderer.unitWalkClips = new Map([[squadName, walkClip('spearman')]]);
      renderer.animClockMs = (1000 / 6) * 3;
      const draw = renderer.troopFigureOf(army(squad), marchingE);
      expect(shown(draw)).toEqual(['spearman:rest', 'spearman:f3']);
      expect(renderer.troopsWalkingNow).toBe(true);
      expect(draw?.meta).toEqual(renderer.troopFigureOf(army(squad), standing)?.meta);
      expect(renderer.unitWalkWanted.size).toBe(0);
    });

    it('asks for a missing clip once over several frames, and walks once it is loaded', () => {
      const { renderer } = setup();
      let handOut: ((clips: ReadonlyMap<string, UnitWalkClip>) => void) | undefined;
      requestWalk.mockImplementation((_units, onClips) => {
        handOut = onClips;
        return new Promise(() => {});
      });
      expect(shown(frame(renderer))).toEqual(['static']);
      expect(renderer.troopsWalkingNow).toBe(false);
      frame(renderer);
      frame(renderer);
      expect(requestWalk).toHaveBeenCalledTimes(1);
      expect([...requestWalk.mock.calls[0]![0]]).toEqual(['spearman/E']);
      handOut!(new Map([[squadName, walkClip('spearman')]]));
      expect(shown(frame(renderer))).toEqual(['spearman:rest', 'spearman:f0']);
      expect(requestWalk).toHaveBeenCalledTimes(1);
    });

    it('does not ask again when the load hands out no clip for the unit (no units-anim pages yet)', async () => {
      const { renderer } = setup();
      requestWalk.mockResolvedValue(undefined);
      frame(renderer);
      await Promise.resolve();
      frame(renderer);
      expect(requestWalk).toHaveBeenCalledTimes(1);
    });

    it('warns once when the load fails and asks again after the next terrain rebuild', async () => {
      const { renderer } = setup();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      requestWalk.mockRejectedValue(new Error('page 404'));
      frame(renderer);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      frame(renderer);
      expect(requestWalk).toHaveBeenCalledTimes(1);
      renderer.retryFailedUnitWalkClips();
      frame(renderer);
      expect(requestWalk).toHaveBeenCalledTimes(2);
      expect([...requestWalk.mock.calls[1]![0]]).toEqual(['spearman/E']);
    });

    it('draws the static sprite of a marching army without a clip, and wants its unit once', () => {
      const { renderer } = setup();
      expect(shown(renderer.troopFigureOf(army(squad), marchingE))).toEqual(['static']);
      expect([...renderer.unitWalkWanted]).toEqual(['spearman/E']);
      renderer.unitWalkWanted.clear();
      renderer.unitWalkRequested.add('spearman/E');
      renderer.troopFigureOf(army(squad), marchingE);
      expect(renderer.unitWalkWanted.size).toBe(0);
    });

    it('draws a mixed marching army with every rest under the figures and each slot out of step', () => {
      const { renderer } = setup();
      renderer.unitWalkClips = new Map([
        ['catapult_E_level000_variant000', walkClip('catapult')],
        ['spearman_E_level000_variant000', walkClip('spearman')],
        ['bowman_E_level000_variant000', walkClip('bowman')],
      ]);
      renderer.animClockMs = (1000 / 6) * 4;
      const draw = renderer.troopFigureOf(
        army([
          { unit: 'bowman', count: 20 },
          { unit: 'spearman', count: 40 },
          { unit: 'catapult', count: 3 },
        ]),
        marchingE,
      );
      // centre (catapult) on the clock's frame, left (spearman) 3 frames behind it, right (bowman) 5, all mod 8.
      expect(shown(draw)).toEqual(['catapult:rest', 'spearman:rest', 'bowman:rest', 'catapult:f4', 'spearman:f1', 'bowman:f7']);
      expect(draw?.figures.map((f) => [f.dx, f.dy])).toEqual([
        [0, 0],
        [-40, 6],
        [40, 6],
        [0, 0],
        [-40, 6],
        [40, 6],
      ]);
    });

    it('walks the parts that have a clip and keeps the others standing', () => {
      const { renderer } = setup();
      renderer.unitWalkClips = new Map([['catapult_E_level000_variant000', walkClip('catapult')]]);
      const draw = renderer.troopFigureOf(
        army([
          { unit: 'spearman', count: 40 },
          { unit: 'catapult', count: 3 },
        ]),
        marchingE,
      );
      expect(shown(draw)).toEqual(['catapult:rest', 'catapult:f0', 'static']);
      expect([...renderer.unitWalkWanted]).toEqual(['spearman/E']);
    });
  });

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
    const now = Date.now();
    const hour = 3_600_000;
    const standingArmy = army([{ unit: 'spearman', count: 5 }], { position: { q: 3, r: 1 } });
    const marching = army([{ unit: 'spearman', count: 5 }], {
      id: 'm',
      movement: { path: [{ q: 0, r: 0 }, { q: 1, r: 0 }], cumulativeHours: [0, 2], edgeHours: [0, 1], departedAtMs: now - hour, arrivesAtMs: now + hour },
    });
    expect(renderer.armyHudScreenPoint(standingArmy)).toEqual(renderer.dialScreenPoint({ q: 3, r: 1 }));
    const from = renderer.dialScreenPoint({ q: 0, r: 0 });
    const to = renderer.dialScreenPoint({ q: 1, r: 0 });
    const pill = renderer.armyHudScreenPoint(marching);
    expect(pill.x).toBeCloseTo((from.x + to.x) / 2, 0);
    expect(pill.y).toBeCloseTo((from.y + to.y) / 2, 0);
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
