// @vitest-environment jsdom
//
// Army markers as MapView wires them. Desktop: the mouse over markers shows the army's card (the tile tooltip steps aside), a click opens
// the army ring instead of the tile's (the tap stops at the marker), "Tile" turns it into the tile's own ring, "Send army here" opens the
// send picker on the foreign army's hex; a route being composed or the send picker open keep their own behaviour. Phone: our own army opens
// the queue drawer on its detail, a foreign one a sheet, several a list first. The map, the HUD and the drawer are stand-ins that only hand
// the view its events; the rings, cards and sheet are the real ones.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import MapView from './MapView.vue';
import RingMenu from '../components/hud/RingMenu.vue';
import ArmyRingMenu from '../components/hud/ArmyRingMenu.vue';
import ArmyHoverCard from '../components/hud/ArmyHoverCard.vue';
import ArmyPhoneSheet from '../components/hud/ArmyPhoneSheet.vue';
import HexTooltip from '../components/hud/HexTooltip.vue';
import { useWorldStore } from '../stores/world';
import { useAuthStore } from '../stores/auth';
import { usePlayerStore } from '../stores/player';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { useQuickUpgradeStore } from '../stores/quickUpgrade';
import { createTestI18n } from '../test/i18n';
import { ARMY_FIXTURE_NOW, foreignArmy, ownArmy } from '../test/armyFixtures';
import enHud from '../i18n/locales/en/hud.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';
import enCommon from '../i18n/locales/en/common.json';
import type { ArmyClickHit } from '../lib/map/HexMapRenderer';
import type { Tile } from '../lib/map/types';

vi.mock('../config', async (importOriginal) => ({ ...(await importOriginal<object>()), DEMO_MODE: false }));

/**
 * Every call does nothing, but `hexCenterScreen` returns a point as the real one does: anchored overlays read it every frame.
 * `cameraFrame` is a value like the real getter: the view notes it once the renderer is there.
 */
const cameraFrame = { camera: { x: 0, y: 0, zoom: 1 }, viewport: { width: 0, height: 0 } };
const stubRenderer = new Proxy(
  {},
  { get: (_t, key) => (key === 'cameraFrame' ? cameraFrame : key === 'hexCenterScreen' ? () => ({ x: 0, y: 0 }) : () => undefined) },
);

/** Stands in for the canvas: hands the view army taps and hovers on demand, and answers the tap-stops query like the renderer does. */
const CanvasStub = defineComponent({
  name: 'SettlementCanvas',
  props: { armyTapStops: { type: Function, default: undefined } },
  emits: ['army-tap', 'army-hover', 'hex-click', 'hover'],
  setup(_props, { expose }) {
    expose({ renderer: stubRenderer });
    return () => h('div', { class: 'canvas-stub' });
  },
});

const openArmy = vi.hoisted(() => vi.fn());
const QueueDrawerStub = defineComponent({
  name: 'QueueDrawer',
  setup(_props, { expose }) {
    expose({ openArmy });
    return () => h('div', { class: 'queue-drawer-stub' });
  },
});

const ARMY_AT = { q: 3, r: 1 };
const tileAt = (q: number, r: number) => ({ q, r, terrain: 'grass' }) as unknown as Tile;
const hitFor = (armyIds: string[]): ArmyClickHit => ({ armyIds, marker: { x: 640, y: 380 }, coord: ARMY_AT, tile: tileAt(ARMY_AT.q, ARMY_AT.r), anchor: { x: 640, y: 400 } });

