// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Container, Texture } from 'pixi.js';
import { HexMapRenderer, type ArmyOverlayMarker } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { Tile } from './types';
import type { AxialCoord } from '../hex/coords';
import type { TroopFigureDraw, UnitFigureAtlas } from './troopFigureLayer';

/** The renderer's own path from an army to the figures it draws, and the top cache they are drawn in. */
interface Internals {
  unitAtlas: UnitFigureAtlas | null;
  unitAtlasRequested: boolean;
  options: { mode: 'world' | 'settlement' };
  troops: { ground: Container };
  realmWashLayer: Container;
  borderLayer: Container;
  terrainTop: { container: Container };
  topCache: { nodes: readonly Container[] };
  setSimpleTroops(enabled: boolean): void;
  troopFigureOf(
    army: ArmyOverlayMarker,
    point: { x: number; y: number; interpolated: boolean; heading: { x: number; y: number } | null; hexes: AxialCoord[]; t: number },
  ): TroopFigureDraw | null;
}

function setup() {
  const model = new WorldModel();
  model.getTile = (q: number, r: number) => ({ ...WorldModel.prototype.getTile.call(model, q, r), terrain: 'grass' }) as Tile;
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
  it('shades the troop pools with the top layers, between the borders and the tops', () => {
    const { renderer } = setup();
    expect(renderer.topCache.nodes).toEqual([renderer.realmWashLayer, renderer.borderLayer, renderer.troops.ground, renderer.terrainTop.container]);
  });

  it('draws a single-type army as its squad, the banner bearer only on the selected army', () => {
    const { renderer, frames } = setup();
    expect(renderer.troopFigureOf(army([{ unit: 'spearman', count: 60 }]), standing)?.figures).toHaveLength(1);
    renderer.troopFigureOf(army([{ unit: 'spearman', count: 60 }], { selected: true }), standing);
    expect(frames).toEqual(['spearman_E_level002_variant000', 'spearman_E_level002_variant001']);
  });

  it('draws a mixed army as one figure of each of its three biggest stacks, back to front, the banner on the biggest', () => {
    const { renderer, frames } = setup();
    const stacks = [
      { unit: 'bowman', count: 20 },
      { unit: 'spearman', count: 40 },
      { unit: 'catapult', count: 3 },
    ];
    const draw = renderer.troopFigureOf(army(stacks, { selected: true }), standing);
    expect(frames).toEqual(['catapult_E_level000_variant000', 'spearman_E_level000_variant001', 'bowman_E_level000_variant000']);
    // Each frame is moved so its feet (100, 186) stand on its slot: back, front left, front right.
    expect(draw?.figures.map((f) => [f.dx, f.dy])).toEqual([
      [0, -16],
      [-36, 14],
      [36, 14],
    ]);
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
});
