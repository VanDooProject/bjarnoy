// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { mount } from '@vue/test-utils';

// The renderer and its composable are not under test (Pixi needs a GPU context): what matters here is what SettlementCanvas hands the
// renderer as options, so the composable is replaced by a capture of them.
let capturedOptions: Record<string, unknown> = {};
vi.mock('../../composables/useHexMapRenderer', () => ({
  useHexMapRenderer: (_canvas: unknown, _container: unknown, options: Record<string, unknown>) => {
    capturedOptions = options;
    return { renderer: ref(null), loadState: ref(null), animLoad: ref(null), mountError: ref(null), retry: vi.fn() };
  },
}));

import SettlementCanvas from './SettlementCanvas.vue';

function mountCanvas(props: Record<string, unknown> = {}) {
  return mount(SettlementCanvas, {
    props: { worldModel: {} as never, playerId: 'p', settlementId: 's', ...props },
    global: { stubs: { MapLoadingIndicator: true, MapStatusOverlay: true } },
  });
}

describe('SettlementCanvas army tap', () => {
  it('emits army-tap for a marker tap, with every marker under it and the hex it landed on', () => {
    const wrapper = mountCanvas();
    const hit = { armyIds: ['a1', 'a2'], marker: { x: 3, y: 5 }, coord: { q: 1, r: 2 }, tile: {}, anchor: { x: 3, y: 6 } };
    (capturedOptions.onArmyTap as (...args: unknown[]) => void)('a1', { x: 3, y: 4 }, hit);
    expect(wrapper.emitted('army-tap')).toEqual([['a1', { x: 3, y: 4 }, hit]]);
  });

  it('emits army-hover for the markers under the mouse, none as an empty list', () => {
    const wrapper = mountCanvas();
    const onArmyHover = capturedOptions.onArmyHover as (ids: string[], screen: { x: number; y: number }) => void;
    onArmyHover(['a1', 'a2'], { x: 7, y: 8 });
    onArmyHover([], { x: 0, y: 0 });
    expect(wrapper.emitted('army-hover')).toEqual([[['a1', 'a2'], { x: 7, y: 8 }], [[], { x: 0, y: 0 }]]);
  });

  it('hands the renderer the host answer on whether the tap stops at the marker (an emit could not carry it)', () => {
    const armyTapStops = vi.fn((id: string) => id === 'moving');
    mountCanvas({ armyTapStops });
    const stops = capturedOptions.armyTapStopsAtMarker as (id: string) => boolean;
    expect(stops('moving')).toBe(true);
    expect(stops('standing')).toBe(false);
    expect(armyTapStops).toHaveBeenCalledWith('moving');
  });

  it('lets the tap reach the tile when the host gives no answer', () => {
    mountCanvas();
    expect((capturedOptions.armyTapStopsAtMarker as (id: string) => boolean)('a1')).toBe(false);
  });
});
