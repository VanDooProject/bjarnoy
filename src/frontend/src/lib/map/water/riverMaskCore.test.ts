import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadBaseCanvases } from '../../../../build/waterDryMasks';
import { SOURCE_H, SOURCE_W, type Canvas } from './dryMaskCore';
import { CAMP_FAMILIES } from '../campPlacement';
import { TILE_ORIENTATIONS } from '../types';
import peakCatalogue from '../../../../../shared/peak-catalogue.json';
import { hasRiverWater, isRiverWater, RIVER_MASK_MIN_TEXELS, riverMaskHalf, riverTexelCount } from './riverMaskCore';

const HALF_W = SOURCE_W / 2;

function paint(c: Canvas, rect: { x: number; y: number; w: number; h: number }, [r, g, b]: [number, number, number], a = 255): void {
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = (y * SOURCE_W + x) * 4;
      c[i] = r;
      c[i + 1] = g;
      c[i + 2] = b;
      c[i + 3] = a;
    }
  }
}

function blank(): Uint8Array {
  return new Uint8Array(SOURCE_W * SOURCE_H * 4);
}

function maskAt(mask: Uint8Array, x: number, y: number): number {
  return mask[(y >> 1) * HALF_W + (x >> 1)];
}

describe('isRiverWater', () => {
  it('accepts navy river water and cyan stream water', () => {
    expect(isRiverWater(16, 56, 110, 255)).toBe(true);
    expect(isRiverWater(72, 150, 176, 255)).toBe(true);
  });

  it('rejects grass, sand, rock and transparent pixels', () => {
    expect(isRiverWater(70, 120, 50, 255)).toBe(false);
    expect(isRiverWater(210, 190, 140, 255)).toBe(false);
    expect(isRiverWater(120, 120, 124, 255)).toBe(false);
    expect(isRiverWater(16, 56, 110, 0)).toBe(false);
  });
});

describe('riverMaskHalf', () => {
  it('marks a water patch and nothing around it', () => {
    const c = blank();
    paint(c, { x: 0, y: 100, w: SOURCE_W, h: 100 }, [70, 120, 50]);
    paint(c, { x: 60, y: 130, w: 40, h: 30 }, [16, 56, 110]);
    const mask = riverMaskHalf(c);
    expect(maskAt(mask, 80, 145)).toBe(255);
    expect(maskAt(mask, 20, 145)).toBe(0);
    expect(maskAt(mask, 80, 180)).toBe(0);
    expect(riverTexelCount(c)).toBe(40 * 30);
  });

  it('keeps cyan stream water and drops green, grey and sand', () => {
    const c = blank();
    paint(c, { x: 0, y: 100, w: 20, h: 20 }, [72, 150, 176]);
    paint(c, { x: 40, y: 100, w: 20, h: 20 }, [70, 120, 50]);
    paint(c, { x: 80, y: 100, w: 20, h: 20 }, [120, 120, 124]);
    paint(c, { x: 120, y: 100, w: 20, h: 20 }, [210, 190, 140]);
    const mask = riverMaskHalf(c);
    expect(maskAt(mask, 10, 110)).toBe(255);
    expect(maskAt(mask, 50, 110)).toBe(0);
    expect(maskAt(mask, 90, 110)).toBe(0);
    expect(maskAt(mask, 130, 110)).toBe(0);
  });

  it('fills a render-dither pinhole inside the water', () => {
    const c = blank();
    paint(c, { x: 60, y: 130, w: 40, h: 30 }, [16, 56, 110]);
    paint(c, { x: 80, y: 144, w: 1, h: 1 }, [70, 120, 50]);
    expect(maskAt(riverMaskHalf(c), 80, 144)).toBe(255);
  });
});

// The camps that stand on a river and bring their own river base: every one needs a river mask, or its channel stays flat.
const RIVER_CAMP_FAMILIES = CAMP_FAMILIES.filter((f) => f.ground === 'riverStraight').map((f) => f.family);

