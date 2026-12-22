// @vitest-environment jsdom
//
// The premium quick build as MapView wires it (docs/design/quick-build.md): Shift+click opens the ring on its build layer, Ctrl+click
// with a last building (or a tap in the build mode) orders that building on the hex with no ring or sends nothing and says why,
// holding a building's bubble turns the build mode on, and the ghost follows the ring's own verdict. The map, the HUD and the
// ring are stand-ins that only hand the view its events: what is under test is the view's decision, over the real stores and the
// real build ring model.
import type { BuildOrderResponse } from '../api/types';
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
import WallPaintConfirm from '../components/hud/WallPaintConfirm.vue';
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
const setPaintDragEnabled = vi.hoisted(() => vi.fn());
/** The renderer the view reaches into: every call does nothing, but the ghost's are recorded. */
const stubRenderer = new Proxy(
  {},
  { get: (_t, key) => (key === 'cameraFrame' ? { camera: { x: 0, y: 0, zoom: 1 }, viewport: { width: 0, height: 0 } } : key === 'setBuildGhosts' ? setBuildGhosts : key === 'shakeBuildGhost' ? shakeBuildGhost : key === 'setPaintDragEnabled' ? setPaintDragEnabled : key === 'hexCenterScreen' ? (c: { q: number; r: number }) => ({ x: 0, y: c.q === 5 ? 100 : 0 }) : () => undefined) },
);

