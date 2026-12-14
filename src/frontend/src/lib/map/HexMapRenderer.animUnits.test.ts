// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TileTextures } from './textures';

const requestAnimUnits = vi.fn();
const requestPackAnimUnits = vi.fn();
const unloadAnimAtlases = vi.fn();
const unloadPackAnimAtlases = vi.fn();
vi.mock('./textures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./textures')>()),
  requestAnimUnits: (units: Iterable<string>, ...rest: unknown[]) => requestAnimUnits([...units], ...rest),
  requestPackAnimUnits: (pack: string, units: Iterable<string>, ...rest: unknown[]) => requestPackAnimUnits(pack, [...units], ...rest),
  unloadAnimAtlases: () => unloadAnimAtlases(),
  unloadPackAnimAtlases: (pack: string) => unloadPackAnimAtlases(pack),
}));

const { HexMapRenderer } = await import('./HexMapRenderer');
const { WorldModel } = await import('./WorldModel');
const { buildTileTextures } = await import('./textures');

interface Internals {
  textures: TileTextures | null;
  animationsEnabled: boolean;
  drawnAnimUnits: Set<string>;
  animUnitsRequested: Set<string>;
  wastedAnimActive: boolean;
  requestDrawnAnimUnits(): void;
  syncAnimationAtlases(): void;
}

function setup() {
  const model = new WorldModel();
  const revealed = { value: false };
  model.isWastedRevealed = () => revealed.value;
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
  renderer.textures = buildTileTextures([{ textures: {}, frameMeta: {}, clips: {} }]);
  renderer.animationsEnabled = true;
  const draw = (...units: string[]) => {
    renderer.drawnAnimUnits = new Set(units);
    renderer.requestDrawnAnimUnits();
  };
  return { renderer, revealed, draw };
}

describe('HexMapRenderer animation units', () => {
  beforeEach(() => {
    for (const fn of [requestAnimUnits, requestPackAnimUnits, unloadAnimAtlases, unloadPackAnimAtlases]) fn.mockReset();
    requestAnimUnits.mockResolvedValue(undefined);
    requestPackAnimUnits.mockResolvedValue(undefined);
  });

  it('requests the drawn units once, then only the units that are new', () => {
    const { draw } = setup();
    draw('forest_taiga/SE', 'sawmill/E');
    expect(requestAnimUnits).toHaveBeenCalledTimes(1);
    expect(requestAnimUnits.mock.calls[0][0]).toEqual(['forest_taiga/SE', 'sawmill/E']);

    draw('forest_taiga/SE', 'sawmill/E');
    expect(requestAnimUnits).toHaveBeenCalledTimes(1);

    draw('forest_taiga/SE', 'mill/NW');
    expect(requestAnimUnits).toHaveBeenCalledTimes(2);
    expect(requestAnimUnits.mock.calls[1][0]).toEqual(['mill/NW']);
  });

  it('requests nothing while animations are off', () => {
    const { renderer, draw } = setup();
    renderer.animationsEnabled = false;
    draw('forest_taiga/SE');
    expect(requestAnimUnits).not.toHaveBeenCalled();
    expect(renderer.animUnitsRequested.size).toBe(0);
  });

  it('asks again after animations are turned off and on', async () => {
    const { renderer, draw } = setup();
    draw('forest_taiga/SE');
    renderer.animationsEnabled = false;
    renderer.syncAnimationAtlases();
    await Promise.resolve();
    expect(unloadAnimAtlases).toHaveBeenCalledTimes(1);
    expect(unloadPackAnimAtlases).toHaveBeenCalledWith('wasted');
    expect(renderer.animUnitsRequested.size).toBe(0);

    renderer.animationsEnabled = true;
    draw('forest_taiga/SE');
    expect(requestAnimUnits).toHaveBeenCalledTimes(2);
  });

  it('feeds the wasted pack every requested unit on reveal, and each later unit too', () => {
    const { revealed, draw } = setup();
    draw('forest_taiga/SE');
    expect(requestPackAnimUnits).not.toHaveBeenCalled();

    revealed.value = true;
    draw('forest_taiga/SE', 'sawmill/E');
    expect(requestAnimUnits.mock.calls.at(-1)![0]).toEqual(['sawmill/E']);
    expect(requestPackAnimUnits).toHaveBeenCalledTimes(1);
    expect(requestPackAnimUnits.mock.calls[0][0]).toBe('wasted');
    expect(requestPackAnimUnits.mock.calls[0][1]).toEqual(['forest_taiga/SE', 'sawmill/E']);

    draw('forest_taiga/SE', 'sawmill/E', 'mill/NW');
    expect(requestPackAnimUnits).toHaveBeenCalledTimes(2);
    expect(requestPackAnimUnits.mock.calls[1][1]).toEqual(['mill/NW']);
  });

  it('forgets units whose request failed, so the next rebuild asks again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { renderer, draw } = setup();
    requestAnimUnits.mockRejectedValueOnce(new Error('offline'));
    draw('forest_taiga/SE');
    await new Promise((r) => setTimeout(r, 0));
    expect(renderer.animUnitsRequested.size).toBe(0);
    draw('forest_taiga/SE');
    expect(requestAnimUnits).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
