import { describe, expect, it } from 'vitest';
import { isoGridPosition } from '../hex/geometry';
import { TILE_H, TILE_W } from './HexMapRenderer';
import { armyFigure, figureCamera, squadTier, STANDING_CAMERA, unitFrameName } from './unitFigures';

describe('armyFigure', () => {
  it('draws the army as its most numerous land unit type', () => {
    expect(armyFigure([{ unit: 'spearman', count: 12 }, { unit: 'axeman', count: 30 }, { unit: 'bowman', count: 4 }])).toEqual({
      family: 'axeman',
      tier: 1,
    });
  });

  it('gives a tie to the unit type later in the roster, whatever order the stacks come in', () => {
    expect(armyFigure([{ unit: 'berserker', count: 5 }, { unit: 'thrall', count: 5 }])?.family).toBe('berserker');
    expect(armyFigure([{ unit: 'thrall', count: 5 }, { unit: 'berserker', count: 5 }])?.family).toBe('berserker');
  });

  it('draws shieldmen with their own figure, ranked between axemen and berserkers (Barracks level 8)', () => {
    expect(armyFigure([{ unit: 'shieldman', count: 20 }, { unit: 'spearman', count: 5 }])?.family).toBe('shieldman');
    expect(armyFigure([{ unit: 'shieldman', count: 5 }, { unit: 'axeman', count: 5 }])?.family).toBe('shieldman');
    expect(armyFigure([{ unit: 'berserker', count: 5 }, { unit: 'shieldman', count: 5 }])?.family).toBe('berserker');
  });

  it('leaves ships out: they neither win nor count towards the squad', () => {
    expect(armyFigure([{ unit: 'karve', count: 40 }, { unit: 'spearman', count: 9 }])).toEqual({ family: 'spearman', tier: 0 });
  });

  it('has no figure for an army of ships only or an empty one', () => {
    expect(armyFigure([{ unit: 'snekkja', count: 3 }])).toBeNull();
    expect(armyFigure([{ unit: 'spearman', count: 0 }])).toBeNull();
    expect(armyFigure([])).toBeNull();
  });

  it('counts every land unit of the army for the squad tier', () => {
    expect(armyFigure([{ unit: 'spearman', count: 120 }, { unit: 'catapult', count: 90 }])).toEqual({ family: 'spearman', tier: 3 });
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
