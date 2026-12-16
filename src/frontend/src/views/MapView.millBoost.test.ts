// @vitest-environment jsdom
//
// The mill boost card as MapView wires it: with one of the player's boosted producers selected, the mouse over the ring's hub shows
// the breakdown beside the ring, the mouse over a boosting mill's mark (the map is locked behind the ring) shows that mill's share,
// and on a phone the breakdown opens with the ring, a first tap on a mill's mark shows its share and a second one selects the mill.
// The map is a stand-in whose renderer answers `millSourceAt` as the test says; the ring, the card and the overlay wiring are real.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import MapView from './MapView.vue';
import RingMenu from '../components/hud/RingMenu.vue';
import MillBoostTooltip from '../components/hud/MillBoostTooltip.vue';
import { useWorldStore } from '../stores/world';
import { useAuthStore } from '../stores/auth';
import { usePlayerStore } from '../stores/player';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { createTestI18n } from '../test/i18n';
import enHud from '../i18n/locales/en/hud.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';
import enCommon from '../i18n/locales/en/common.json';
import type { Tile } from '../lib/map/types';

vi.mock('../config', async (importOriginal) => ({ ...(await importOriginal<object>()), DEMO_MODE: false }));

const LUMBERJACK = { q: 2, r: 0 };
const SAWMILL_5 = { q: 3, r: 0 }; // level 5: +25%
const SAWMILL_6 = { q: 1, r: 0 }; // level 6: +30%
const placed: Record<string, Partial<Tile>> = {
  [`${LUMBERJACK.q},${LUMBERJACK.r}`]: { buildingType: 'lumberjack', buildingLevel: 3 },
  [`${SAWMILL_5.q},${SAWMILL_5.r}`]: { buildingType: 'sawmill', buildingLevel: 5 },
  [`${SAWMILL_6.q},${SAWMILL_6.r}`]: { buildingType: 'sawmill', buildingLevel: 6 },
};
const tileAt = (q: number, r: number) => ({ q, r, terrain: 'grass', ownerId: 's1', ...placed[`${q},${r}`] }) as Tile;

const renderer = {
  hexCenterScreen: vi.fn(() => ({ x: 300, y: 200 })),
  millSourceAt: vi.fn((): { q: number; r: number } | null => null),
  beginDragFrom: vi.fn(),
  setAreaOverlay: vi.fn(),
  setMillSources: vi.fn(),
  cameraFrame: { camera: { x: 0, y: 0, zoom: 1 }, viewport: { width: 0, height: 0 } },
};
const stubRenderer = new Proxy(renderer, { get: (t, key) => (key in t ? (t as never)[key] : () => undefined) });

const CanvasStub = defineComponent({
  name: 'SettlementCanvas',
  emits: ['hex-click', 'hover'],
  setup(_props, { expose }) {
    expose({ renderer: stubRenderer });
    return () => h('div', { class: 'canvas-stub' });
  },
});

