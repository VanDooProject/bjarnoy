// @vitest-environment jsdom
import { BufferImageSource, Container, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fogDebugFlags, HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { FogField } from './fog/FogField';

// Regression: the building markers and name labels are HTML above the canvas, so they stood on the bare white fog while it still
// hid the whole island. They read `fogCoversMap`.
describe('HexMapRenderer.fogCoversMap', () => {
  afterEach(() => {
    fogDebugFlags.maskUnknown = true;
  });

  function setup(founded: boolean) {
    const worldModel = new WorldModel();
    const settlementId = founded ? worldModel.foundSettlement('me', 'Me', 'Home', { q: 0, r: 0 }).id : undefined;
    const r = new HexMapRenderer({ mode: 'settlement', worldModel, playerId: 'me', settlementId } as never);
    return { r, field: (r as unknown as { fogField: FogField }).fogField };
  }

  it('is true from the start until the first mask has faded in', () => {
    const { r, field } = setup(true);
    expect(r.fogCoversMap).toBe(true);
    field.setMaskTexture(new Texture({ source: new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 }) }));
    expect(r.fogCoversMap).toBe(true);
    field.tick(performance.now() + 5000, false);
    expect(r.fogCoversMap).toBe(false);
  });

  it('takes the name labels away while it is true', () => {
    const { r, field } = setup(true);
    const setOpacity = vi.fn();
    Object.assign(r, {
      app: { renderer: {}, stage: new Container(), ticker: { deltaMS: 16, started: false } },
      labelOverlay: { setOpacity },
      placeOverlays: () => {},
      updateLayerCaches: () => false,
    });
    Object.assign(field, { update: () => false });
    const tick = () => (r as unknown as { onTick(): void }).onTick();
    tick();
    expect(setOpacity).toHaveBeenLastCalledWith(0);
    field.setOverviewTexture(new Texture({ source: new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 }) }), {
      scale: [1, 1],
      offset: [0, 0],
      texels: [1, 1],
    });
    tick();
    expect(setOpacity).toHaveBeenLastCalledWith(1);
  });

  it('is false where no mist is drawn: the preview before founding, or the mist switched off', () => {
    expect(setup(false).r.fogCoversMap).toBe(false);
    const { r } = setup(true);
    fogDebugFlags.maskUnknown = false;
    expect(r.fogCoversMap).toBe(false);
  });
});
