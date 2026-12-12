// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Texture } from 'pixi.js';
import type { LoadedAtlas } from './atlas';
import type { PeakPlacement } from './peakPieces';
import type { RiverTile, Tile } from './types';

const loadPackAtlases = vi.fn();
vi.mock('./textures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./textures')>()),
  loadPackAtlases: (pack: string) => loadPackAtlases(pack),
}));

const { HexMapRenderer } = await import('./HexMapRenderer');
const { WorldModel } = await import('./WorldModel');
const { buildTileTextures } = await import('./textures');

const fakeTexture = (name: string) => ({ label: name, height: 900 }) as unknown as Texture;
const label = (t: Texture | undefined) => (t as unknown as { label: string } | undefined)?.label;

/** `peak-terrain` stand-in: `peaksc_pair` in camera E only, and the seep look with its outflow base. */
function peakAtlas({ withSeepBase = true } = {}): LoadedAtlas {
  const atlas: LoadedAtlas = { textures: {}, frameMeta: {}, clips: {} };
  const part = (name: string, family: string, hex: [number, number]) => {
    atlas.textures[name] = fakeTexture(name);
    atlas.frameMeta[name] = { family, layer: 'top', giant: { part: 'q0_r0', axial: [0, 0], hex, offset: [0, 0] } };
  };
  part('peaksc_pair_E_level000_part_q0_r0', 'peaksc_pair', [0, 0]);
  part('peaksc_pair_E_level000_part_q1_r0', 'peaksc_pair', [0, 1]);
  part('peakspring_seep_SE_level000_part_q0_r0', 'peakspring_seep', [0, 0]);
  if (withSeepBase) {
    atlas.textures.peakspring_seep_base_SE_base = fakeTexture('peakspring_seep_base_SE_base');
    atlas.frameMeta.peakspring_seep_base_SE_base = { family: 'peakspring_seep_base', layer: 'base' };
  }
  return atlas;
}

const pair: PeakPlacement = { piece: 'peaksc_pair', anchor: { q: 0, r: 0 }, orientation: 'E', cells: [{ q: 0, r: 0 }, { q: 0, r: 1 }], exits: [] };
// Same piece in camera W, whose frames the stand-in pack lacks.
const pairW: PeakPlacement = { ...pair, anchor: { q: 5, r: 0 }, orientation: 'W', cells: [{ q: 5, r: 0 }] };
const seep: PeakPlacement = {
  piece: 'peakspring_seep',
  anchor: { q: 2, r: 2 },
  orientation: 'SE',
  cells: [{ q: 2, r: 2 }],
  exits: [],
  outflow: { cell: { q: 2, r: 2 }, direction: 'E' },
  bases: [{ cell: { q: 2, r: 2 }, family: 'peakspring_seep_base', orientation: 'SE' }],
};
const spring: RiverTile = { q: 2, r: 2, shape: 'spring', inDirections: [], outDirection: 'E', width: 'stream' };

type Plan = { kind: string; top?: Texture; base?: Texture };
interface Internals {
  textures: ReturnType<typeof buildTileTextures> | null;
  peakPackLoaded: boolean;
  terrainArtPlanAt(c: { q: number; r: number }, tile: Tile, river: RiverTile | undefined): Plan;
  baseArtOf(c: { q: number; r: number }, plan: Plan): { texture: Texture };
  maybeLoadPeakPack(): void;
}

function setup(style: 'peak' | 'singleTile', atlas = peakAtlas()) {
  const model = new WorldModel();
  model.setMountainStyle(style);
  model.addPeakPlacements([pair, pairW, seep]);
  model.setRiverTiles([spring]);
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
  renderer.textures = buildTileTextures([atlas]);
  renderer.peakPackLoaded = true;
  const plan = (q: number, r: number) => renderer.terrainArtPlanAt({ q, r }, model.getTile(q, r), model.getRiverTile(q, r));
  return { model, renderer, plan };
}

describe('HexMapRenderer peak pieces', () => {
  let warn: { mock: { calls: unknown[][] }; mockRestore(): void };
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPackAtlases.mockReset();
    loadPackAtlases.mockReturnValue(new Promise(() => {}));
  });
  afterEach(() => warn.mockRestore());

  it('draws each covered hex of a peak world with its own part as the top', () => {
    const { plan } = setup('peak');
    expect(plan(0, 0)).toMatchObject({ kind: 'peak' });
    expect(label(plan(0, 0).top)).toBe('peaksc_pair_E_level000_part_q0_r0');
    expect(label(plan(0, 1).top)).toBe('peaksc_pair_E_level000_part_q1_r0');
  });

  it('draws the look and its outflow base on the spring hex instead of the river spring art', () => {
    const { plan, renderer } = setup('peak');
    const p = plan(2, 2);
    expect(p.kind).toBe('peak');
    expect(label(p.top)).toBe('peakspring_seep_SE_level000_part_q0_r0');
    expect(label(renderer.baseArtOf({ q: 2, r: 2 }, p).texture)).toBe('peakspring_seep_base_SE_base');
  });

  it('draws a hex whose part frame is missing single-tile, and logs it once', () => {
    const { plan } = setup('peak');
    expect(plan(5, 0).kind).not.toBe('peak');
    plan(5, 0);
    const lines = warn.mock.calls.filter(([m]: unknown[]) => String(m).includes('hex 5,0'));
    expect(lines).toHaveLength(1);
    expect(String(lines[0]![0])).toContain('part 0,0 of peaksc_pair (W)');
  });

  it('keeps the spring hex on the river spring art when the look base is missing', () => {
    const { plan } = setup('peak', peakAtlas({ withSeepBase: false }));
    expect(plan(2, 2).kind).toBe('river');
  });

  it('draws everything single-tile on a singleTile world, whatever the placements', () => {
    const { plan } = setup('singleTile');
    expect(plan(0, 0).kind).not.toBe('peak');
    expect(plan(2, 2).kind).toBe('river');
  });

  it('draws a giant mountain on a covered hex with the peak part, not the 7-hex giant art', () => {
    const giantOn = (style: 'peak' | 'singleTile', family: NonNullable<Tile['giant']>['family'], q = 0) => {
      const { model, renderer } = setup(style);
      const tile = { ...model.getTile(q, 0), giant: { family, anchor: { q, r: 0 }, part: 'C', orientation: 'E' } } as Tile;
      return { plan: renderer.terrainArtPlanAt({ q, r: 0 }, tile, undefined) };
    };
    const { plan: peak } = giantOn('peak', 'giantmountain');
    expect(peak.kind).toBe('peak');
    expect(label(peak.top)).toBe('peaksc_pair_E_level000_part_q0_r0');
    // A covered hex whose part frame is missing keeps the giant art.
    expect(giantOn('peak', 'giantmountain', 5).plan.kind).toBe('giant');
    expect(giantOn('singleTile', 'giantmountain').plan.kind).toBe('giant');
    expect(giantOn('peak', 'giantshrine').plan.kind).toBe('giant');
  });

  it('loads the peak pack on a peak world only', () => {
    setup('singleTile').renderer.maybeLoadPeakPack();
    expect(loadPackAtlases).not.toHaveBeenCalled();
    setup('peak').renderer.maybeLoadPeakPack();
    expect(loadPackAtlases).toHaveBeenCalledWith('peak');
  });
});
