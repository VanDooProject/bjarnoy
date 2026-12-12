// @vitest-environment jsdom
//
// The mill reach as the map view wires it: selecting one of the player's own mills hands the renderer its reach, anything else
// (another building, a rival's mill, closing the ring, the world map) clears it.
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { useAreaOverlay } from './useAreaOverlay';
import { useWorldStore } from '../stores/world';
import { createTestI18n } from '../test/i18n';
import enHud from '../i18n/locales/en/hud.json';
import type { AxialCoord } from '../lib/hex/coords';
import type { Tile } from '../lib/map/types';

const origin = { q: 3, r: 3 };
const sawmill: Tile = { ...origin, terrain: 'grass', ownerId: 'mine', buildingType: 'sawmill', buildingLevel: 5 };

const connected = { value: true };

function setup() {
  connected.value = true;
  setActivePinia(createPinia());
  const world = useWorldStore();
  world.selectedSettlementId = 'mine';
  vi.spyOn(world.model, 'getTile').mockImplementation(
    (q, r) => (q === 4 && r === 3 ? { q, r, terrain: 'grass', ownerId: 'mine', buildingType: 'lumberjack', buildingLevel: 2 } : { q, r, terrain: 'grass' }) as Tile,
  );
  vi.spyOn(world.model, 'isTowerConnected').mockImplementation(() => connected.value);
  vi.spyOn(world.model, 'ravensRingsFor').mockReturnValue(2);
  const renderer = { setAreaOverlay: vi.fn() };
  const coord = ref<AxialCoord | null>(null);
  const tile = ref<Tile | null>(null);
  const settlement = ref(true);
  let towerArea: ReturnType<typeof useAreaOverlay>['towerArea'] | null = null;
  mount(
    defineComponent({
      setup() {
        towerArea = useAreaOverlay(() => renderer, coord, tile, () => settlement.value).towerArea;
        return () => h('div');
      },
    }),
    { global: { plugins: [createTestI18n({ hud: enHud })] } },
  );
  return { renderer, coord, tile, settlement, towerArea: () => towerArea!.value };
}

describe('useAreaOverlay', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('shows the reach of a selected own mill, with the boost text and the boosted lumberjack, and clears on close', async () => {
    const { renderer, coord, tile } = setup();
    coord.value = origin;
    tile.value = sawmill;
    await flushPromises();
    const data = renderer.setAreaOverlay.mock.lastCall![0];
    expect(data.origin).toEqual(origin);
    expect(data.highlighted).toEqual([{ q: 4, r: 3 }]);
    expect(data.area).toHaveLength(18);
    expect(data.label).toBe('+25%');

    coord.value = null;
    tile.value = null;
    await flushPromises();
    expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
  });

  it('shows nothing for a rival mill, a level-0 mill, another building, or on the world map', async () => {
    const { renderer, coord, tile, settlement } = setup();
    coord.value = origin;
    for (const selected of [{ ...sawmill, ownerId: 'rival' }, { ...sawmill, buildingLevel: 0 }, { ...sawmill, buildingType: 'farm' as const }]) {
      tile.value = selected;
      await flushPromises();
      expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
    }
    tile.value = sawmill;
    await flushPromises();
    expect(renderer.setAreaOverlay.mock.lastCall![0]).not.toBeNull();
    settlement.value = false;
    await nextTick();
    expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
  });

  describe('an own tower', () => {
    const tower: Tile = { ...origin, terrain: 'grass', ownerId: 'mine', buildingType: 'tower', buildingLevel: 5 };

    it('shows its claim as the area and its line of sight, Odin\'s Ravens included, as a solid outline', async () => {
      const { renderer, coord, tile } = setup();
      coord.value = origin;
      tile.value = tower;
      await flushPromises();
      const data = renderer.setAreaOverlay.mock.lastCall![0];
      expect(data.origin).toEqual(origin);
      expect(data.area).toHaveLength(90);
      expect(data.highlighted).toEqual([]);
      expect(data.label).toBeNull();
      expect(data.outlines).toHaveLength(1);
      expect(data.outlines[0]).toHaveLength(1 + 3 * 8 * 9);
    });

    it('shows nothing on the map for a cut-off tower but still has its numbers for the card', async () => {
      const { renderer, coord, tile, towerArea } = setup();
      connected.value = false;
      coord.value = origin;
      tile.value = tower;
      await flushPromises();
      expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
      expect(towerArea()).toMatchObject({ connected: false, level: 5 });
    });

    it('shows nothing for a rival tower and clears when the selection goes', async () => {
      const { renderer, coord, tile, towerArea } = setup();
      coord.value = origin;
      tile.value = { ...tower, ownerId: 'rival' };
      await flushPromises();
      expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
      expect(towerArea()).toBeNull();
      tile.value = tower;
      await flushPromises();
      expect(renderer.setAreaOverlay.mock.lastCall![0]).not.toBeNull();
      tile.value = null;
      coord.value = null;
      await flushPromises();
      expect(renderer.setAreaOverlay).toHaveBeenLastCalledWith(null);
    });
  });
});
