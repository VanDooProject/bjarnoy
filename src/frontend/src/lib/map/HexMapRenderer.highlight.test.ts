// @vitest-environment jsdom
import { Container, type Graphics } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';

// Every redraw of the highlighted plots' pulse renders the whole map (renderOnChange.ts), so it moves on the 30 fps motion step.
describe('HexMapRenderer highlight pulse', () => {
  afterEach(() => vi.useRealTimers());

  /** Counts how often the highlight was redrawn in one second of a display with `hz` frames per second. */
  function redrawsPerSecond(hz: number) {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel(), highlightCoord: { q: 0, r: 0 } } as never);
    const ticker = { deltaMS: 1000 / hz, started: false };
    Object.assign(renderer, {
      app: { renderer: { resolution: 1 }, stage: new Container(), ticker },
      placeOverlays: () => {},
      updateLayerCaches: () => false,
    });
    const { highlightLayer, onTick, fogField } = renderer as unknown as { highlightLayer: Graphics; onTick(): void; fogField: object };
    Object.assign(fogField, { update: () => false });
    const clear = vi.spyOn(highlightLayer, 'clear');
    for (let i = 0; i < hz; i++) {
      vi.advanceTimersByTime(ticker.deltaMS);
      onTick();
    }
    expect(highlightLayer.context.instructions.length).toBeGreaterThan(0);
    return clear.mock.calls.length;
  }

  it.each([60, 120, 144])('redraws about 30 times a second on a %i Hz display', (hz) => {
    const redraws = redrawsPerSecond(hz);
    expect(redraws).toBeGreaterThanOrEqual(28);
    expect(redraws).toBeLessThanOrEqual(37);
  });
});
