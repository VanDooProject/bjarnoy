// @vitest-environment jsdom
//
// The quick upgrade as MapView wires it: with the mode on (or Shift held) a click on an own building orders its next level and
// opens no ring; a blocked one sends nothing and shows the refusal chip with the reason the ring's Upgrade bubble gives; a click
// on anything else opens the ring; a free account never gets it. The map, the HUD and the ring are stand-ins that only hand the
// view its events: what is under test is the view's decision, over the real stores.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import MapView from './MapView.vue';
import RingMenu from '../components/hud/RingMenu.vue';
import BuildRefusalChip from '../components/hud/BuildRefusalChip.vue';
import { useWorldStore } from '../stores/world';
import { useAuthStore } from '../stores/auth';
import { useQuickUpgradeStore } from '../stores/quickUpgrade';
import { usePlayerStore } from '../stores/player';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { createTestI18n } from '../test/i18n';
import enHud from '../i18n/locales/en/hud.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';
import enCommon from '../i18n/locales/en/common.json';
import type { Tile } from '../lib/map/types';

vi.mock('../config', async (importOriginal) => ({ ...(await importOriginal<object>()), DEMO_MODE: false }));
const queueBuild = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>();
  return { ...real, api: new Proxy(real.api, { get: (target, key) => (key === 'queueBuild' ? queueBuild : Reflect.get(target, key)) }) };
});

/** The renderer's call the quick upgrade makes on a blocked building: its marker plays the refusal animation. */
const flashBlockedMarker = vi.hoisted(() => vi.fn());

/**
 * The renderer the view reaches into: every call does nothing, but the one under test is recorded. `hexCenterScreen` returns a
 * point, as the real one does: the refusal chip pins itself to the blocked hex through it on the next animation frame.
 */
const stubRenderer = new Proxy(
  {},
  {
    get: (_t, key) => {
      if (key === 'flashBlockedMarker') return flashBlockedMarker;
      if (key === 'hexCenterScreen') return () => ({ x: 0, y: 0 });
      if (key === 'cameraFrame') return { camera: { x: 0, y: 0, zoom: 1 }, viewport: { width: 0, height: 0 } };
      return () => undefined;
    },
  },
);

/** Stands in for the canvas: hands the view a hex click on demand, and the stand-in renderer. */
const CanvasStub = defineComponent({
  name: 'SettlementCanvas',
  emits: ['hex-click'],
  setup(_props, { expose }) {
    expose({ renderer: stubRenderer });
    return () => h('div', { class: 'canvas-stub' });
  },
});

const LONGHOUSE = { q: 1, r: 0 };
const BARRACKS = { q: 3, r: 0 };
const EMPTY = { q: 5, r: 5 };

function tileAt(q: number, r: number): Tile {
  const base = { q, r, terrain: 'grass', ownerId: 's1' } as unknown as Tile;
  if (q === LONGHOUSE.q) return { ...base, buildingType: 'longhouse', buildingLevel: 1 } as Tile;
  if (q === BARRACKS.q) return { ...base, buildingType: 'barracks', buildingLevel: 2 } as Tile;
  return base;
}

