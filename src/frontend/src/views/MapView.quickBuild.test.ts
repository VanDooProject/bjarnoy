// @vitest-environment jsdom
//
// The premium quick build as MapView wires it (docs/design/quick-build.md): Shift+click opens the ring on its build layer, Ctrl+click
// with a last building (or a tap in the build mode) orders that building on the hex with no ring or sends nothing and says why,
// holding a building's bubble turns the build mode on, and the ghost follows the ring's own verdict. The map, the HUD and the
// ring are stand-ins that only hand the view its events: what is under test is the view's decision, over the real stores and the
// real build ring model.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import MapView from './MapView.vue';
import RingMenu from '../components/hud/RingMenu.vue';
import BuildRefusalChip from '../components/hud/BuildRefusalChip.vue';
import HexTooltip from '../components/hud/HexTooltip.vue';
import QuickModeChip from '../components/hud/QuickModeChip.vue';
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

const setBuildGhosts = vi.hoisted(() => vi.fn());
const shakeBuildGhost = vi.hoisted(() => vi.fn());
/** The renderer the view reaches into: every call does nothing, but the ghost's are recorded. */
const stubRenderer = new Proxy(
  {},
  { get: (_t, key) => (key === 'setBuildGhosts' ? setBuildGhosts : key === 'shakeBuildGhost' ? shakeBuildGhost : key === 'hexCenterScreen' ? () => ({ x: 0, y: 0 }) : () => undefined) },
);

const CanvasStub = defineComponent({
  name: 'SettlementCanvas',
  emits: ['hex-click', 'hover'],
  setup(_props, { expose }) {
    expose({ renderer: stubRenderer });
    return () => h('div', { class: 'canvas-stub' });
  },
});

const BARRACKS = { q: 3, r: 0 };
const EMPTY = { q: 5, r: 5 };
const OTHER_EMPTY = { q: 6, r: 5 };
const ENEMY = { q: 8, r: 8 };
function tileAt(q: number, r: number): Tile {
  const base = { q, r, terrain: 'grass', ownerId: 's1' } as unknown as Tile;
  if (q === BARRACKS.q) return { ...base, buildingType: 'barracks', buildingLevel: 2 } as Tile;
  if (q === ENEMY.q) return { ...base, ownerId: 'someone-else' } as Tile;
  return base;
}