describe('MapView mill boost card', () => {
  let wrapper: VueWrapper;

  async function mountView(phone: boolean) {
    vi.stubGlobal(
      'matchMedia',
      (query: string) => ({ matches: phone, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    );
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: MapView }] });
    await router.push('/settlement');
    wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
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
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: false } as never;
    const world = useWorldStore();
    world.selectedSettlementId = 's1';
    world.hud.buildings = [];
    vi.spyOn(world, 'startHudSync').mockImplementation(() => {});
    vi.spyOn(world, 'refreshWorldSettlements').mockResolvedValue(undefined as never);
    vi.spyOn(world, 'fetchFogMask').mockResolvedValue(undefined as never);
    vi.spyOn(useBuildingCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(useUnitCatalogueStore(), 'load').mockResolvedValue(undefined as never);
    vi.spyOn(world.model, 'getTile').mockImplementation(((q: number, r: number) => tileAt(q, r)) as never);
    usePlayerStore().id = 'p1';
    return world;
  }

  const card = () => wrapper.getComponent(MillBoostTooltip);
  const cardText = () => wrapper.find('[data-testid="mill-boost-tooltip"]').text();
  async function openRingOn(canvas: Awaited<ReturnType<typeof mountView>>, at = LUMBERJACK) {
    canvas.vm.$emit('hex-click', at, tileAt(at.q, at.r), { x: 600, y: 360 });
    await flushPromises();
  }
  const pointer = (type: string, pointerType: string) => Object.assign(new Event(type, { bubbles: true }), { pointerType, clientX: 50, clientY: 60 });

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    renderer.millSourceAt.mockReset().mockReturnValue(null);
    renderer.setMillSources.mockReset();
    renderer.beginDragFrom.mockReset();
  });
  afterEach(() => {
    wrapper?.unmount();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('desktop', () => {
    it('marks the mills on the map and shows nothing until the mouse is on the hub, then the breakdown with the sum', async () => {
      seedWorld();
      const canvas = await mountView(false);
      await openRingOn(canvas);
      expect(renderer.setMillSources.mock.lastCall![0].sources.map((s: { label: string }) => s.label)).toEqual(['+30%', '+25%']);
      expect(card().props('mode')).toBeNull();

      await wrapper.get('.ring-hub').element.dispatchEvent(pointer('pointerenter', 'mouse'));
      await flushPromises();
      expect(card().props('mode')).toBe('breakdown');
      expect(cardText()).toBe('Mill boost' + 'Sawmill · level 6+30%' + 'Sawmill · level 5+25%' + 'Wood+55%');

      wrapper.get('.ring-hub').element.dispatchEvent(pointer('pointerleave', 'mouse'));
      await flushPromises();
      expect(card().props('mode')).toBeNull();
    });

    it('shows one mill\'s level and share while the mouse is on its mark behind the ring, and hides it on leaving', async () => {
      seedWorld();
      const canvas = await mountView(false);
      await openRingOn(canvas);

      renderer.millSourceAt.mockReturnValue(SAWMILL_5);
      wrapper.get('.ring-backdrop').element.dispatchEvent(pointer('pointermove', 'mouse'));
      await flushPromises();
      expect(card().props('mode')).toBe('single');
      expect(cardText()).toBe('Mill boost' + 'Sawmill · level 5+25% wood');
      expect(wrapper.get('[data-testid="mill-boost-tooltip"]').classes()).toContain('at-above');

      wrapper.get('.ring-backdrop').element.dispatchEvent(pointer('pointerout', 'mouse'));
      await flushPromises();
      expect(card().props('mode')).toBeNull();
    });

    it('ignores touch pointers on the hub and the backdrop, and shows nothing for a producer no mill boosts', async () => {
      seedWorld();
      const canvas = await mountView(false);
      await openRingOn(canvas);
      wrapper.get('.ring-hub').element.dispatchEvent(pointer('pointerenter', 'touch'));
      await flushPromises();
      expect(card().props('mode')).toBeNull();
      wrapper.getComponent(RingMenu).vm.$emit('close');
      await flushPromises();

      await openRingOn(canvas, { q: 5, r: 5 });
      wrapper.get('.ring-hub').element.dispatchEvent(pointer('pointerenter', 'mouse'));
      await flushPromises();
      expect(card().props('mode')).toBeNull();
    });
  });

  describe('phone', () => {
    it('opens the breakdown together with the ring and closes it with the ring', async () => {
      seedWorld();
      const canvas = await mountView(true);
      await openRingOn(canvas);
      expect(card().props('mode')).toBe('breakdown');
      expect(card().props('dock')).not.toBeNull();

      wrapper.getComponent(RingMenu).vm.$emit('close');
      await flushPromises();
      expect(card().props('mode')).toBeNull();
    });

    it('a first tap on a mill\'s mark keeps the ring and shows that mill; a second tap closes the ring and selects the mill', async () => {
      const world = seedWorld();
      const canvas = await mountView(true);
      await openRingOn(canvas);
      renderer.millSourceAt.mockReturnValue(SAWMILL_5);

      wrapper.get('.ring-backdrop').element.dispatchEvent(pointer('pointerdown', 'touch'));
      await flushPromises();
      expect(wrapper.findComponent(RingMenu).exists()).toBe(true);
      expect(renderer.beginDragFrom).not.toHaveBeenCalled();
      expect(card().props('mode')).toBe('single');
      expect(cardText()).toBe('Mill boost' + 'Sawmill · level 5+25% wood');
      // Docked like the breakdown, not hung above the mill, where it would cover the ring's buttons.
      expect(wrapper.get('[data-testid="mill-boost-tooltip"]').classes().some((c) => c.startsWith('at-dock-'))).toBe(true);

      wrapper.get('.ring-backdrop').element.dispatchEvent(pointer('pointerdown', 'touch'));
      await flushPromises();
      expect(world.selectedSettlementId).toBe('s1');
      const ring = wrapper.getComponent(RingMenu);
      expect(ring.props('hubSub')).toContain(`${SAWMILL_5.q}`);
      expect(card().props('mode')).toBeNull();
    });

    it('a tap elsewhere closes the ring and starts the drag as before', async () => {
      seedWorld();
      const canvas = await mountView(true);
      await openRingOn(canvas);

      wrapper.get('.ring-backdrop').element.dispatchEvent(pointer('pointerdown', 'touch'));
      await flushPromises();
      expect(renderer.beginDragFrom).toHaveBeenCalledTimes(1);
      expect(wrapper.findComponent(RingMenu).exists()).toBe(false);
    });
  });
});
