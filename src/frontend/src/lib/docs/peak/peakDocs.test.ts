import { describe, expect, it } from 'vitest';
import { PEAK_CATALOGUE, PEAK_SNAPSHOT, competingLooks, connectedBySize, peakNamesInGroups, slotOfLook } from './peakDocs';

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
});