describe('MapView quick build', () => {
  let wrapper: VueWrapper;

  async function mountView() {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: MapView }] });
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
          RingMenu: false,
          QuickModeChip: false,
        },
      },
    });
    await flushPromises();
    return wrapper.getComponent(CanvasStub);
  }

  async function seedWorld({ premium }: { premium: boolean }) {
    useAuthStore().user = { id: 'u1', userName: 'p', role: 'player', preferredLocale: null, isPremium: premium } as never;
    const world = useWorldStore();
    world.selectedSettlementId = 's1';
    world.hud.buildings = [{ q: BARRACKS.q, r: BARRACKS.r, type: 'barracks', level: 2 }];
    world.hud.queue = [];
    world.hud.level = 10;
    world.hud.construction = { slots: 4, slotsUsed: 0, maxWaitingOrders: 2, waitingOrders: 0, maxOrdersPerHex: 3, towerLimit: 0, towersHeld: 0 };
    world.hud.available = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
    world.hud.storageCap = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
    vi.spyOn(world, 'startHudSync').mockImplementation(() => {});
    vi.spyOn(world, 'refreshWorldSettlements').mockResolvedValue(undefined as never);
    vi.spyOn(world, 'fetchFogMask').mockResolvedValue(undefined as never);
    // The catalogue's bundled snapshot: the placement rules the ring's categories come from.
    const catalogue = useBuildingCatalogueStore();
    vi.spyOn(catalogue, 'load').mockResolvedValue(undefined as never);
    await catalogue.loadFallback();
    vi.spyOn(useUnitCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(world.model, 'getTile').mockImplementation(((q: number, r: number) => tileAt(q, r)) as never);
    usePlayerStore().id = 'p1';
    return world;
  }

  const click = (canvas: { vm: { $emit: (event: 'hex-click', ...args: unknown[]) => void } }, at: { q: number; r: number }) =>
    canvas.vm.$emit('hex-click', at, tileAt(at.q, at.r), { x: 200, y: 200 });
  const hover = (canvas: { vm: { $emit: (event: 'hover', ...args: unknown[]) => void } }, at: { q: number; r: number } | null) =>
    canvas.vm.$emit('hover', at ? { coord: at, screenX: 10, screenY: 10, subject: { kind: 'terrain', terrain: 'grass', wasted: false, isRiver: false } } : null);

  beforeEach(async () => {
    setActivePinia(createPinia());
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    queueBuild.mockReset();
    setBuildGhosts.mockReset();
    shakeBuildGhost.mockReset();
    queueBuild.mockReturnValue(new Promise<void>(() => {}));
  });
  afterEach(() => {
    wrapper?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The first building the ring offers on bare grass that nothing blocks. */
  async function firstActionableType(canvas: Awaited<ReturnType<typeof mountView>>): Promise<string> {
    click(canvas, EMPTY);
    await flushPromises();
    const ring = wrapper.getComponent(RingMenu);
    const buildings = (ring.props('categories') as { buildings: { id: string; locks?: string[]; availability?: { state: string } }[] }[]).flatMap((c) => c.buildings);
    const found = buildings.find((b) => !b.locks?.length && b.availability?.state === 'ready');
    expect(found, 'the catalogue offers a buildable building on grass').toBeTruthy();
    ring.vm.$emit('close');
    await flushPromises();
    return found!.id;
  }

  describe('Shift: the build layer first', () => {
    it('Shift+click on a hex whose ring offers Build opens the ring on the build categories', async () => {
      await seedWorld({ premium: true });
      useQuickUpgradeStore().setShift(true);
      const canvas = await mountView();

      click(canvas, EMPTY);
      await flushPromises();

      expect(wrapper.getComponent(RingMenu).props('startPath')).toEqual(['build']);
      expect(queueBuild).not.toHaveBeenCalled();
    });

    it('a plain click opens the ring on its root', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      click(canvas, EMPTY);
      await flushPromises();
      expect(wrapper.getComponent(RingMenu).props('startPath')).toEqual([]);
    });

    it('Shift+click on a hex whose ring has no Build (another player\'s ground) opens the root', async () => {
      await seedWorld({ premium: true });
      useQuickUpgradeStore().setShift(true);
      const canvas = await mountView();
      click(canvas, ENEMY);
      await flushPromises();
      expect(wrapper.getComponent(RingMenu).props('startPath')).toEqual([]);
    });

    it('a free account\'s Shift+click opens the root', async () => {
      await seedWorld({ premium: false });
      useQuickUpgradeStore().setShift(true);
      const canvas = await mountView();
      click(canvas, EMPTY);
      await flushPromises();
      expect(wrapper.getComponent(RingMenu).props('startPath')).toEqual([]);
    });

    it('Shift+click on an own upgradable building still upgrades it', async () => {
      await seedWorld({ premium: true });
      useQuickUpgradeStore().setShift(true);
      const canvas = await mountView();
      click(canvas, BARRACKS);
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledWith('s1', { building: 'barracks', q: BARRACKS.q, r: BARRACKS.r }, undefined);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    });
  });

  describe('Ctrl+click: build again', () => {
    it('orders the last building on a hex that takes it, with no ring, and keeps it as the last one', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt(type as never);
      quick.setCtrl(true);

      click(canvas, OTHER_EMPTY);
      await flushPromises();

      expect(queueBuild).toHaveBeenCalledTimes(1);
      expect(queueBuild).toHaveBeenCalledWith('s1', expect.objectContaining({ building: type, q: OTHER_EMPTY.q, r: OTHER_EMPTY.r }), undefined);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
      expect(quick.lastBuilt).toBe(type);
    });

    it('a building ordered from the ring becomes the last building', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      click(canvas, EMPTY);
      await flushPromises();
      wrapper.getComponent(RingMenu).vm.$emit('select', type);
      await flushPromises();
      expect(useQuickUpgradeStore().lastBuilt).toBe(type);
    });

    it('a hex the building cannot go on sends nothing, shows "can\'t be built here" and shakes the ghost', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt(type as never);
      quick.setCtrl(true);

      click(canvas, ENEMY);
      await flushPromises();

      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
      const chip = wrapper.getComponent(BuildRefusalChip);
      expect(chip.props('message')).toBe("Can't be built here");
      expect(chip.props('coord')).toEqual(ENEMY);
      expect(shakeBuildGhost).toHaveBeenCalledWith(false);
    });

    it('a building the ring shows blocked gives the ring\'s reason', async () => {
      const world = await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt(type as never);
      quick.setCtrl(true);

      click(canvas, OTHER_EMPTY);
      await flushPromises();

      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.getComponent(BuildRefusalChip).props('message')).toMatch(/^Needs /);
    });

    it('Ctrl without a last building is a plain click: the ring opens', async () => {
      await seedWorld({ premium: true });
      useQuickUpgradeStore().setCtrl(true);
      const canvas = await mountView();
      click(canvas, EMPTY);
      await flushPromises();
      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
    });

    it('a free account never builds again: Ctrl+click opens the ring', async () => {
      await seedWorld({ premium: false });
      const canvas = await mountView();
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('farm');
      quick.setCtrl(true);
      click(canvas, EMPTY);
      await flushPromises();
      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
    });
  });

  describe('the ghost', () => {
    it('follows the hovered hex with the ring\'s verdict: fits on bare ground, not on another\'s ground; none without Ctrl', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt(type as never);

      hover(canvas, EMPTY);
      await flushPromises();
      expect(setBuildGhosts).toHaveBeenLastCalledWith([]);

      quick.setCtrl(true);
      await flushPromises();
      expect(setBuildGhosts).toHaveBeenLastCalledWith([{ coord: EMPTY, type, fits: true }]);
      const tooltip = wrapper.findComponent(HexTooltip);
      expect(tooltip.props('buildGhost')).toMatchObject({ fits: true, name: expect.any(String), time: expect.any(String) });

      hover(canvas, ENEMY);
      await flushPromises();
      expect(setBuildGhosts).toHaveBeenLastCalledWith([{ coord: ENEMY, type, fits: false }]);
      expect(wrapper.findComponent(HexTooltip).props('buildGhost')).toMatchObject({ fits: false, reason: "Can't be built here" });

      quick.setCtrl(false);
      await flushPromises();
      expect(setBuildGhosts).toHaveBeenLastCalledWith([]);
    });

    it('a free account has no ghost', async () => {
      await seedWorld({ premium: false });
      const canvas = await mountView();
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('farm');
      quick.setCtrl(true);
      hover(canvas, EMPTY);
      await flushPromises();
      expect(setBuildGhosts).not.toHaveBeenCalledWith([expect.objectContaining({ coord: EMPTY })]);
    });
  });

  describe('build mode', () => {
    it('holding a building\'s bubble turns the mode on with it, closes the ring and orders nothing', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      click(canvas, EMPTY);
      await flushPromises();
      const ring = wrapper.getComponent(RingMenu);
      const buildings = (ring.props('categories') as { buildings: { id: string; holdable?: boolean }[] }[]).flatMap((c) => c.buildings);
      expect(buildings.every((b) => b.holdable === true)).toBe(true);

      ring.vm.$emit('hold', type);
      await flushPromises();

      const quick = useQuickUpgradeStore();
      expect(quick.buildMode).toBe(type);
      expect(quick.lastBuilt).toBe(type);
      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
      expect(wrapper.getComponent(QuickModeChip).props('mode')).toBe('build');
    });

    it('a tap on a hex that takes the building orders it; a tap on one that does not shows the reason; the mode stays on', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      useQuickUpgradeStore().startBuild(type as never);

      click(canvas, EMPTY);
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledTimes(1);
      expect(queueBuild).toHaveBeenCalledWith('s1', expect.objectContaining({ building: type, q: EMPTY.q, r: EMPTY.r }), undefined);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);

      click(canvas, BARRACKS);
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledTimes(1);
      expect(wrapper.getComponent(BuildRefusalChip).props('message')).toBe("Can't be built here");
      expect(useQuickUpgradeStore().buildMode).toBe(type);
    });

    it('a free account\'s building bubbles are not holdable', async () => {
      await seedWorld({ premium: false });
      const canvas = await mountView();
      click(canvas, EMPTY);
      await flushPromises();
      const buildings = (wrapper.getComponent(RingMenu).props('categories') as { buildings: { holdable?: boolean }[] }[]).flatMap((c) => c.buildings);
      expect(buildings.length).toBeGreaterThan(0);
      expect(buildings.some((b) => b.holdable)).toBe(false);
    });

    it('starting the quick upgrade mode ends the build mode', async () => {
      await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      const quick = useQuickUpgradeStore();
      quick.startBuild(type as never);
      click(canvas, BARRACKS);
      await flushPromises();
      quick.start();
      await flushPromises();
      expect(quick.buildMode).toBeNull();
      expect(wrapper.getComponent(QuickModeChip).props('mode')).toBe('upgrade');
    });
  });
});