describe('hasRiverWater', () => {
  it('lets the base frames of every river camp in', () => {
    expect(RIVER_CAMP_FAMILIES).toEqual(expect.arrayContaining(['bearrapids', 'otterslide']));
    for (const family of RIVER_CAMP_FAMILIES) expect(hasRiverWater(`${family}_E_level000_base`), family).toBe(true);
  });

  it('lets river, creek, creek-mouth, river-building and river-camp frames in, and keeps frozen, lava and plain lakes out', () => {
    for (const n of ['rivertile_bend60_loop_E_base', 'bogcreek_bend_E_base', 'boglake_mouth_E_variant001_base', 'sawmill_E_base', 'sawmillbend60_E_level000_base', 'cropmillbend_E_level000_base', 'riverbridge_W_level001_base', 'bearrapids_E_level000_base', 'otterslide_E_level000_base', 'otterslide_SE_level001_base'])
      expect(hasRiverWater(n), n).toBe(true);
    for (const n of ['frozenriver_E_base', 'lavastream_E_base', 'boglake_E_variant001_base', 'boglake_inlet_E_variant001_base', 'watertile_E_base'])
      expect(hasRiverWater(n), n).toBe(false);
  });
});

// The bases a peak water look draws under the river hex it stands on: every look's outflow base (springs, tarns, waterfall
// pools) and the gorge base. The river flow runs on that hex, so each needs a river mask, or its stream stays flat.
const PEAK_WATER_BASES = [...peakCatalogue.looks.map((look) => look.base), peakCatalogue.gorge.base];

describe('hasRiverWater of peak water bases', () => {
  it('lets every peak water look base in and keeps the plain range bases out', () => {
    expect(PEAK_WATER_BASES.length).toBeGreaterThan(1);
    for (const base of PEAK_WATER_BASES) expect(hasRiverWater(`${base}_E_base`), base).toBe(true);
    for (const piece of peakCatalogue.pieces) if (piece.base) expect(hasRiverWater(`${piece.base}_E_base`), piece.base).toBe(false);
  });
});

// The vendored atlas is a gitignored submodule: absent where it was not checked out, then the check is skipped.
const vendored = existsSync(resolve(__dirname, '../../../../vendor/bg_assets_hextile/atlas/terrain-4.json'));

describe('river masks of the vendored art', () => {
  it.skipIf(!vendored)('are non-trivial for the loop, the meander and the bog creek bend', async () => {
    const bases = await loadBaseCanvases();
    for (const name of ['rivertile_bend60_loop_E_base', 'rivertile_small_bend120_meander_E_base', 'bogcreek_bend_E_base']) {
      const frame = bases.get(name) ?? [...bases.entries()].find(([n]) => n.startsWith(name.replace('_base', '')))?.[1];
      expect(frame, name).toBeDefined();
      const mask = riverMaskHalf(frame!.canvas);
      const water = mask.reduce((n, v) => n + (v >= 128 ? 1 : 0), 0);
      expect(water, name).toBeGreaterThan(200);
      expect(water, name).toBeLessThan(mask.length / 2);
    }
  }, 120_000);

  // A river camp stands on its river and brings its own base with the channel painted in; without a mask that water
  // stays a flat painting next to the animated river around it.
  it.skipIf(!vendored)('cover the painted channel of every river camp base', async () => {
    const bases = await loadBaseCanvases();
    const camps = [...bases.entries()].filter(([n]) => n.endsWith('_base') && RIVER_CAMP_FAMILIES.some((f) => n.startsWith(`${f}_`)));
    expect(new Set(camps.map(([n]) => n.split('_')[0]))).toEqual(new Set(RIVER_CAMP_FAMILIES));
    for (const [name, { canvas }] of camps) {
      expect(hasRiverWater(name), name).toBe(true);
      expect(riverTexelCount(canvas), name).toBeGreaterThanOrEqual(RIVER_MASK_MIN_TEXELS);
      const water = riverMaskHalf(canvas).reduce((n, v) => n + (v >= 128 ? 1 : 0), 0);
      expect(water, name).toBeGreaterThan(200);
    }
  }, 120_000);

  it.skipIf(!vendored)('cover the stream of every peak water look base, from every camera', async () => {
    const bases = await loadBaseCanvases();
    for (const base of PEAK_WATER_BASES) {
      for (const orientation of TILE_ORIENTATIONS) {
        const name = `${base}_${orientation}_base`;
        const frame = bases.get(name);
        expect(frame, name).toBeDefined();
        expect(riverTexelCount(frame!.canvas), name).toBeGreaterThanOrEqual(RIVER_MASK_MIN_TEXELS);
        const water = riverMaskHalf(frame!.canvas).reduce((n, v) => n + (v >= 128 ? 1 : 0), 0);
        expect(water, name).toBeGreaterThan(100);
      }
    }
  }, 120_000);
});
