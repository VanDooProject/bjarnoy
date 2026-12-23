// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Rectangle, Texture, TextureSource } from 'pixi.js';
import type { AxialCoord } from '../hex/coords';
import { GIANT_PARTS, giantCoverage } from './giantTiles';
import type { TileTextures } from './textures';
import { TILE_ORIENTATIONS, type Tile } from './types';

const requestStaticFamilies = vi.fn();
const releaseStaticFamilies = vi.fn();
const releaseAnimPagesNotFor = vi.fn();
vi.mock('./textures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./textures')>()),
  requestStaticFamilies: (families: Iterable<string>, ...rest: unknown[]) => requestStaticFamilies([...families], ...rest),
  releaseStaticFamilies: (keep: ReadonlySet<string>) => releaseStaticFamilies(keep),
  releaseAnimPagesNotFor: (keep: Iterable<string>) => releaseAnimPagesNotFor([...keep]),
}));

const { HexMapRenderer } = await import('./HexMapRenderer');
const { WorldModel } = await import('./WorldModel');
const { buildTileTextures } = await import('./textures');

interface Plan {
  families: Set<string>;
  animUnits: Set<string>;
  baseEntries: Map<string, { texture: unknown; crop?: unknown }>;
  topEntries: Map<string, { texture: unknown }>;
  sheltered: AxialCoord[];
}
interface Internals {
  textures: TileTextures | null;
  drawnFamilies: Set<string>;
  familiesRequested: Set<string>;
  familiesPending: Set<string>;
  animUnitsRequested: Set<string>;
  staticReleasePending: boolean;
  planTerrainEntries(coords: AxialCoord[], fogActive: boolean): Plan;
  baseArtOf(c: AxialCoord, plan: unknown): { texture: unknown };
  requestDrawnFamilies(): void;
  releaseUndrawnFamilies(): void;
}

const tileAt = (overrides: Record<string, Partial<Tile>>) => (q: number, r: number): Tile =>
  ({ q, r, terrain: 'grass', ...overrides[`${q},${r}`] }) as Tile;

function setup(tiles: Record<string, Partial<Tile>> = {}) {
  const model = new WorldModel();
  model.getTile = tileAt(tiles);
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
  // No art loaded at all: what is drawn is decided from the tiles alone (the ground texture is not what this is about).
  renderer.baseArtOf = () => ({ texture: {} });
  renderer.textures = buildTileTextures([{ textures: {}, frameMeta: {}, clips: {} }]);
  return renderer;
}

