// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { AxialCoord } from '../hex/coords';

interface Internals {
  onPointerDown(e: PointerEvent): void;
  onPointerMove(e: PointerEvent): void;
  onPointerUp(e: PointerEvent): void;
  pointerScreen(e: PointerEvent): { x: number; y: number } | null;
  hexAtPointer(s: { x: number; y: number }): { coord: AxialCoord; onMarker: boolean };
  handleTap(e: PointerEvent): void;
  dropPendingTap(): void;
  setHoveredCoord(c: AxialCoord | null): void;
  setPaintDragEnabled(on: boolean): void;
}

// Hex edge sits at x = 100: x < 100 is hex (0,0), x >= 100 is hex (1,0).
function setup() {
  const onPaintDrag = vi.fn();
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel(), onPaintDrag } as never) as unknown as Internals;
  renderer.pointerScreen = (e) => ({ x: e.clientX, y: e.clientY });
  renderer.hexAtPointer = (s) => ({ coord: { q: s.x < 100 ? 0 : 1, r: 0 }, onMarker: false });
  renderer.dropPendingTap = () => {};
  renderer.setHoveredCoord = () => {};
  const handleTap = vi.fn();
  renderer.handleTap = handleTap;
  renderer.setPaintDragEnabled(true);
  const ev = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: 0 }) as PointerEvent;
  return { renderer, onPaintDrag, handleTap, ev };
}

describe('HexMapRenderer paint drag slop', () => {
  it('a press that slips across a hex edge by a few pixels stays a tap', () => {
    const { renderer, onPaintDrag, handleTap, ev } = setup();
    renderer.onPointerDown(ev(98));
    renderer.onPointerMove(ev(101));
    expect(onPaintDrag).not.toHaveBeenCalled();
    renderer.onPointerUp(ev(101));
    expect(onPaintDrag).not.toHaveBeenCalled();
    expect(handleTap).toHaveBeenCalledTimes(1);
  });

  it('starts at the origin and enters the current hex once the pointer moved the click slop', () => {
    const { renderer, onPaintDrag, handleTap, ev } = setup();
    renderer.onPointerDown(ev(98));
    renderer.onPointerMove(ev(104));
    expect(onPaintDrag.mock.calls).toEqual([['start', { q: 0, r: 0 }], ['enter', { q: 1, r: 0 }]]);
    renderer.onPointerUp(ev(104));
    expect(onPaintDrag).toHaveBeenLastCalledWith('end', { q: 1, r: 0 });
    expect(handleTap).not.toHaveBeenCalled();
  });
});
