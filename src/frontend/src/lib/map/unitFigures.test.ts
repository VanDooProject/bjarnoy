import { describe, expect, it } from 'vitest';
import { isoGridPosition } from '../hex/geometry';
import { TILE_H, TILE_W } from './HexMapRenderer';
import { armyFigures, figureCamera, MIXED_SLOTS, partOffset, squadTier, STANDING_CAMERA, unitFrameName } from './unitFigures';

describe('armyFigures', () => {
  const families = (stacks: { unit: string; count: number }[]) => armyFigures(stacks).map((p) => [p.family, p.slot, p.leader]);

  it('draws a single-type army as one squad of that type, its tier by how many it has', () => {
    expect(armyFigures([{ unit: 'spearman', count: 30 }])).toEqual([{ family: 'spearman', tier: 1, leader: true, slot: null }]);
    expect(armyFigures([{ unit: 'catapult', count: 2 }])).toEqual([{ family: 'catapult', tier: 0, leader: true, slot: null }]);
  });

  it('adds up stacks of the same type before it counts them', () => {
    expect(armyFigures([{ unit: 'axeman', count: 30 }, { unit: 'axeman', count: 30 }])).toEqual([
      { family: 'axeman', tier: 2, leader: true, slot: null },
    ]);
  });

  it('draws a mixed army as one figure of each of its three biggest stacks, a machine at the back', () => {
    expect(
      armyFigures([
        { unit: 'spearman', count: 40 },
        { unit: 'catapult', count: 3 },
        { unit: 'bowman', count: 20 },
        { unit: 'thrall', count: 2 },
      ]),
    ).toEqual([
      { family: 'catapult', tier: 0, leader: false, slot: 'back' },
      { family: 'spearman', tier: 0, leader: true, slot: 'frontLeft' },
      { family: 'bowman', tier: 0, leader: false, slot: 'frontRight' },
    ]);
  });

  it('puts the biggest stack at the back when none of the three is a machine', () => {
    expect(families([{ unit: 'bowman', count: 5 }, { unit: 'shieldman', count: 20 }, { unit: 'thrall', count: 9 }])).toEqual([
      ['shieldman', 'back', true],
      ['thrall', 'frontLeft', false],
      ['bowman', 'frontRight', false],
    ]);
  });

  it('takes the biggest machine for the back slot when there are two', () => {
    expect(families([{ unit: 'ram', count: 2 }, { unit: 'catapult', count: 4 }, { unit: 'spearman', count: 10 }])).toEqual([
      ['catapult', 'back', false],
      ['spearman', 'frontLeft', true],
      ['ram', 'frontRight', false],
    ]);
  });

  it('leaves a machine out that is not among the three biggest stacks', () => {
    expect(
      families([{ unit: 'axeman', count: 9 }, { unit: 'bowman', count: 8 }, { unit: 'thrall', count: 7 }, { unit: 'ram', count: 1 }]),
    ).toEqual([
      ['axeman', 'back', true],
      ['bowman', 'frontLeft', false],
      ['thrall', 'frontRight', false],
    ]);
  });

  it('fills the back and the front left for two types', () => {
    expect(families([{ unit: 'provisioner', count: 1 }, { unit: 'thrall', count: 12 }])).toEqual([
      ['provisioner', 'back', false],
      ['thrall', 'frontLeft', true],
    ]);
  });

  it('gives a tie to the unit type later in the roster, whatever order the stacks come in', () => {
    expect(families([{ unit: 'berserker', count: 5 }, { unit: 'thrall', count: 5 }])[0]).toEqual(['berserker', 'back', true]);
    expect(families([{ unit: 'thrall', count: 5 }, { unit: 'berserker', count: 5 }])[0]).toEqual(['berserker', 'back', true]);
  });

  it('ranks shieldmen between axemen and berserkers (Barracks level 8)', () => {
    expect(families([{ unit: 'shieldman', count: 5 }, { unit: 'axeman', count: 5 }])[0]![0]).toBe('shieldman');
    expect(families([{ unit: 'berserker', count: 5 }, { unit: 'shieldman', count: 5 }])[0]![0]).toBe('berserker');
  });

  it('leaves ships out: they neither show nor count towards the squad', () => {
    expect(armyFigures([{ unit: 'karve', count: 40 }, { unit: 'spearman', count: 9 }])).toEqual([
      { family: 'spearman', tier: 0, leader: true, slot: null },
    ]);
  });

  it('has no figures for an army of ships only or an empty one', () => {
    expect(armyFigures([{ unit: 'snekkja', count: 3 }])).toEqual([]);
    expect(armyFigures([{ unit: 'spearman', count: 0 }])).toEqual([]);
    expect(armyFigures([])).toEqual([]);
  });
});

describe('partOffset', () => {
  const meta = { feet: [103.5, 181] as [number, number], box: [95, 152, 112, 190] as [number, number, number, number] };

  it('moves a mixed army part so its feet stand on its slot round the face centre (100, 186)', () => {
    expect(partOffset(meta, 'back')).toEqual({ dx: 100 + MIXED_SLOTS.back.x - 103.5, dy: 186 + MIXED_SLOTS.back.y - 181 });
    expect(partOffset(meta, 'frontRight')).toEqual({ dx: 136 - 103.5, dy: 200 - 181 });
  });

  it('leaves a single-type squad where the frame puts it', () => {
    expect(partOffset(meta, null)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('squadTier', () => {
  it('steps up at 10, 50 and 200 land units', () => {
    expect([1, 9, 10, 49, 50, 199, 200, 5000].map(squadTier)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});

describe('figureCamera', () => {
  const step = (q: number, r: number) => {
    const a = isoGridPosition({ q: 0, r: 0 }, TILE_W, TILE_H);
    const b = isoGridPosition({ q, r }, TILE_W, TILE_H);
    return { x: b.x - a.x, y: b.y - a.y };
  };

  it('renders each hex step with the camera of its heading (E and W themselves, NE/SE and NW/SW swapped)', () => {
    expect(figureCamera(step(1, 0), TILE_W, TILE_H)).toBe('E');
    expect(figureCamera(step(0, 1), TILE_W, TILE_H)).toBe('NE');
    expect(figureCamera(step(-1, 1), TILE_W, TILE_H)).toBe('NW');
    expect(figureCamera(step(-1, 0), TILE_W, TILE_H)).toBe('W');
    expect(figureCamera(step(0, -1), TILE_W, TILE_H)).toBe('SW');
    expect(figureCamera(step(1, -1), TILE_W, TILE_H)).toBe('SE');
  });

  it('picks the nearest heading for a direction between two', () => {
    // Straight down on screen is the step (0, 1) exactly; a little to the right of it is still that heading.
    expect(figureCamera({ x: 5, y: 100 }, TILE_W, TILE_H)).toBe('NE');
    // Straight right lies between up-right and down-right; just below it is down-right.
    expect(figureCamera({ x: 100, y: 1 }, TILE_W, TILE_H)).toBe('E');
    expect(figureCamera({ x: 100, y: -1 }, TILE_W, TILE_H)).toBe('SE');
  });

  it('faces a standing army down-right', () => {
    expect(figureCamera(null, TILE_W, TILE_H)).toBe(STANDING_CAMERA);
    expect(figureCamera({ x: 0, y: 0 }, TILE_W, TILE_H)).toBe('E');
  });
});

describe('unitFrameName', () => {
  it('names the frame the way the units atlas packs it', () => {
    expect(unitFrameName('spearman', 'NW', 3, true)).toBe('spearman_NW_level003_variant001');
    expect(unitFrameName('ram', 'E', 0, false)).toBe('ram_E_level000_variant000');
  });
});
