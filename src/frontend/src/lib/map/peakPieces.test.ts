import { describe, expect, it } from 'vitest';
import { isoGridPosition } from '../hex/geometry';
import type { AtlasGiantPlacement } from './atlas';
import {
  classifyPeakFrames,
  PEAK_ART_FAMILY,
  PEAK_ROTATION_ORIENTATION,
  peakArtFootprint,
  peakCoverage,
  peakHexKey,
  peakPartFor,
  type PeakPlacement,
} from './peakPieces';
import { TILE_ORIENTATIONS, type TileOrientation } from './types';

const meta = (hex: [number, number], part: [number, number] = hex): AtlasGiantPlacement => ({
  part: `q${part[0]}_r${part[1]}`,
  axial: part,
  hex,
  offset: [150 * hex[0], Math.round(92 * (hex[1] + hex[0] / 2))],
});

// `peaksc_pair`'s part offsets per camera, as `render_script.py` wrote them into `top/peaksc_pair.giant.json` for a sandbox
// render of 3D_assets main: the `hex` the art says each part lands on, and the canvas `offset` it measured there.
const PAIR_SIDECAR: Record<TileOrientation, { hex: [number, number]; offset: [number, number] }> = {
  E: { hex: [0, 1], offset: [0, 92] },
  NE: { hex: [-1, 1], offset: [-150, 46] },
  NW: { hex: [-1, 0], offset: [-150, -46] },
  W: { hex: [0, -1], offset: [0, -92] },
  SW: { hex: [1, -1], offset: [150, -46] },
  SE: { hex: [1, 0], offset: [150, 46] },
};

describe('the art contract against the game lattice', () => {
  it('a part offset by `hex` from the anchor is drawn where the render measured it (`offset`), at both column parities', () => {
    // isoGridPosition is the renderer's own hex placement; at w 200 the lattice is 150 px a column, 92 a row (the 50 % render).
    for (const anchor of [{ q: 0, r: 0 }, { q: 3, r: -2 }]) {
      const at = isoGridPosition(anchor, 200, 92);
      for (const o of TILE_ORIENTATIONS) {
        const { hex, offset } = PAIR_SIDECAR[o];
        const p = isoGridPosition({ q: anchor.q + hex[0], r: anchor.r + hex[1] }, 200, 92);
        expect([p.x - at.x, p.y - at.y]).toEqual(offset);
      }
    }
  });

  it('turns a piece through all six cameras, one per rotation', () => {
    expect([...PEAK_ROTATION_ORIENTATION].sort()).toEqual([...TILE_ORIENTATIONS].sort());
  });
});

describe('classifyPeakFrames', () => {
  it('indexes a part by the map offset in its `bjarnoy.giant.hex`, not by the build-frame token in its name', () => {
    const parts = classifyPeakFrames([
      { name: 'peaksc_pair_E_level000_part_q0_r0', family: 'peaksc_pair', giant: meta([0, 0]), value: 'E0' },
      { name: 'peaksc_pair_E_level000_part_q1_r0', family: 'peaksc_pair', giant: meta([0, 1], [1, 0]), value: 'E1' },
      { name: 'peaksc_pair_NW_level000_part_q1_r0', family: 'peaksc_pair', giant: meta([-1, 0], [1, 0]), value: 'NW1' },
    ]);
    expect(parts.peaksc_pair!.E.get(peakHexKey(0, 1))).toBe('E1');
    expect(parts.peaksc_pair!.E.get(peakHexKey(1, 0))).toBeUndefined();
    expect(parts.peaksc_pair!.NW.get(peakHexKey(-1, 0))).toBe('NW1');
    expect(peakArtFootprint(parts, 'peaksc_pair', 'E')).toEqual(['0,0', '0,1']);
  });

  it('leaves animation frames, rest images and higher art levels out of the static parts', () => {
    const parts = classifyPeakFrames([
      { name: 'peakfall_saddle3_E_level000_part_q0_r0_f00', family: 'peakfall_saddle3', giant: meta([0, 0]), value: 'f' },
      { name: 'peakfall_saddle3_E_level000_part_q0_r0_rest', family: 'peakfall_saddle3', giant: meta([0, 0]), value: 'rest' },
      { name: 'peakfall_saddle3_E_level001_part_q0_r0', family: 'peakfall_saddle3', giant: meta([0, 0]), value: 'l1' },
    ]);
    expect(parts.peakfall_saddle3).toBeUndefined();
  });
});

describe('peakCoverage / peakPartFor', () => {
  const pair: PeakPlacement = {
    piece: 'peaksc_pair',
    anchor: { q: 4, r: 2 },
    orientation: 'E',
    cells: [{ q: 4, r: 2 }, { q: 4, r: 3 }],
    exits: [],
  };
  const spring: PeakPlacement = {
    piece: 'peakspring_seep',
    anchor: { q: 8, r: 0 },
    orientation: 'SE',
    cells: [{ q: 8, r: 0 }],
    exits: [{ cell: { q: 8, r: 0 }, direction: 'W' }],
    outflow: { cell: { q: 8, r: 0 }, direction: 'E' },
    bases: [{ cell: { q: 8, r: 0 }, family: 'peakspring_seep_base', orientation: 'SE' }],
  };

  it('gives every covered hex its offset from the anchor, and the base override only to its own hex', () => {
    const coverage = peakCoverage([pair, spring]);
    expect(coverage.size).toBe(3);
    expect(coverage.get('4,3')).toMatchObject({ placement: pair, hex: { q: 0, r: 1 } });
    expect(coverage.get('4,3')!.base).toBeUndefined();
    expect(coverage.get('8,0')!.base).toEqual(spring.bases![0]);
  });

  it('keeps the first piece on a hex two placements claim', () => {
    const other: PeakPlacement = { ...pair, piece: 'peaksc_line', anchor: { q: 4, r: 3 }, cells: [{ q: 4, r: 3 }] };
    expect(peakCoverage([pair, other]).get('4,3')!.placement).toBe(pair);
  });

  it('resolves a covered hex to its part in the piece camera, and to nothing where the pack lacks the frame', () => {
    const parts = classifyPeakFrames([
      { name: 'peaksc_pair_E_level000_part_q0_r0', family: 'peaksc_pair', giant: meta([0, 0]), value: 'E0' },
      { name: 'peaksc_pair_E_level000_part_q1_r0', family: 'peaksc_pair', giant: meta([0, 1], [1, 0]), value: 'E1' },
    ]);
    const coverage = peakCoverage([pair, { ...pair, orientation: 'W', anchor: { q: 0, r: 0 }, cells: [{ q: 0, r: 0 }] }]);
    expect(peakPartFor(parts, coverage.get('4,2')!)).toBe('E0');
    expect(peakPartFor(parts, coverage.get('4,3')!)).toBe('E1');
    // The pair's W frames are not in this pack.
    expect(peakPartFor(parts, coverage.get('0,0')!)).toBeUndefined();
  });

  it('draws nothing for a piece the art table does not name', () => {
    const parts = classifyPeakFrames([
      { name: 'peaksc_new_E_level000_part_q0_r0', family: 'peaksc_new', giant: meta([0, 0]), value: 'x' },
    ]);
    const coverage = peakCoverage([{ ...pair, piece: 'peaksc_new', cells: [pair.anchor] }]);
    expect(PEAK_ART_FAMILY.peaksc_new).toBeUndefined();
    expect(peakPartFor(parts, coverage.get('4,2')!)).toBeUndefined();
  });
});
