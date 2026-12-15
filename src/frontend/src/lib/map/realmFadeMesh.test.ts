import { describe, expect, it } from 'vitest';
import { addFadePolygon, addFadeSegment, emptyFadeTriangles, fadeU } from './realmFadeMesh';

describe('fadeU', () => {
  it('maps strength 0 and 1 to the centres of the transparent and the opaque texel', () => {
    expect(fadeU(0)).toBe(0.25);
    expect(fadeU(1)).toBe(0.75);
    expect(fadeU(0.5)).toBe(0.5);
  });
});

describe('addFadePolygon', () => {
  it('fans the polygon around its centroid, which takes the mean strength', () => {
    const t = emptyFadeTriangles();
    const square = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ];
    addFadePolygon(t, square, [1, 1, 0, 0]);
    expect(t.positions.slice(0, 2)).toEqual([1, 1]);
    expect(t.strengths).toEqual([0.5, 1, 1, 0, 0]);
    expect(t.indices).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1]);
  });

  it('appends after earlier shapes', () => {
    const t = emptyFadeTriangles();
    const tri = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ];
    addFadePolygon(t, tri, [1, 1, 1]);
    addFadePolygon(t, tri, [0, 0, 0]);
    expect(Math.min(...t.indices.slice(9))).toBe(4);
  });
});

describe('addFadeSegment', () => {
  it('is a quad `width` wide whose strength runs from one end to the other, times the stroke alpha', () => {
    const t = emptyFadeTriangles();
    addFadeSegment(t, { x: 0, y: 0 }, { x: 10, y: 0 }, 1, 0, 4, 0.5);
    expect(t.positions).toEqual([0, 2, 10, 2, 10, -2, 0, -2]);
    expect(t.strengths).toEqual([0.5, 0, 0, 0.5]);
    expect(t.indices).toEqual([0, 1, 2, 0, 2, 3]);
  });
});
