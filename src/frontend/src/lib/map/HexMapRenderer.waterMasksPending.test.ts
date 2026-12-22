// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import type { WaterMaskRegion } from './water/waterMaskLayout';

// An e2e spec that asserts the map does not draw waits for this. A mask it misses lands later and draws the map once more
// (ring-hides-markers.spec.ts failed on CI that way: a draw nobody waited for came while the ring was open).
describe('HexMapRenderer.waterMasksPending', () => {
  /** A renderer whose masks have all landed, except for what `state` says. */
  function rendererWith(state: object): HexMapRenderer {
    const worldModel = new WorldModel();
    const settlementId = worldModel.foundSettlement('me', 'Me', 'Home', { q: 0, r: 0 }).id;
    const r = new HexMapRenderer({ mode: 'settlement', worldModel, playerId: 'me', settlementId } as never);
    const landed: object = {
      waterMaskDirty: false,
      maskBaker: { pendingRegion: null },
      waterDryLoadStarted: true,
      waterDry: { ready: true },
      riverFlow: { ready: true, pending: false },
      bogLakeLoadStarted: true,
      bogLakeMask: { ready: true },
    };
    return Object.assign(r, landed, state);
  }
  const pendingWith = (state: object) => rendererWith(state).waterMasksPending;

  it('is false once every mask has landed', () => {
    expect(pendingWith({})).toBe(false);
  });

  it.each<[string, object]>([
    ['a bake owed until the gesture ends', { waterMaskDirty: true }],
    ['the water mask on its worker', { maskBaker: { pendingRegion: {} } }],
    ['the dry mask atlas decoding', { waterDry: { ready: false } }],
    ['the river mask atlas decoding', { riverFlow: { ready: false, pending: false } }],
    ['river cells on their worker', { riverFlow: { ready: true, pending: true } }],
    ['the lake mask atlas decoding', { bogLakeMask: { ready: false } }],
  ])('is true with %s', (_, state) => {
    expect(pendingWith(state)).toBe(true);
  });

  it('does not wait for an atlas nothing on the map has asked for', () => {
    expect(
      pendingWith({
        waterDryLoadStarted: false,
        waterDry: { ready: false },
        riverFlow: { ready: false, pending: false },
        bogLakeLoadStarted: false,
        bogLakeMask: { ready: false },
      }),
    ).toBe(false);
  });

  // A drag out of the mask's reach owes a bake. Back over ground that is covered, or about to be, nothing is owed any more.
  describe('after a drag that left the mask and came back', () => {
    const region = (reach: number): WaterMaskRegion => ({
      rect: { minX: -reach, minY: -reach, maxX: reach, maxY: reach },
      width: 1,
      height: 1,
      texelWorldSize: 1,
    });
    const EVERYTHING = region(1e9);
    const NOTHING = region(-1e9);

    function dragOutAndBack(back: object) {
      const bake = vi.fn(() => null);
      const r = rendererWith({ waterMaskRegionBuilt: NOTHING, maskBaker: { pendingRegion: null, bake }, dragging: true });
      const internals = r as unknown as { maybeBakeWaterMask(): void; options: { worldModel: WorldModel } };
      Object.assign(r, { waterMaskRevision: internals.options.worldModel.waterMaskRevision, waterMaskWastedRevealed: internals.options.worldModel.isWastedRevealed() });
      internals.maybeBakeWaterMask();
      expect(r.waterMasksPending).toBe(true);
      Object.assign(r, { dragging: false }, back);
      internals.maybeBakeWaterMask();
      expect(bake).not.toHaveBeenCalled();
      return r;
    }

    it('is false when the mask covers the view', () => {
      expect(dragOutAndBack({ waterMaskRegionBuilt: EVERYTHING }).waterMasksPending).toBe(false);
    });

    it('is false once a bake that was already out has landed', () => {
      const r = dragOutAndBack({ maskBaker: { pendingRegion: EVERYTHING, bake: vi.fn() } });
      expect(r.waterMasksPending).toBe(true);
      Object.assign(r, { maskBaker: { pendingRegion: null } });
      expect(r.waterMasksPending).toBe(false);
    });
  });
});
