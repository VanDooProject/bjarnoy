// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { Graphics } from 'pixi.js';
import { hexDistance, hexesInRadius, type AxialCoord } from '../hex/coords';
import { isoGridPosition } from '../hex/geometry';
import { giantCoverage } from './giantTiles';
import { HexMapRenderer, type HexMapRendererOptions } from './HexMapRenderer';
import { TILE_W } from './tileSize';
import { PREVIEW_ISLAND_RADIUS, WorldModel } from './WorldModel';

// Owner bug: before founding, the landing page draws only a crop of the island around the suggested plot, but the hover
// outlined the undrawn land past it, a lone hexagon floating over the empty backdrop.
const CENTER: AxialCoord = { q: 0, r: 0 };

interface Internals {
  hoverLayer: Graphics;
  hoverAt(screen: { x: number; y: number }): void;
}

/** A model whose land is every hex within `radius` of the centre, all grass. */
function grassIsland(radius: number): WorldModel {
  const model = new WorldModel(1);
  model.terrainOf = (q, r) => (hexDistance(CENTER, { q, r }) <= radius ? 'grass' : 'sea');
  const getTile = model.getTile.bind(model);
  model.getTile = (q, r) => {
    const tile = getTile(q, r);
    tile.terrain = model.terrainOf(q, r);
    return tile;
  };
  return model;
}

function setup(model: WorldModel, options: Partial<HexMapRendererOptions> = {}) {
  const onHoverChange = vi.fn();
  const renderer = new HexMapRenderer({
    mode: 'settlement',
    worldModel: model,
    playerId: 'me',
    previewCenter: CENTER,
    onHoverChange,
    ...options,
  } as HexMapRendererOptions);
  const internals = renderer as unknown as Internals;
  /** Moves the mouse onto `c`: whether an outline is drawn, and whether the tooltip got a hex. */
  const hover = (c: AxialCoord) => {
    internals.hoverAt(renderer.hexCenterScreen(c));
    const { width } = internals.hoverLayer.getLocalBounds();
    return { outlined: width > 0, info: onHoverChange.mock.lastCall?.[0] ?? null };
  };
  return { hover, internals };
}

describe('hover on the preview before founding', () => {
  it('outlines the hexes the preview draws and none of the land past them', () => {
    const { hover } = setup(grassIsland(PREVIEW_ISLAND_RADIUS + 5));
    for (const c of hexesInRadius(CENTER, PREVIEW_ISLAND_RADIUS + 3)) {
      const drawn = hexDistance(CENTER, c) <= PREVIEW_ISLAND_RADIUS;
      const { outlined, info } = hover(c);
      expect({ c, outlined, info: info !== null }).toEqual({ c, outlined: drawn, info: drawn });
    }
  });

  it('outlines nothing on another island within the crop radius', () => {
    const model = grassIsland(2);
    const own = model.terrainOf;
    const other: AxialCoord = { q: 5, r: 0 };
    model.terrainOf = (q, r) => (hexDistance(other, { q, r }) <= 1 ? 'grass' : own(q, r));
    const { hover } = setup(model);
    expect(hover({ q: 1, r: 0 }).outlined).toBe(true);
    expect(hover(other)).toEqual({ outlined: false, info: null });
  });

  it('keeps the outline of a giant on the crop edge to its drawn hexes', () => {
    const model = grassIsland(PREVIEW_ISLAND_RADIUS + 5);
    const anchor: AxialCoord = { q: PREVIEW_ISLAND_RADIUS, r: 0 };
    expect(model.placeGiant(anchor, 'giantmountain')).toBe(true);
    const { hover, internals } = setup(model);
    expect(hover(anchor).outlined).toBe(true);
    const drawn = giantCoverage(anchor).map((g) => g.coord).filter((c) => hexDistance(CENTER, c) <= PREVIEW_ISLAND_RADIUS);
    expect(drawn.length).toBeLessThan(7);
    const right = Math.max(...drawn.map((c) => isoGridPosition(c, TILE_W, 1).x)) + TILE_W;
    const bounds = internals.hoverLayer.getLocalBounds();
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(right + 4); // the stroke's own width
  });

  it('follows the wider crop the showcase frame draws', () => {
    const { hover } = setup(grassIsland(20), { previewRadius: PREVIEW_ISLAND_RADIUS, previewRenderRadius: 12 });
    expect(hover({ q: 12, r: 0 }).outlined).toBe(true);
    expect(hover({ q: 13, r: 0 }).outlined).toBe(false);
  });
});

describe('hover once a settlement stands', () => {
  it('is not limited to the preview crop', () => {
    const model = grassIsland(PREVIEW_ISLAND_RADIUS + 5);
    model.registerSettlement({
      id: 's1', ownerId: 'me', ownerName: 'Ulf', name: 'Home', q: 0, r: 0, level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
    } as never);
    model.isExplored = () => true;
    const { hover } = setup(model, { settlementId: 's1' });
    expect(hover({ q: PREVIEW_ISLAND_RADIUS + 2, r: 0 }).outlined).toBe(true);
  });
});
