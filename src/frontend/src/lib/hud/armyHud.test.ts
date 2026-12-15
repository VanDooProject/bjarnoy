import { describe, expect, it } from 'vitest';
import { armyHudLine, armyHudLines, armyLinesSignature, fitBuildingRows } from './armyHud';
import { campLandMarkerId } from '../map/armyOverlay';
import type { ArmyOverlayMarker } from '../map/HexMapRenderer';

const HOUR = 3_600_000;
const NOW = 10 * HOUR;

function army(overrides: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker {
  return {
    id: 'a1',
    position: { q: 0, r: 0 },
    selected: false,
    returning: false,
    isFleet: false,
    visionRadius: 0,
    stacks: [{ unit: 'spearman', count: 12 }],
    ...overrides,
  };
}

/** On the march from (0, 0) to (2, 0), one hour a hex, `doneHours` of the two hours behind it. */
function marching(doneHours: number): Partial<ArmyOverlayMarker> {
  return {
    movement: {
      path: [
        { q: 0, r: 0 },
        { q: 1, r: 0 },
        { q: 2, r: 0 },
      ],
      cumulativeHours: [0, 1, 2],
      edgeHours: [],
      departedAtMs: NOW - doneHours * HOUR,
      arrivesAtMs: NOW + (2 - doneHours) * HOUR,
    },
  };
}

describe('armyHudLine', () => {
  it('lists the three biggest stacks, biggest first, and sums the rest into one number', () => {
    const line = armyHudLine(
      army({
        stacks: [
          { unit: 'bowman', count: 6 },
          { unit: 'spearman', count: 14 },
          { unit: 'axeman', count: 2 },
          { unit: 'provisioner', count: 1 },
          { unit: 'catapult', count: 0 },
          { unit: 'shieldman', count: 6 },
        ],
      }),
      NOW,
    );
    // A tie keeps the army's own order (bowman before shieldman).
    expect(line?.chips).toEqual([
      { unit: 'spearman', count: 14 },
      { unit: 'bowman', count: 6 },
      { unit: 'shieldman', count: 6 },
    ]);
    expect(line?.more).toBe(3);
    expect(line?.total).toBe(29);
  });

  it('draws the owner dot blue for an own army and in its relation colour for another player\'s', () => {
    expect(armyHudLine(army(), NOW)?.color).toBe('#3f7fe8');
    expect(armyHudLine(army({ foreign: true, color: 0x9b5cf0 }), NOW)?.color).toBe('#9b5cf0');
    expect(armyHudLine(army({ foreign: true }), NOW)?.color).toBe('#e2705f');
  });

  it('gives an own army on the march the time left on its leg and how far along it is', () => {
    expect(armyHudLine(army(marching(0.5)), NOW)?.march).toEqual({ secondsLeft: 1.5 * 3600, progress: 0.25 });
  });

  it('gives no time to a standing army, one that has arrived, or another player\'s (its leg is only the stretch we see)', () => {
    expect(armyHudLine(army(), NOW)?.march).toBeNull();
    expect(armyHudLine(army(marching(3)), NOW)?.march).toBeNull();
    expect(armyHudLine(army({ ...marching(0.5), foreign: true }), NOW)?.march).toBeNull();
  });

  it('has no line for an army without units', () => {
    expect(armyHudLine(army({ stacks: [] }), NOW)).toBeNull();
    expect(armyHudLine(army({ stacks: undefined }), NOW)).toBeNull();
  });
});

describe('armyHudLines', () => {
  it('puts an army on the march on the end of its step it is nearer to', () => {
    expect([...armyHudLines([army(marching(0.4))], NOW).keys()]).toEqual(['0,0']);
    expect([...armyHudLines([army(marching(0.6))], NOW).keys()]).toEqual(['1,0']);
  });

  it('lists the own armies first, the selected one before the others, then the bigger before the smaller', () => {
    const lines = armyHudLines(
      [
        army({ id: 'rival', foreign: true, stacks: [{ unit: 'axeman', count: 50 }] }),
        army({ id: 'small', stacks: [{ unit: 'bowman', count: 3 }] }),
        army({ id: 'big', stacks: [{ unit: 'spearman', count: 30 }] }),
        army({ id: 'picked', selected: true, stacks: [{ unit: 'spearman', count: 1 }] }),
      ],
      NOW,
    );
    expect(lines.get('0,0')?.map((l) => l.id)).toEqual(['picked', 'big', 'small', 'rival']);
  });

  it("adds no line for a beach camp's land marker: the army is its fleet's", () => {
    const lines = armyHudLines([army({ id: 'camp', position: { q: 1, r: 0 } }), army({ id: campLandMarkerId('camp'), position: { q: 2, r: 0 } })], NOW);
    expect([...lines.keys()]).toEqual(['1,0']);
  });
});

describe('armyLinesSignature', () => {
  it('stays the same while the time ticks and changes when an army sets off or another unit type shows', () => {
    const at = (ms: number, overrides: Partial<ArmyOverlayMarker> = {}) => armyLinesSignature([armyHudLine(army({ ...marching(0.5), ...overrides }), ms)!]);
    expect(at(NOW)).toBe(at(NOW + 60_000));
    expect(armyLinesSignature([armyHudLine(army(), NOW)!])).not.toBe(at(NOW));
    expect(at(NOW, { stacks: [{ unit: 'bowman', count: 12 }] })).not.toBe(at(NOW));
    expect(armyLinesSignature([])).toBe('');
  });
});

describe('fitBuildingRows', () => {
  it('keeps every row that fits beside the army block', () => {
    // Three rows of 14 and the army's 14, 4 apart: 68 of a 70 budget.
    expect(fitBuildingRows([14, 14, 14], 14, 4, 70)).toEqual([true, true, true]);
  });

  it('drops a row that would overflow and still tries the ones after it, in their order', () => {
    // The army with its bar (21) and the upgrade row: 39 of 60. A training row with its bar (21) would make it 64; the garrison row
    // after it (14) makes it 57.
    expect(fitBuildingRows([14, 21, 14], 21, 4, 60)).toEqual([true, false, true]);
  });

  it('keeps the army block even when nothing else fits', () => {
    expect(fitBuildingRows([14, 14], 60, 4, 70)).toEqual([false, false]);
  });
});