describe('MapView army markers', () => {
  let wrapper: VueWrapper;

  async function mountView(phone = false) {
    vi.stubGlobal(
      'matchMedia',
      (query: string) => ({ matches: phone, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    );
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
          QueueDrawer: QueueDrawerStub,
          ReportsSheet: true,
          ReportsChip: true,
          MessagesChip: true,
          ArmyPanel: true,
          BuildingModal: true,
          TrainingModal: true,
          BuildingHudLayer: true,
          MapStatusOverlay: true,
          MobileDispatchSheet: true,
          HexTooltip: true,
          RingMenu: false,
        },
      },
    });
    await flushPromises();
    return wrapper.getComponent(CanvasStub);
  }

  function seedWorld() {
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: true } as never;
    const world = useWorldStore();
    world.selectedSettlementId = 's1';
    world.hud.buildings = [];
    world.armies = [ownArmy()];
    world.foreignArmies = [foreignArmy({ id: 'foe-1' }), foreignArmy({ id: 'foe-2', relation: 'guild', stacks: [{ unit: 'axeman', count: 9 }] })];
    vi.spyOn(world, 'startHudSync').mockImplementation(() => {});
    vi.spyOn(world, 'refreshWorldSettlements').mockResolvedValue(undefined as never);
    vi.spyOn(world, 'fetchFogMask').mockResolvedValue(undefined as never);
    vi.spyOn(useBuildingCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(useUnitCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    useUnitCatalogueStore().definitions = [{ type: 'spearman', class: 'infantry' }, { type: 'axeman', class: 'infantry' }] as never;
    vi.spyOn(world.model, 'getTile').mockImplementation(((q: number, r: number) => tileAt(q, r)) as never);
    usePlayerStore().id = 'p1';
    return world;
  }

  type Canvas = Awaited<ReturnType<typeof mountView>>;
  const tap = (canvas: Canvas, ids: string[]) => canvas.vm.$emit('army-tap', ids[0], { x: 650, y: 390 }, hitFor(ids));
  const stops = (canvas: Canvas) => (canvas.props('armyTapStops') as (id: string) => boolean)('x');
  const labels = () => wrapper.getComponent(ArmyRingMenu).findAll('.ring-bubble').map((b) => b.text());

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(ARMY_FIXTURE_NOW);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    openArmy.mockReset();
  });
  afterEach(() => {
    wrapper?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('desktop hover', () => {
    it('shows the card of the topmost army under the mouse, with a line for the others, and keeps the tile tooltip away', async () => {
      seedWorld();
      const canvas = await mountView();
      canvas.vm.$emit('hover', { screenX: 10, screenY: 10, subject: { kind: 'terrain', terrain: 'grass' } });
      await flushPromises();
      expect(wrapper.findComponent(HexTooltip).exists()).toBe(true);

      canvas.vm.$emit('army-hover', ['foe-1', 'own-1', 'foe-2'], { x: 640, y: 380 });
      await flushPromises();

      const card = wrapper.getComponent(ArmyHoverCard);
      expect(card.props('armyId')).toBe('foe-1');
      expect(card.get('[data-testid="army-info-card"]').attributes('data-kind')).toBe('foreign');
      expect(card.get('[data-testid="army-hover-more"]').text()).toBe('+2 more armies here · click to choose');
      expect(wrapper.findComponent(HexTooltip).exists()).toBe(false);

      canvas.vm.$emit('army-hover', [], { x: 0, y: 0 });
      await flushPromises();
      expect(card.props('armyId')).toBeNull();
      expect(wrapper.findComponent(HexTooltip).exists()).toBe(true);
    });

    it('does not count markers that are no army of the HUD (a camp\'s landing party) and says nothing for one army alone', async () => {
      seedWorld();
      const canvas = await mountView();

      canvas.vm.$emit('army-hover', ['own-1:camp-land', 'own-1'], { x: 640, y: 380 });
      await flushPromises();

      const card = wrapper.getComponent(ArmyHoverCard);
      expect(card.props('armyId')).toBe('own-1');
      expect(card.find('[data-testid="army-hover-more"]').exists()).toBe(false);
    });
  });

  describe('desktop click', () => {
    it('opens the army ring instead of the tile ring, stops the tap at the marker and selects our own army', async () => {
      const world = seedWorld();
      const canvas = await mountView();

      tap(canvas, ['own-1']);
      await flushPromises();

      expect(stops(canvas)).toBe(true);
      expect(world.selectedArmyId).toBe('own-1');
      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(true);
      expect(wrapper.findComponent(RingMenu).props('hubLabel')).toBe('Your army');
      expect(labels()).toEqual(['Append goal', 'Halt', 'Recall', 'Tile']);
    });

    it('a foreign army offers Send army here, which opens the send picker on its hex, and leaves the selection alone', async () => {
      const world = seedWorld();
      const openSendPicker = vi.spyOn(world, 'openSendPicker').mockImplementation(() => {});
      const canvas = await mountView();

      tap(canvas, ['foe-1']);
      await flushPromises();
      expect(world.selectedArmyId).toBeNull();
      expect(labels()).toEqual(['Send army here', 'Tile']);

      await wrapper.getComponent(ArmyRingMenu).findAll('.ring-bubble')[0].trigger('click');
      await flushPromises();

      // A quarter into its step the marker is still on the hex it left.
      expect(openSendPicker).toHaveBeenCalledTimes(1);
      expect(openSendPicker.mock.calls[0][0]).toEqual({ q: 2, r: 2 });
      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
    });

    it('"Tile" gives way to the normal ring of the hex under the click', async () => {
      seedWorld();
      const canvas = await mountView();
      tap(canvas, ['foe-1']);
      await flushPromises();

      await wrapper.getComponent(ArmyRingMenu).findAll('.ring-bubble')[1].trigger('click');
      await flushPromises();

      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
      const tileRing = wrapper.findAllComponents(RingMenu).find((r) => r.props('hubLabel') === 'Grassland');
      expect(tileRing).toBeDefined();
      expect(tileRing!.props('hubSub')).toBe(`HEX ${ARMY_AT.q}, ${ARMY_AT.r}`);
    });

    it('"Tile" opens the tile ring even while the quick upgrade applies (it never orders a level)', async () => {
      const world = seedWorld();
      const building = { ...tileAt(ARMY_AT.q, ARMY_AT.r), buildingType: 'lumberjack', buildingLevel: 1, ownerId: 's1' } as unknown as Tile;
      vi.spyOn(world.model, 'getTile').mockImplementation((() => building) as never);
      const upgrade = vi.spyOn(world, 'queueBuildOptimistic').mockResolvedValue(undefined as never);
      useQuickUpgradeStore().on = true;
      expect(useQuickUpgradeStore().applies).toBe(true);
      const canvas = await mountView();
      canvas.vm.$emit('army-tap', 'foe-1', { x: 650, y: 390 }, { ...hitFor(['foe-1']), tile: building });
      await flushPromises();

      await wrapper.getComponent(ArmyRingMenu).findAll('.ring-bubble')[1].trigger('click');
      await flushPromises();

      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
      expect(wrapper.findAllComponents(RingMenu).length).toBe(1);
      expect(upgrade).not.toHaveBeenCalled();
    });

    it('its Tile bubble opens the tile ring in build mode too, and builds nothing', async () => {
      const world = seedWorld();
      const queueBuild = vi.spyOn(world, 'queueBuildOptimistic').mockResolvedValue(undefined as never);
      const canvas = await mountView();
      useQuickUpgradeStore().startBuild('farm');
      tap(canvas, ['own-1']);
      await flushPromises();

      wrapper.getComponent(ArmyRingMenu).vm.$emit('tile');
      await flushPromises();

      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
      expect(queueBuild).not.toHaveBeenCalled();
      expect(useQuickUpgradeStore().buildMode).toBe('farm');
    });

    it('picking one of several own armies from the list selects it', async () => {
      const world = seedWorld();
      world.armies = [ownArmy(), ownArmy({ id: 'own-2', stacks: [{ unit: 'axeman', count: 5 }] })];
      const canvas = await mountView();
      tap(canvas, ['own-1', 'own-2']);
      await flushPromises();
      expect(world.selectedArmyId).toBe('own-1');

      await wrapper.getComponent(ArmyRingMenu).findAll('.ring-bubble')[1].trigger('click');
      await flushPromises();

      expect(world.selectedArmyId).toBe('own-2');
      expect(wrapper.getComponent(RingMenu).props('hubSub')).toBe('5 men');
    });

    it('several armies under the click open one ring with the list', async () => {
      seedWorld();
      const canvas = await mountView();

      tap(canvas, ['foe-1', 'own-1']);
      await flushPromises();

      expect(wrapper.getComponent(RingMenu).props('hubLabel')).toBe('2 armies');
      expect(labels()).toEqual(['Rival · 62', 'Yours · 77']);
    });

    it('while a route is being composed the tap is left to the tile and no ring opens', async () => {
      const world = seedWorld();
      world.fieldOrderDraft = { armyId: 'own-1', route: [] } as never;
      const canvas = await mountView();

      tap(canvas, ['own-1']);
      await flushPromises();

      expect(stops(canvas)).toBe(false);
      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
      expect(world.selectedArmyId).toBeNull();
    });

    it('with the send picker open the tap is the picker\'s: no army ring', async () => {
      const world = seedWorld();
      world.sendPicker = { coord: { q: 5, r: 5 }, selectedId: null } as never;
      const canvas = await mountView();

      tap(canvas, ['own-1']);
      await flushPromises();

      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
    });

    it('a tap on something that is no army of the HUD reaches the tile', async () => {
      seedWorld();
      const canvas = await mountView();

      tap(canvas, ['own-1:camp-land']);
      await flushPromises();

      expect(stops(canvas)).toBe(false);
      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
    });
  });

  describe('phone tap', () => {
    it('our own army opens the queue drawer on its detail and selects it', async () => {
      const world = seedWorld();
      const canvas = await mountView(true);

      tap(canvas, ['own-1']);
      await flushPromises();

      expect(openArmy).toHaveBeenCalledWith('own-1');
      expect(world.selectedArmyId).toBe('own-1');
      expect(stops(canvas)).toBe(true);
      expect(wrapper.findComponent(ArmyRingMenu).exists()).toBe(false);
    });

    it('a foreign army opens the sheet with its card and a Send army here button that opens the picker', async () => {
      const world = seedWorld();
      const openSendPicker = vi.spyOn(world, 'openSendPicker').mockImplementation(() => {});
      const canvas = await mountView(true);

      tap(canvas, ['foe-1']);
      await flushPromises();

      const sheet = wrapper.getComponent(ArmyPhoneSheet);
      expect(sheet.props('armyIds')).toEqual(['foe-1']);
      expect(sheet.find('[data-testid="army-info-card"]').exists()).toBe(true);
      expect(openArmy).not.toHaveBeenCalled();

      await sheet.get('[data-testid="army-sheet-send"]').trigger('click');
      await flushPromises();
      expect(openSendPicker).toHaveBeenCalledTimes(1);
    });

    it('several armies list first; an own row goes to the drawer detail, a foreign row to its card', async () => {
      seedWorld();
      const canvas = await mountView(true);

      tap(canvas, ['foe-2', 'own-1', 'foe-1']);
      await flushPromises();

      const sheet = wrapper.getComponent(ArmyPhoneSheet);
      expect(sheet.findAll('.army-sheet-row').map((r) => r.text())).toEqual(['Guild army9 men', 'Your army77 men', 'Rival army62 men']);

      await sheet.get('[data-testid="army-sheet-row-foe-1"]').trigger('click');
      expect(sheet.get('[data-testid="army-info-card"]').attributes('data-kind')).toBe('foreign');
      expect(sheet.get('.t').text()).toBe('Rival army');

      await sheet.get('[data-testid="army-sheet-back"]').trigger('click');
      await sheet.get('[data-testid="army-sheet-row-own-1"]').trigger('click');
      expect(openArmy).toHaveBeenCalledWith('own-1');
    });
  });
});
