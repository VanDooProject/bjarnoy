import { describe, expect, it } from 'vitest';
import { TILE_ORIENTATIONS } from '../../map/types';
import {
  PEAK_CATALOGUE,
  PEAK_SNAPSHOT,
  competingLooks,
  connectedBySize,
  coverageLevel,
  coverageVerdict,
  peakNamesInGroups,
  slotOfLook,
  startOrientation,
  worstCamera,
  type PeakCoverageHex,
  type PeakCoveragePiece,
} from './peakDocs';

describe('peakDocs', () => {
  it('has a snapshot entry for every catalogue piece and a look entry for every water look', () => {
    for (const [name, piece] of Object.entries(PEAK_CATALOGUE.pieces)) {
      expect(PEAK_SNAPSHOT.pieces[name], name).toBeDefined();
      expect(Boolean(PEAK_SNAPSHOT.looks[name]), name).toBe(Boolean(piece.waterBase));
    }
  });

  it('groups the connected pieces by hex count, ascending, in catalogue order', () => {
    const sizes = connectedBySize();
    expect(sizes.map((s) => s.hexes)).toEqual([1, 2, 3, 4, 7, 10, 12, 19]);
    expect(sizes.flatMap((s) => s.names).sort()).toEqual(peakNamesInGroups(['connected']).sort());
    for (const { hexes, names } of sizes) for (const name of names) expect(PEAK_CATALOGUE.pieces[name]!.hexes).toBe(hexes);
  });

  it('lists the other looks of a slot as the competing looks', () => {
    expect(competingLooks('peakt_cirque7').sort()).toEqual(['peakfall_ribbon7', 'peakspring_flower_snowmelt']);
    expect(competingLooks('peaks_pair')).toEqual([]);
    expect(slotOfLook('peakt_cirque7')?.id).toBe('flower_turn');
  });

  it('colours a rock share red under 45 %, amber from 45 % under 60 %, green from 60 %', () => {
    expect(coverageLevel(0.449)).toBe('low');
    expect(coverageLevel(0.45)).toBe('mid');
    expect(coverageLevel(0.599)).toBe('mid');
    expect(coverageLevel(0.6)).toBe('high');
    expect(coverageLevel(1)).toBe('high');
    expect(coverageLevel(0.5, { pieceMean: 0.5, hexFloor: 0.3, exemptHexes: 1 })).toBe('high');
  });

  it('names the failed criteria of a piece, and treats an exempt one as exempt', () => {
    const piece = (rule: PeakCoveragePiece['rule']) => ({ rule }) as PeakCoveragePiece;
    expect(coverageVerdict(piece({ exempt: true, meanOk: false, floorOk: false, pass: true }))).toEqual({
      verdict: 'exempt', meanFails: false, floorFails: false,
    });
    expect(coverageVerdict(piece({ exempt: false, meanOk: true, floorOk: true, pass: true })).verdict).toBe('pass');
    expect(coverageVerdict(piece({ exempt: false, meanOk: false, floorOk: true, pass: false }))).toEqual({
      verdict: 'fail', meanFails: true, floorFails: false,
    });
    expect(coverageVerdict(piece({ exempt: false, meanOk: true, floorOk: false, pass: false }))).toMatchObject({
      meanFails: false, floorFails: true,
    });
  });

  it('finds the worst camera of a hex without its exit-facing cameras', () => {
    const hex = {
      rockByCamera: { SE: 0.5, E: 0.2, NE: 0.7, NW: 0.4, W: 0.9, SW: 0.6 },
      archCameras: ['E'],
    } as unknown as PeakCoverageHex;
    expect(worstCamera(hex)).toEqual({ camera: 'NW', value: 0.4 });
    expect(worstCamera({ ...hex, archCameras: ['SE', 'E', 'NE', 'NW', 'W', 'SW'] })).toBeNull();
  });

  it('only lists catalogue pieces in the coverage block', () => {
    for (const name of Object.keys(PEAK_SNAPSHOT.coverage.pieces)) {
      expect(PEAK_CATALOGUE.pieces[name], name).toBeDefined();
    }
  });
});

describe('startOrientation', () => {
  it("opens a water look on its first fully readable turn, a piece without readability on SE", () => {
    const rated = Object.entries(PEAK_SNAPSHOT.looks).find(([, l]) => l.readability)!;
    const [name, look] = rated;
    const full = TILE_ORIENTATIONS.find((c) => look.readability![c]?.rating === 'full');
    expect(startOrientation(name)).toBe(full ?? TILE_ORIENTATIONS.find((c) => look.readability![c]?.rating === 'good'));
    expect(look.readability![startOrientation(name)]!.rating).not.toBe('none');
    expect(startOrientation('peaksc_massif19')).toBe('SE');
    expect(startOrientation('peakt_gorge1')).toBe('SE');
  });
});