describe('HexMapRenderer static building families', () => {
  beforeEach(() => {
    for (const fn of [requestStaticFamilies, releaseStaticFamilies, releaseAnimPagesNotFor]) fn.mockReset();
    requestStaticFamilies.mockResolvedValue(undefined);
    releaseAnimPagesNotFor.mockResolvedValue(undefined);
  });

  it('collects the families of the drawn hexes from the tiles, before any of their art is loaded', () => {
    const renderer = setup({
      '0,0': { buildingType: 'farm', buildingLevel: 2 },
      '1,0': { buildingType: 'lumberjack', terrain: 'forest', wasted: true, buildingLevel: 1 },
      '2,0': { buildingType: 'tower', terrain: 'sand', buildingLevel: 1 },
    });
    const { families } = renderer.planTerrainEntries(
      [
        { q: 0, r: 0 },
        { q: 1, r: 0 },
        { q: 2, r: 0 },
        { q: 3, r: 0 },
      ],
      false,
    );
    expect(families).toContain('farm');
    // The retired plain lumberjack family is not asked for: a lumberjack on a wasted forest is the mixed one.
    expect(families).toContain('lumberjack_mixed');
    expect(families).not.toContain('lumberjack');
    expect(families).toContain('stavetower_sand');
  });

  it('counts a hex as sheltered from the wind drifts when something stands on it, not for its ground', () => {
    const tiles: Partial<Tile>[] = [
      { terrain: 'grass' },
      { terrain: 'sand' },
      { terrain: 'bog' },
      { terrain: 'grass', buildingType: 'farm', buildingLevel: 1 },
      { terrain: 'grass', buildingType: 'palisade' },
      { terrain: 'forest' },
      { terrain: 'mountain' },
      { terrain: 'grass', giant: { family: 'giantshrine', anchor: { q: 7, r: 0 }, part: 'C', orientation: 'E' } },
    ];
    const renderer = setup(Object.fromEntries(tiles.map((tile, q) => [`${q},0`, tile])));
    const { sheltered } = renderer.planTerrainEntries(tiles.map((_, q) => ({ q, r: 0 })), false);
    expect(sheltered.map((c) => c.q)).toEqual([3, 4, 5, 6, 7]);
  });

  it('draws a Harbour without its art as the plain coastal water of its hex, whole, and asks for the art', () => {
    // The fallback used to be cut in two like an unsplit tall building. Atlas frames are trimmed, so the cut put the water's top
    // face one hex too far north, above the water mesh, and smeared its sand skirt over the Harbour's own hex. The cut's own top half also kept the family from
    // being asked for, so the Harbour stayed like that for good.
    const model = new WorldModel();
    model.getTile = tileAt({ '0,0': { terrain: 'sea', isCoastalWater: true, orientation: 'E', variant: 0, buildingType: 'harbour', buildingLevel: 1 } });
    const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
    const coastal = new Texture({
      source: new TextureSource({ width: 256, height: 256 }),
      frame: new Rectangle(8, 8, 208, 158),
      orig: new Rectangle(0, 0, 200, 300),
      trim: new Rectangle(-4, 146, 208, 158),
    });
    renderer.textures = buildTileTextures([{ textures: {}, frameMeta: {}, clips: {} }]);
    renderer.textures.coastalBase.E = [coastal];

    const { baseEntries, topEntries, families } = renderer.planTerrainEntries([{ q: 0, r: 0 }], false);

    expect(families).toContain('harbour');

    expect(baseEntries.get('0,0')?.texture).toBe(coastal);
    expect(baseEntries.get('0,0')?.crop).toBeUndefined();
    expect(topEntries.size).toBe(0);
  });

  it('asks the loader for the drawn families once, then only for the ones that are new', () => {
    const renderer = setup();
    renderer.drawnFamilies = new Set(['farm', 'storagebuilding']);
    renderer.requestDrawnFamilies();
    expect(requestStaticFamilies).toHaveBeenCalledTimes(1);
    expect(requestStaticFamilies.mock.calls[0][0]).toEqual(['farm', 'storagebuilding']);

    renderer.requestDrawnFamilies();
    expect(requestStaticFamilies).toHaveBeenCalledTimes(1);

    renderer.drawnFamilies = new Set(['farm', 'sawmillriver']);
    renderer.requestDrawnFamilies();
    expect(requestStaticFamilies).toHaveBeenCalledTimes(2);
    expect(requestStaticFamilies.mock.calls[1][0]).toEqual(['sawmillriver']);
  });

  it('keeps a family pending until its pages are in, and forgets a failed request so the next rebuild asks again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const renderer = setup();
    requestStaticFamilies.mockRejectedValueOnce(new Error('offline'));
    renderer.drawnFamilies = new Set(['farm']);
    renderer.requestDrawnFamilies();
    expect(renderer.familiesPending.has('farm')).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(renderer.familiesPending.size).toBe(0);
    expect(renderer.familiesRequested.size).toBe(0);

    renderer.requestDrawnFamilies();
    expect(requestStaticFamilies).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('asks for nothing in world mode, which draws no tile art', () => {
    const model = new WorldModel();
    const renderer = new HexMapRenderer({ mode: 'world', worldModel: model } as never) as unknown as Internals;
    renderer.drawnFamilies = new Set(['farm']);
    renderer.requestDrawnFamilies();
    expect(requestStaticFamilies).not.toHaveBeenCalled();
  });

  it('on a settlement switch releases what the new view does not draw: out of the textures first, its animation pages after', () => {
    const renderer = setup();
    const sprite = { 'forest-top': true } as unknown;
    const textures = renderer.textures!;
    textures.top.farm = { E: [sprite as never] } as never;
    textures.top.reindeerherder = { E: [sprite as never] } as never;
    renderer.drawnFamilies = new Set(['storagebuilding']);
    renderer.familiesRequested = new Set(['farm', 'storagebuilding']);
    renderer.animUnitsRequested = new Set(['farm/E/3', 'storagebuilding/SE/1', 'forest_taiga/SE/0']);
    releaseStaticFamilies.mockImplementation((keep: ReadonlySet<string>) => {
      // The renderer keeps the families its view draws; the loader frees the rest and the renderer strips them in the same step.
      expect([...keep]).toEqual(['storagebuilding']);
      return ['farm'];
    });

    renderer.releaseUndrawnFamilies();

    expect(renderer.textures!.top.farm).toBeUndefined();
    expect(renderer.textures!.top.reindeerherder).toBeDefined();
    expect([...renderer.familiesRequested]).toEqual(['storagebuilding']);
    expect([...renderer.animUnitsRequested]).toEqual(['storagebuilding/SE/1', 'forest_taiga/SE/0']);
    expect(releaseAnimPagesNotFor).toHaveBeenCalledWith(['storagebuilding/SE/1', 'forest_taiga/SE/0']);
  });

  it('marks a release for the next settled rebuild when the settlement id changes, not on panning', () => {
    const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel(), settlementId: 'a' } as never);
    const internals = renderer as unknown as Internals;
    expect(internals.staticReleasePending).toBe(false);
    renderer.setSettlementId('a');
    expect(internals.staticReleasePending).toBe(false);
    renderer.setSettlementId('b');
    expect(internals.staticReleasePending).toBe(true);
  });
});

describe('HexMapRenderer giant rotation', () => {
  it('draws every hex of a wasted volcano in a view its wasted art ships, with no plain volcano art in the pack', () => {
    const anchor = { q: 0, r: 0 };
    const kept = ['SW', 'SE'] as const;
    for (const orientation of TILE_ORIENTATIONS) {
      const tiles = Object.fromEntries(
        giantCoverage(anchor).map(({ coord, part }) => [
          `${coord.q},${coord.r}`,
          { wasted: true, orientation, giant: { family: 'giantvolcano', anchor, part, orientation } } as Partial<Tile>,
        ]),
      );
      const renderer = setup(tiles);
      // The pack after 3D_assets#256: the grass volcano is gone, the wasted one ships only SW and SE.
      renderer.textures!.giants = {
        giantvolcano_wasted: Object.fromEntries(
          kept.map((o) => [o, Object.fromEntries(GIANT_PARTS.map((part) => [part, { height: 300, view: o }]))]),
        ),
      } as unknown as TileTextures['giants'];

      const { topEntries } = renderer.planTerrainEntries(
        giantCoverage(anchor).map(({ coord }) => coord),
        false,
      );

      const views = [...topEntries.values()].map((e) => (e.texture as { view: string }).view);
      expect(views).toHaveLength(GIANT_PARTS.length);
      expect(new Set(views).size).toBe(1);
      expect(kept).toContain(views[0]);
    }
  });
});
