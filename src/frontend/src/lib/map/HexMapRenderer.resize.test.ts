// @vitest-environment jsdom
import { Container } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';

// Regression: a phone's address bar sliding in or out resizes the map. resize() only moved the camera onto the new viewport and left
// the drawing and the building markers to the next tick, so until that came the browser showed the last frame squeezed into the new
// height under markers placed for the old one.
describe('HexMapRenderer.resize', () => {
  function mounted() {
    const r = new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel(), settlementId: 's' } as never);
    const events: string[] = [];
    const app = {
      renderer: { resize: vi.fn(() => events.push('canvas resized')) },
      canvas: { width: 415, height: 810 },
      stage: new Container(),
      ticker: { deltaMS: 16, start: vi.fn(), stop: vi.fn(), remove: vi.fn() },
      render: vi.fn(() => events.push('drawn')),
    };
    // Only the Application is faked; the layer caches and the fog field draw through its WebGL renderer, so they stay out of it.
    Object.assign(r, { app, viewport: { width: 415, height: 810 }, updateLayerCaches: () => false });
    Object.assign((r as unknown as { fogField: object }).fogField, { update: () => false });
    const hex = { q: 0, r: 0 };
    const placedAt: number[] = [];
    r.setFrameObserver(() => {
      events.push('markers placed');
      placedAt.push(r.dialScreenPoint(hex).y);
    });
    return { r, app, events, placedAt, hex };
  }

  it('places the markers for the new height and draws before it returns', () => {
    const { r, events, placedAt, hex } = mounted();
    const before = r.dialScreenPoint(hex).y;
    r.resize(415, 745);
    expect(events).toEqual(['canvas resized', 'markers placed', 'drawn']);
    // The camera keeps its place in the middle of the map, so 65px less height moves a marker up by half of that.
    expect(placedAt).toEqual([before - 32.5]);
  });

  it('leaves the markers\' fades to the tick', () => {
    const { r } = mounted();
    const fades = r as unknown as { markerFadeDeltaMs(): number };
    const during: number[] = [];
    r.setFrameObserver(() => during.push(fades.markerFadeDeltaMs()));
    r.resize(415, 745);
    expect(during).toEqual([0]);
    expect(fades.markerFadeDeltaMs()).toBe(16);
  });

  it('draws nothing at once behind a cover, but once in the frame after it', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const { r, app, events } = mounted();
      const update = vi.fn();
      Object.assign(app.ticker, { update });
      r.setCovered(true);
      vi.advanceTimersToNextFrame();
      update.mockClear();
      (r as unknown as { coveredWarmup: { cancel(): void } }).coveredWarmup.cancel();
      r.resize(415, 745);
      expect(events).toEqual(['canvas resized']);
      vi.advanceTimersToNextFrame();
      expect(update).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