const CanvasStub = defineComponent({
  name: 'SettlementCanvas',
  emits: ['hex-click', 'hover', 'paint-drag'],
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
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: premium } as never;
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
    setPaintDragEnabled.mockReset();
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

    it('a hex with a new building still waiting in the queue sends nothing and says the hex already has an order', async () => {
      const world = await seedWorld({ premium: true });
      const canvas = await mountView();
      const type = await firstActionableType(canvas);
      // The waiting order stakes nothing on the hex yet: the tile still reads as bare ground.
      world.hud.queue = [
        { id: 'w', q: OTHER_EMPTY.q, r: OTHER_EMPTY.r, building: type, kind: 'build', targetLevel: 1, state: 'waiting', slotCost: 1, completesAtGameTime: null, completesInSeconds: null, totalSeconds: 60 },
      ];
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt(type as never);
      quick.setCtrl(true);

      click(canvas, OTHER_EMPTY);
      await flushPromises();

      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.getComponent(BuildRefusalChip).props('message')).toBe('This hex already has an order');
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
  describe('wall painting', () => {
    type Canvas = Awaited<ReturnType<typeof mountView>>;
    const drag = (canvas: Canvas, phase: 'start' | 'enter' | 'end', at: { q: number; r: number }) => canvas.vm.$emit('paint-drag', phase, at);
    /** Drags along row r=5 from `from` to `to` (the renderer reports each hex it enters; a jump is filled in by the view). */
    async function paint(canvas: Canvas, from: number, to: number, { release = true } = {}) {
      drag(canvas, 'start', { q: from, r: 5 });
      for (let q = from + 1; q <= to; q++) drag(canvas, 'enter', { q, r: 5 });
      if (release) drag(canvas, 'end', { q: to, r: 5 });
      await flushPromises();
    }
    const lastGhosts = () => setBuildGhosts.mock.lastCall?.[0] as { coord: { q: number; r: number }; type: string; fits: boolean }[];
    const ordered = () => queueBuild.mock.calls.map((c) => ({ q: (c[1] as { q: number }).q, r: (c[1] as { r: number }).r, building: (c[1] as { building: string }).building }));
    const armed = () => setPaintDragEnabled.mock.lastCall?.[0];

    async function paintingWorld({ premium = true } = {}) {
      const world = await seedWorld({ premium });
      // Open ground everywhere: the wall rules only judge the line itself here.
      vi.spyOn(world.model, 'terrainOf').mockReturnValue('grass' as never);
      queueBuild.mockResolvedValue(undefined);
      // The Palisade asks for a Watchtower of level 5.
      world.hud.buildings = [...world.hud.buildings, { q: 0, r: 0, type: 'tower', level: 5 }];
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('palisade');
      quick.setCtrl(true);
      const canvas = await mountView();
      await flushPromises();
      return { world, quick, canvas };
    }

    it('is armed only for a premium account with Ctrl held and the Palisade in hand', async () => {
      const { quick } = await paintingWorld();
      expect(armed()).toBe(true);
      quick.rememberBuilt('farm');
      await flushPromises();
      expect(armed()).toBe(false);
      quick.rememberBuilt('palisade');
      await flushPromises();
      expect(armed()).toBe(true);
      quick.setCtrl(false);
      await flushPromises();
      expect(armed()).toBe(false);
    });

    it('is armed with Shift only after a Shift+click pick, until Shift is let go', async () => {
      const { quick } = await paintingWorld();
      quick.setCtrl(false);
      quick.setShift(true);
      await flushPromises();
      expect(armed()).toBe(false);
      quick.pick('palisade', true);
      await flushPromises();
      expect(armed()).toBe(true);
      quick.setShift(false);
      await flushPromises();
      expect(armed()).toBe(false);
      quick.setShift(true);
      await flushPromises();
      expect(armed()).toBe(false);
    });

    it('a free account is never armed: Ctrl+drag pans like a plain drag', async () => {
      await paintingWorld({ premium: false });
      expect(armed()).toBe(false);
    });

    it('shows a ghost per hex of the straight line from the start hex to the pointer', async () => {
      const { canvas } = await paintingWorld();
      drag(canvas, 'start', { q: 5, r: 5 });
      drag(canvas, 'enter', { q: 8, r: 5 });
      await flushPromises();
      // (8,5) is not the player's ground in this world (q 8 belongs to someone else); the hexes between are on the line.
      expect(lastGhosts().map((g) => g.coord)).toEqual([{ q: 5, r: 5 }, { q: 6, r: 5 }, { q: 7, r: 5 }, { q: 8, r: 5 }]);
      expect(lastGhosts().map((g) => g.fits)).toEqual([true, true, true, false]);
      expect(lastGhosts().every((g) => g.type === 'palisade')).toBe(true);
    });

    it('a red hex is left out of the order and the line goes on after it', async () => {
      const { canvas } = await paintingWorld();
      // Hex (7,5) is somebody else's ground: red, but the line goes on to (9,5)... which is red as well; end on the green side instead.
      vi.spyOn(useWorldStore().model, 'getTile').mockImplementation(((q: number, r: number) =>
        q === 6 ? ({ ...tileAt(q, r), ownerId: 'someone-else' } as Tile) : tileAt(q, r)) as never);
      await paint(canvas, 5, 7);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toMatchObject({ count: 2 });
      await wrapper.get('[data-testid="wall-paint-confirm-button"]').trigger('click');
      await flushPromises();
      expect(ordered()).toEqual([
        { q: 5, r: 5, building: 'palisade' },
        { q: 7, r: 5, building: 'palisade' },
      ]);
    });

    it('counts the line\'s own hexes as wall: a hex that would make a branch with a wall beside the line is red', async () => {
      const { world, canvas } = await paintingWorld();
      // A wall order waits at (6,4), next to (5,5) and (6,5): once (7,5) joins the line, (6,5) has three wall neighbours, a branch.
      world.hud.queue = [{ id: 'w', q: 6, r: 4, building: 'palisade', kind: 'build', targetLevel: 1, status: 'waiting' } as unknown as BuildOrderResponse];
      await paint(canvas, 5, 7, { release: false });
      expect(lastGhosts().map((g) => g.fits)).toEqual([true, true, false]);
    });

    it('lays the wall from the start hex to the hex under the pointer, not along every hex the pointer passed', async () => {
      const { canvas } = await paintingWorld();
      drag(canvas, 'start', { q: 5, r: 5 });
      // A wobbly drag: south-east first, then over (6,6) and (7,5), ending on (7,6).
      drag(canvas, 'enter', { q: 5, r: 6 });
      drag(canvas, 'enter', { q: 6, r: 6 });
      drag(canvas, 'enter', { q: 7, r: 5 });
      drag(canvas, 'enter', { q: 7, r: 6 });
      await flushPromises();
      // (7,6) is 2 east + 1 south-east of the start; the drag first moved south-east, so that straight comes first: one wide bend.
      expect(lastGhosts().map((g) => g.coord)).toEqual([{ q: 5, r: 5 }, { q: 5, r: 6 }, { q: 6, r: 6 }, { q: 7, r: 6 }]);
    });

    it('a line can shrink again when the pointer moves back', async () => {
      const { canvas } = await paintingWorld();
      drag(canvas, 'start', { q: 4, r: 5 });
      drag(canvas, 'enter', { q: 7, r: 5 });
      drag(canvas, 'enter', { q: 5, r: 5 });
      await flushPromises();
      expect(lastGhosts().map((g) => g.coord)).toEqual([{ q: 4, r: 5 }, { q: 5, r: 5 }]);
    });

    it('stops growing at the first hex the stock cannot pay for; its ghost stays red', async () => {
      const { world, canvas } = await paintingWorld();
      const cost = useBuildingCatalogueStore().byType['palisade']?.find((d) => d.level === 1)?.cost;
      const wood = cost?.wood ?? 0;
      expect(wood).toBeGreaterThan(0);
      world.hud.available = { wood: wood * 2 + 1, stone: 1e6, food: 1e6, iron: 1e6 };
      drag(canvas, 'start', { q: 4, r: 5 });
      drag(canvas, 'enter', { q: 7, r: 5 });
      await flushPromises();
      // Three hexes cost more than the stock: two are green, the third red, and the fourth is never added.
      expect(lastGhosts().map((g) => g.fits)).toEqual([true, true, false]);
      drag(canvas, 'enter', { q: 7, r: 6 });
      await flushPromises();
      expect(lastGhosts()).toHaveLength(3);
    });

    it('stops growing at the first hex the queue has no room for', async () => {
      const { world, canvas } = await paintingWorld();
      world.hud.construction = { ...world.hud.construction, slots: 1, slotsUsed: 0, maxWaitingOrders: 1, waitingOrders: 0 };
      await paint(canvas, 4, 7, { release: false });
      expect(lastGhosts().map((g) => g.fits)).toEqual([true, true, false]);
    });

    it('releasing asks to confirm: the number of hexes and the whole cost, ghosts stay; Confirm orders every green hex in line order', async () => {
      const { canvas } = await paintingWorld();
      await paint(canvas, 4, 6);
      const dialog = wrapper.getComponent(WallPaintConfirm);
      const request = dialog.props('request') as { count: number; coord: unknown; cost: Record<string, number> };
      expect(request.count).toBe(3);
      // The card hangs under the line's lowest hex on screen (the stub puts q 5 lowest), not under the last one, so it covers no line hex.
      expect(request.coord).toEqual({ q: 5, r: 5 });
      const palisade = useBuildingCatalogueStore().byType['palisade']?.find((d) => d.level === 1)?.cost;
      expect(request.cost.wood).toBe((palisade?.wood ?? 0) * 3);
      expect(queueBuild).not.toHaveBeenCalled();
      expect(lastGhosts()).toHaveLength(3);

      await wrapper.get('[data-testid="wall-paint-confirm-button"]').trigger('click');
      await flushPromises();
      expect(ordered()).toEqual([
        { q: 4, r: 5, building: 'palisade' },
        { q: 5, r: 5, building: 'palisade' },
        { q: 6, r: 5, building: 'palisade' },
      ]);
      expect(lastGhosts()).toEqual([]);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toBeNull();
    });

    it('a refusal part-way shows the chip on that hex and sends no more', async () => {
      const { canvas } = await paintingWorld();
      queueBuild.mockReset();
      queueBuild.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('No free construction slot.'));
      await paint(canvas, 4, 6);
      await wrapper.get('[data-testid="wall-paint-confirm-button"]').trigger('click');
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledTimes(2);
      expect(wrapper.getComponent(BuildRefusalChip).props('coord')).toEqual({ q: 5, r: 5 });
    });

    it('Cancel orders nothing and clears the ghosts', async () => {
      const { canvas } = await paintingWorld();
      await paint(canvas, 4, 6);
      await wrapper.get('[data-testid="wall-paint-cancel-button"]').trigger('click');
      await flushPromises();
      expect(queueBuild).not.toHaveBeenCalled();
      expect(lastGhosts()).toEqual([]);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toBeNull();
    });

    it('Esc orders nothing, in the dialog and while still dragging', async () => {
      const { canvas } = await paintingWorld();
      await paint(canvas, 4, 6);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await flushPromises();
      expect(queueBuild).not.toHaveBeenCalled();
      expect(lastGhosts()).toEqual([]);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toBeNull();

      await paint(canvas, 4, 6, { release: false });
      expect(lastGhosts()).toHaveLength(3);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await flushPromises();
      drag(canvas, 'enter', { q: 7, r: 5 });
      drag(canvas, 'end', { q: 7, r: 5 });
      await flushPromises();
      expect(lastGhosts()).toEqual([]);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toBeNull();
      expect(queueBuild).not.toHaveBeenCalled();
    });

    it('a line with no green hex shows no dialog and orders nothing', async () => {
      const { world, canvas } = await paintingWorld();
      vi.spyOn(world.model, 'getTile').mockImplementation(((q: number, r: number) => ({ ...tileAt(q, r), ownerId: 'someone-else' })) as never);
      await paint(canvas, 8, 9);
      expect(wrapper.getComponent(WallPaintConfirm).props('request')).toBeNull();
      expect(queueBuild).not.toHaveBeenCalled();
    });

    it('Ctrl+click on the Palisade bubble in the ring puts it in hand and orders nothing', async () => {
      const { quick, canvas } = await paintingWorld();
      quick.rememberBuilt('farm');
      quick.setCtrl(false);
      click(canvas, EMPTY);
      await flushPromises();
      const ring = wrapper.getComponent(RingMenu);
      const buildings = (ring.props('categories') as { buildings: { id: string; pickable?: boolean }[] }[]).flatMap((c) => c.buildings);
      expect(buildings.filter((b) => b.pickable).map((b) => b.id)).toEqual(['palisade']);
      ring.vm.$emit('pick', 'palisade');
      await flushPromises();
      expect(quick.lastBuilt).toBe('palisade');
      expect(queueBuild).not.toHaveBeenCalled();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    });

    it('after a Shift+click on the Palisade bubble, Shift+click on the map builds it like Ctrl+click, until Shift is let go', async () => {
      const { quick, canvas } = await paintingWorld();
      quick.rememberBuilt('farm');
      quick.setCtrl(false);
      quick.setShift(true);
      click(canvas, EMPTY);
      await flushPromises();
      wrapper.getComponent(RingMenu).vm.$emit('pick', 'palisade', true);
      await flushPromises();
      expect(quick.shiftPick).toBe(true);
      click(canvas, EMPTY);
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledTimes(1);
      expect(queueBuild).toHaveBeenCalledWith('s1', expect.objectContaining({ building: 'palisade', q: EMPTY.q, r: EMPTY.r }), undefined);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
      quick.setShift(false);
      quick.setShift(true);
      click(canvas, EMPTY);
      await flushPromises();
      expect(queueBuild).toHaveBeenCalledTimes(1);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
    });

    it('a free account\'s ring has no pickable bubble', async () => {
      await paintingWorld({ premium: false });
      click(wrapper.getComponent(CanvasStub), EMPTY);
      await flushPromises();
      const buildings = (wrapper.getComponent(RingMenu).props('categories') as { buildings: { pickable?: boolean }[] }[]).flatMap((c) => c.buildings);
      expect(buildings.some((b) => b.pickable)).toBe(false);
    });
  });
});
