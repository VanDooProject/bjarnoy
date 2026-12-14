import { describe, expect, it } from 'vitest';
import { islandsQuery, withIslands } from '../islandsQuery';
import { TILE_H, TILE_W } from './tileSize';
import { isoGridPosition } from '../hex/geometry';
import { IslandSet, islandsInView, MAX_SUBSCRIBED_ISLANDS } from './islandSubscription';

const centreOf = (q: number, r: number) => {
  const grid = isoGridPosition({ q, r }, TILE_W, TILE_H);
  return { x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 };
};

describe('islandsInView', () => {
  const islands = [
    { id: 'near', q: 0, r: 0 },
    { id: 'edge', q: 40, r: 0 },
    { id: 'far', q: 400, r: 400 },
  ];
  const viewport = { width: 1000, height: 600 };

  it('takes the islands whose centre is in the visible rectangle', () => {
    const c = centreOf(0, 0);
    expect(islandsInView(islands, { x: c.x, y: c.y, zoom: 1 }, viewport, 0)).toEqual(['near']);
  });

  it('widens the rectangle by the island reach, so an island reaching into view counts', () => {
    const c = centreOf(0, 0);
    const edge = centreOf(40, 0);
    const camera = { x: c.x, y: c.y, zoom: 1 };
    expect(edge.x - c.x).toBeGreaterThan(viewport.width / 2);
    expect(islandsInView(islands, camera, viewport, 0)).not.toContain('edge');
    const reach = Math.ceil((edge.x - c.x - viewport.width / 2) / TILE_W) + 1;
    expect(islandsInView(islands, camera, viewport, reach)).toContain('edge');
    expect(islandsInView(islands, camera, viewport, reach)).not.toContain('far');
  });

  it('sees more islands when zoomed out', () => {
    const c = centreOf(0, 0);
    expect(islandsInView(islands, { x: c.x, y: c.y, zoom: 0.01 }, viewport, 0)).toEqual(['near', 'edge']);
  });

  it('is empty before the viewport has a size', () => {
    expect(islandsInView(islands, { x: 0, y: 0, zoom: 1 }, { width: 0, height: 0 }, 10)).toEqual([]);
  });
});

describe('IslandSet', () => {
  it('only grows and reports whether a note changed the set', () => {
    const set = new IslandSet();
    expect(set.noteShown(['b', 'a'])).toBe(true);
    expect(set.ids()).toEqual(['a', 'b']);
    expect(set.noteShown(['a'])).toBe(false);
    expect(set.noteShown([])).toBe(false);
    expect(set.noteShown(['c'])).toBe(true);
    expect(set.ids()).toEqual(['a', 'b', 'c']);
  });

  it('always includes the own islands', () => {
    const set = new IslandSet();
    expect(set.noteOwn(['mine'])).toBe(true);
    set.noteShown(['x']);
    expect(set.ids()).toEqual(['mine', 'x']);
    expect(set.noteShown(['mine'])).toBe(false);
  });

  it('caps at 256, keeping the most recently shown and the own islands', () => {
    const set = new IslandSet();
    set.noteOwn(['own']);
    const all = Array.from({ length: 300 }, (_, i) => `i${String(i).padStart(3, '0')}`);
    set.noteShown(all);
    const ids = set.ids();
    expect(ids).toHaveLength(MAX_SUBSCRIBED_ISLANDS);
    expect(ids).toContain('own');
    expect(ids).toContain('i299');
    expect(ids).not.toContain('i000');
    // Showing an old island again makes it recent: it displaces the oldest kept one.
    set.noteShown(['i000']);
    expect(set.ids()).toContain('i000');
    expect(set.ids()).toHaveLength(MAX_SUBSCRIBED_ISLANDS);
  });

  it('is empty again after a reset (world change)', () => {
    const set = new IslandSet();
    set.noteOwn(['mine']);
    set.noteShown(['a']);
    set.reset();
    expect(set.ids()).toEqual([]);
  });
});

describe('islands query', () => {
  it('formats the pair, an empty set as an empty value', () => {
    expect(islandsQuery(['a', 'b'])).toBe('islands=a,b');
    expect(islandsQuery([])).toBe('islands=');
  });

  it('appends to a path with or without a query, and leaves it alone without ids', () => {
    expect(withIslands('/w/events', ['a'])).toBe('/w/events?islands=a');
    expect(withIslands('/w/camps?x=1', ['a'])).toBe('/w/camps?x=1&islands=a');
    expect(withIslands('/w/events', undefined)).toBe('/w/events');
  });
});
