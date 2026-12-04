import { describe, expect, it } from 'vitest';
import { isoGridPosition } from '../../hex/geometry';
import type { AtlasFrameRect, AtlasFrameWithMeta } from '../../map/atlas';
import { TILE_ORIENTATIONS } from '../../map/types';
import { PEAK_CATALOGUE } from './peakDocs';
import {
  PEAK_TILE_W,
  PEAK_TOP_FACE_H,
  contractOffset,
  peakPieceLayout,
  peakPieceParts,
  type PeakArtLookups,
  type PeakPart,
} from './peakArt';

function rect(tag: string, sourceH = 300, h = 120): AtlasFrameRect {
  return {
    webpUrl: tag,
    frame: { x: 0, y: 0, w: 200, h },
    pageSize: { w: 1000, h: 1000 },
    sourceSize: { w: 200, h: sourceH },
    spriteSourceSize: { x: 0, y: sourceH - h, w: 200, h },
  };
}

function partFrame(piece: string, cam: string, part: string, hex: [number, number]): AtlasFrameWithMeta {
  return {
    name: `${piece}_${cam}_level000_part_${part}`,
    rect: rect(`${piece}:${part}`),
    meta: { family: piece, layer: 'top', giant: { part, axial: [0, 0], hex, offset: contractOffset(...hex) } },
  };
}

describe('contract offset vs the game geometry', () => {
  it('equals the difference of the iso origins for every hex offset of a 19-hex footprint, from any anchor', () => {
    const offsets: [number, number][] = [];
    for (let dq = -2; dq <= 2; dq++)
      for (let dr = -2; dr <= 2; dr++) if (Math.abs(dq + dr) <= 2) offsets.push([dq, dr]);
    expect(offsets).toHaveLength(19);
    for (const anchor of [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 3, r: -2 }, { q: -2, r: 5 }]) {
      const a = isoGridPosition(anchor, PEAK_TILE_W, PEAK_TOP_FACE_H);
      for (const [dq, dr] of offsets) {
        const g = isoGridPosition({ q: anchor.q + dq, r: anchor.r + dr }, PEAK_TILE_W, PEAK_TOP_FACE_H);
        expect([g.x - a.x, g.y - a.y]).toEqual(contractOffset(dq, dr));
      }
    }
  });
});

describe('peakPieceParts', () => {
  const frames = [
    partFrame('peaks_pair', 'SE', 'q0_r0', [0, 0]),
    partFrame('peaks_pair', 'SE', 'q1_r0', [1, 0]),
    partFrame('peaks_pair', 'W', 'q0_r0', [0, 0]),
  ];
  const lookups: PeakArtLookups = {
    framesByPrefix: (prefix) => frames.filter((f) => f.name.startsWith(prefix)),
    frame: (name) => rect(name),
  };

  it('is undefined when the piece has no part frame in that orientation', () => {
    expect(peakPieceParts('peaks_pair', 'E', PEAK_CATALOGUE, lookups)).toBeUndefined();
    expect(peakPieceParts('peaks_twin', 'SE', PEAK_CATALOGUE, lookups)).toBeUndefined();
  });

  it('places each part by its giant.hex and gives it the grass base of the orientation', () => {
    const parts = peakPieceParts('peaks_pair', 'SE', PEAK_CATALOGUE, lookups)!;
    expect(parts.map((p) => p.hex)).toEqual([{ q: 0, r: 0 }, { q: 1, r: 0 }]);
    expect(parts.map((p) => p.base?.webpUrl)).toEqual(['grasstile_SE_base', 'grasstile_SE_base']);
  });

  it('gives the part named by waterBase.part the water look family base instead of the grass base', () => {
    const name = 'peakfall_ribbon7';
    const waterBase = PEAK_CATALOGUE.pieces[name]!.waterBase!;
    const other = waterBase.part === 'q0_r0' ? 'q1_r0' : 'q0_r0';
    const ribbon: AtlasFrameWithMeta[] = [
      partFrame(name, 'SE', waterBase.part, [0, 1]),
      partFrame(name, 'SE', other, [1, 0]),
    ];
    const parts = peakPieceParts(name, 'SE', PEAK_CATALOGUE, { framesByPrefix: () => ribbon, frame: (n) => rect(n) })!;
    expect(parts[0]!.base?.webpUrl).toBe(`${waterBase.family}_SE_base`);
    expect(parts[1]!.base?.webpUrl).toBe('grasstile_SE_base');
  });

  it('uses every orientation name the map knows', () => {
    expect(TILE_ORIENTATIONS).toHaveLength(6);
  });
});

describe('peakPieceLayout', () => {
  const part = (q: number, r: number): PeakPart => ({
    hex: { q, r },
    top: rect(`top:${q},${r}`, 400, 260),
    base: rect(`base:${q},${r}`),
  });

  it('draws every base before every top, each back to front', () => {
    const { sprites } = peakPieceLayout([part(1, 0), part(0, 1), part(0, 0), part(-1, 1)]);
    const kinds = sprites.map((s) => s.kind);
    expect(kinds).toEqual(['base', 'base', 'base', 'base', 'top', 'top', 'top', 'top']);
    for (const kind of ['base', 'top'] as const) {
      const ofKind = sprites.filter((s) => s.kind === kind);
      const origins = ofKind.map((s) => s.rect.webpUrl.replace(/^\w+:/, ''));
      // back to front: by the hex's own iso y, then x
      const key = (c: string) => {
        const [q, r] = c.split(',').map(Number) as [number, number];
        const g = isoGridPosition({ q, r }, PEAK_TILE_W, PEAK_TOP_FACE_H);
        return [g.y, g.x];
      };
      const keys = origins.map(key);
      expect(keys).toEqual([...keys].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!));
    }
  });

  it('puts a hex base on its own 200x300 canvas and its top flush with the canvas bottom', () => {
    const { sprites } = peakPieceLayout([part(0, 0)]);
    const base = sprites.find((s) => s.kind === 'base')!;
    const top = sprites.find((s) => s.kind === 'top')!;
    // base canvas starts 140 above the top face; the 120-high base frame sits at the canvas bottom (y 180..300)
    expect(base.box).toEqual({ left: 0, top: -140 + 180, width: 200, height: 120 });
    // a 400-high source: nativeY 300 - 400 = -100, then the 260-high frame sits at spriteSourceSize.y 140
    expect(top.box.top + top.box.height).toBe(-140 + 300);
    expect(top.box.width).toBe(200);
  });

  it('bounds cover every sprite', () => {
    const { sprites, bounds } = peakPieceLayout([part(0, 0), part(1, 0), part(0, 1)]);
    for (const s of sprites) {
      expect(s.box.left).toBeGreaterThanOrEqual(bounds.minX);
      expect(s.box.top).toBeGreaterThanOrEqual(bounds.minY);
      expect(s.box.left + s.box.width).toBeLessThanOrEqual(bounds.minX + bounds.width);
      expect(s.box.top + s.box.height).toBeLessThanOrEqual(bounds.minY + bounds.height);
    }
  });
});