describe('MapView quick upgrade', () => {
  let wrapper: VueWrapper;

  async function mountView() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settlement', component: MapView }],
    });
    await router.push('/settlement');
    const Host = defineComponent({ render: () => h(RouterView) });
    wrapper = mount(Host, {
      attachTo: document.body,
      global: {
        plugins: [router, createTestI18n({ hud: enHud, catalogue: enCatalogue, common: enCommon })],
        stubs: {
          SettlementCanvas: CanvasStub,
          TopBar: true,
          HudNav: true,
          ResourceBar: true,
          MobileHudDrawer: true,
          HudPanelColumn: true,
          HudPanelDock: true,
          QuestTray: true,
          QueueDrawer: true,
          ArmyPanel: true,
          HexTooltip: true,
          BuildingModal: true,
          TrainingModal: true,
          BuildingHudLayer: true,
          MapStatusOverlay: true,
          MobileDispatchSheet: true,
          // The ring is the real one: whether it opens is what these tests read.
          RingMenu: false,
        },
      },
    });
    await flushPromises();
    return wrapper.getComponent(CanvasStub);
  }

  function seedWorld({ premium }: { premium: boolean }) {
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: premium } as never;
    const world = useWorldStore();
    world.selectedSettlementId = 's1';
    world.hud.buildings = [
      { q: LONGHOUSE.q, r: LONGHOUSE.r, type: 'longhouse', level: 1 },
      { q: BARRACKS.q, r: BARRACKS.r, type: 'barracks', level: 2 },
    ];
    world.hud.queue = [];
    world.hud.construction = { slots: 4, slotsUsed: 0, maxWaitingOrders: 2, waitingOrders: 0, maxOrdersPerHex: 3, towerLimit: 0, towersHeld: 0 };
    world.hud.available = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
    world.hud.storageCap = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
    // Only the settings of the world these tests act through: the polling and the fetches are not under test.
    vi.spyOn(world, 'startHudSync').mockImplementation(() => {});
    vi.spyOn(world, 'refreshWorldSettlements').mockResolvedValue(undefined as never);
    vi.spyOn(world, 'fetchFogMask').mockResolvedValue(undefined as never);
    // No catalogue: the upgrade verdict falls back to the built-in costs, with no longhouse or prerequisite locks to race against.
    vi.spyOn(useBuildingCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(useUnitCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(world.model, 'getTile').mockImplementation(((q: number, r: number) => tileAt(q, r)) as never);
    usePlayerStore().id = 'p1';
    return world;
  }

  const click = (canvas: { vm: { $emit: (event: 'hex-click', ...args: unknown[]) => void } }, at: { q: number; r: number }) =>
    canvas.vm.$emit('hex-click', at, tileAt(at.q, at.r), { x: 200, y: 200 });

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    queueBuild.mockReset();
    flashBlockedMarker.mockReset();
    queueBuild.mockReturnValue(new Promise<void>(() => {}));
  });
  afterEach(() => {
    wrapper?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('with the mode on, a click on an own building orders its next level and opens no ring', async () => {
    const world = seedWorld({ premium: true });
    useQuickUpgradeStore().start();
    const canvas = await mountView();

    click(canvas, BARRACKS);
    await flushPromises();

    expect(queueBuild).toHaveBeenCalledTimes(1);
    expect(queueBuild).toHaveBeenCalledWith('s1', { building: 'barracks', q: BARRACKS.q, r: BARRACKS.r }, undefined);
    expect(world.hud.queue.map((o) => o.targetLevel)).toEqual([3]);
    expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    // A building that can be upgraded does not flash.
    expect(flashBlockedMarker).not.toHaveBeenCalled();
  });

  it('two taps in a row on the same building order level n+1 and then n+2', async () => {
    const world = seedWorld({ premium: true });
    useQuickUpgradeStore().start();
    const canvas = await mountView();

    click(canvas, BARRACKS);
    click(canvas, BARRACKS);
    await flushPromises();

    expect(queueBuild).toHaveBeenCalledTimes(2);
    expect(world.hud.queue.map((o) => o.targetLevel)).toEqual([3, 4]);
  });

  it('Shift held does the same without the mode', async () => {
    seedWorld({ premium: true });
    useQuickUpgradeStore().setShift(true);
    const canvas = await mountView();

    click(canvas, BARRACKS);
    await flushPromises();

    expect(queueBuild).toHaveBeenCalledTimes(1);
    expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
  });

  it('a blocked upgrade sends nothing and shows the reason the ring would give', async () => {
    const world = seedWorld({ premium: true });
    world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
    const canvas = await mountView();

    // What the ring's Upgrade bubble says for this building.
    click(canvas, BARRACKS);
    await flushPromises();
    const ring = wrapper.getComponent(RingMenu);
    const ringHint = ring.props('actions').find((a: { id: string }) => a.id === 'upgrade')?.hint;
    expect(ringHint).toMatch(/^Needs /);
    ring.vm.$emit('close');
    await flushPromises();

    useQuickUpgradeStore().start();
    click(canvas, BARRACKS);
    await flushPromises();

    expect(queueBuild).not.toHaveBeenCalled();
    const chip = wrapper.getComponent(BuildRefusalChip);
    expect(chip.props('message')).toBe(ringHint);
    expect(chip.props('coord')).toEqual(BARRACKS);
    // The chip pins itself to the building's hex on the next animation frame. Regression: the stand-in renderer once
    // answered `hexCenterScreen` with nothing, so that frame threw an unhandled error whenever it ran before the unmount.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect((chip.element as HTMLElement).style.getPropertyValue('--anchor-x')).toBe('0px');
    // The marker of that building plays the refusal animation, once.
    expect(flashBlockedMarker).toHaveBeenCalledTimes(1);
    expect(flashBlockedMarker).toHaveBeenCalledWith(BARRACKS);
    expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    // The mode stays on after a refusal.
    expect(useQuickUpgradeStore().on).toBe(true);
  });

  it('a click on an empty hex still opens the ring, with the mode on', async () => {
    seedWorld({ premium: true });
    useQuickUpgradeStore().start();
    const canvas = await mountView();

    click(canvas, EMPTY);
    await flushPromises();

    expect(queueBuild).not.toHaveBeenCalled();
    expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
  });

  // jsdom has no PointerEvent: a MouseEvent of the pointer type carries what the listeners read.
  const press = (el: Element) => el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));

  it('pressing the ring\'s backdrop closes the ring and keeps the mode on', async () => {
    seedWorld({ premium: true });
    useQuickUpgradeStore().start();
    const canvas = await mountView();
    click(canvas, EMPTY);
    await flushPromises();

    press(document.querySelector('.ring-backdrop')!);
    await flushPromises();

    expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    expect(useQuickUpgradeStore().on).toBe(true);
    // The next tap on an own building still upgrades it.
    click(canvas, BARRACKS);
    await flushPromises();
    expect(queueBuild).toHaveBeenCalledTimes(1);
  });

  it('pressing a bubble keeps the mode on, a choice that opens a window ends it', async () => {
    seedWorld({ premium: true });
    const quick = useQuickUpgradeStore();
    const canvas = await mountView();
    click(canvas, BARRACKS);
    await flushPromises();
    quick.start();

    const ring = wrapper.getComponent(RingMenu);
    press(ring.get('.ring-bubble').element);
    expect(quick.on).toBe(true);

    ring.vm.$emit('select', 'train');
    await flushPromises();
    expect(quick.on).toBe(false);
  });

  it('a choice that starts an order on the map ends the mode', async () => {
    seedWorld({ premium: true });
    const quick = useQuickUpgradeStore();
    quick.start();
    const canvas = await mountView();
    click(canvas, EMPTY);
    await flushPromises();
    expect(quick.on).toBe(true);

    wrapper.getComponent(RingMenu).vm.$emit('select', 'send-army');
    await flushPromises();
    expect(useWorldStore().sendPicker).not.toBeNull();
    expect(quick.on).toBe(false);
  });

  it('a click on a hex with a queued new building opens the ring with Cancel in Build\'s place, and Cancel takes the order back', async () => {
    const world = seedWorld({ premium: true });
    useQuickUpgradeStore().start();
    // Nothing stands on the hex yet: the order is waiting for a slot, so the tile itself still reads empty.
    world.hud.queue = [
      { id: 'o1', q: EMPTY.q, r: EMPTY.r, building: 'farm', kind: 'build', targetLevel: 1, state: 'waiting', slotCost: 1, completesAtGameTime: null, completesInSeconds: null, totalSeconds: 60 },
    ];
    const cancel = vi.spyOn(world, 'cancelBuildLive').mockResolvedValue(undefined);
    const canvas = await mountView();

    click(canvas, EMPTY);
    await flushPromises();

    expect(queueBuild).not.toHaveBeenCalled();
    const ring = wrapper.getComponent(RingMenu);
    const ids = ring.props('actions').map((a: { id: string }) => a.id);
    expect(ids[0]).toBe('cancel-build');
    expect(ids).not.toContain('build');
    expect(ring.props('actions')[0].label).toBe('Cancel build');

    ring.vm.$emit('select', 'cancel-build');
    await flushPromises();
    expect(cancel).toHaveBeenCalledWith('o1');
  });

  it('a free account clicking with Shift held gets the ring, not an order', async () => {
    seedWorld({ premium: false });
    useQuickUpgradeStore().setShift(true);
    const canvas = await mountView();

    click(canvas, BARRACKS);
    await flushPromises();

    expect(queueBuild).not.toHaveBeenCalled();
    expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
  });

  it('holding the ring\'s Upgrade bubble turns the mode on and closes the ring without ordering the upgrade', async () => {
    seedWorld({ premium: true });
    const canvas = await mountView();

    click(canvas, BARRACKS);
    await flushPromises();
    const ring = wrapper.getComponent(RingMenu);
    expect(ring.props('actions').find((a: { id: string }) => a.id === 'upgrade')).toMatchObject({ holdable: true });
    ring.vm.$emit('hold', 'upgrade');
    await flushPromises();

    expect(useQuickUpgradeStore().on).toBe(true);
    expect(queueBuild).not.toHaveBeenCalled();
    expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
  });

  it('a free account\'s Upgrade bubble is not holdable and its card shows no hold hint', async () => {
    seedWorld({ premium: false });
    const canvas = await mountView();

    click(canvas, BARRACKS);
    await flushPromises();
    const upgrade = wrapper.getComponent(RingMenu).props('actions').find((a: { id: string }) => a.id === 'upgrade');
    expect(upgrade?.holdable).toBe(false);
    expect(upgrade?.card?.holdHint).toBeUndefined();
  });
});
