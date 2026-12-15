import { describe, expect, it } from 'vitest';
import { mapLoadCounts, mapLoadStateFraction } from './mapLoadProgress';

const totals = { terrain: 4, buildings: 6 };

describe('mapLoadCounts', () => {
  it('counts nothing loaded without a state', () => {
    expect(mapLoadCounts(undefined, totals)).toEqual({
      terrain: { loaded: 0, total: 4 },
      buildings: { loaded: 0, total: 6 },
    });
  });

  it('takes the terrain pages in the terrain phase, buildings not started', () => {
    expect(mapLoadCounts({ phase: 'terrain', pages: { loaded: 3, total: 4 } }, totals)).toEqual({
      terrain: { loaded: 3, total: 4 },
      buildings: { loaded: 0, total: 6 },
    });
    expect(mapLoadCounts({ phase: 'terrain' }, totals).terrain).toEqual({ loaded: 0, total: 4 });
  });

  it('counts terrain as full in the buildings phase and takes the building pages', () => {
    expect(mapLoadCounts({ phase: 'buildings', pages: { loaded: 2, total: 6 } }, totals)).toEqual({
      terrain: { loaded: 4, total: 4 },
      buildings: { loaded: 2, total: 6 },
    });
  });

  it('counts both full when ready', () => {
    expect(mapLoadCounts({ phase: 'ready' }, totals)).toEqual({
      terrain: { loaded: 4, total: 4 },
      buildings: { loaded: 6, total: 6 },
    });
  });
});

describe('mapLoadStateFraction', () => {
  it('is loaded pages over both totals, 0 at the start', () => {
    expect(mapLoadStateFraction(undefined, totals)).toBe(0);
    expect(mapLoadStateFraction({ phase: 'terrain', pages: { loaded: 2, total: 4 } }, totals)).toBeCloseTo(0.2);
    expect(mapLoadStateFraction({ phase: 'buildings', pages: { loaded: 3, total: 6 } }, totals)).toBeCloseTo(0.7);
  });

  it('is 1 only when ready, capped below 1 before', () => {
    expect(mapLoadStateFraction({ phase: 'buildings', pages: { loaded: 6, total: 6 } }, totals)).toBe(0.99);
    expect(mapLoadStateFraction({ phase: 'ready' }, totals)).toBe(1);
  });
});
