// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';

// An e2e spec that asserts the map does not draw waits for this. A mask it misses lands later and draws the map once more
// (ring-hides-markers.spec.ts failed on CI that way: a draw nobody waited for came while the ring was open).
describe('HexMapRenderer.waterMasksPending', () => {
  /** `waterMasksPending` of a renderer whose masks have all landed, except for what `state` says. */
  function pendingWith(state: object): boolean {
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
    Object.assign(r, landed, state);
    return r.waterMasksPending;
  }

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
});
