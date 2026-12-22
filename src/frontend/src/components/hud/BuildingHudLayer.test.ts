// @vitest-environment jsdom
//
// The building HUD layer: one persistent marker per own building, the zoom tier deciding whether the box shows, the
// toggle (switch button and the H key behind the renderer's own key guard) and the right-most-on-top stacking. The
// renderer is a stand-in that only answers the four things the layer reads.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import BuildingHudDial from './BuildingHudDial.vue';
import BuildingHudLayer, { type BuildingHudRenderer } from './BuildingHudLayer.vue';
import { useWorldStore } from '../../stores/world';
import { useHudPrefsStore } from '../../stores/hudPrefs';
import { useAuthStore } from '../../stores/auth';
import { useQuickUpgradeStore } from '../../stores/quickUpgrade';
import type { ArmyOverlayMarker, PointerTarget } from '../../lib/map/HexMapRenderer';
import { installFakeAnimate, type FakeAnimate } from '../../test/fakeAnimate';
import { DIAL_REJECT_MS, constructionDialsFromQueue, rejectDialAt, type BlockedMarker, type ConstructionDial } from '../../lib/map/constructionDial';
import { markerScale } from '../../lib/hud/buildingHud';
import { makePendingOrder } from '../../lib/hud/pendingBuild';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';

/** A marker at the smallest zoom, fully hovered: lifted to the size where the compact box shows. */
const HOVERED_SMALLEST = markerScale(0.3, 1);

// The live building list (`hud.buildings`) is the source under test; the demo reads the local model instead.
vi.mock('../../config', () => ({ DEMO_MODE: false, API_BASE_URL: '/api/v1' }));

// Phone or desktop: the switch is the layer's own button on a phone and the panel column's first icon on desktop.
const mobile = vi.hoisted(() => ({ value: true }));
vi.mock('../../composables/useIsMobile', async () => {
  const { ref } = await import('vue');
  return { useIsMobile: () => ref(mobile.value) };
});

let frames: FrameRequestCallback[] = [];
let mounted: { frameObserver: (() => void) | null } | null = null;
/** One bare animation frame: runs what asked for one (a dial's own animation), but the layer's placement ignores it. */
function runAnimationFrame() {
  const callbacks = frames;
  frames = [];
  callbacks.forEach((cb) => cb(0));
}
/** One rendered map frame: the renderer calls the layer's frame observer (the layer has no animation-frame loop of its own). */
function runFrame() {
  mounted?.frameObserver?.();
  runAnimationFrame();
}

function fakeRenderer(overrides: Partial<BuildingHudRenderer> = {}) {
  let dials: ConstructionDial[] = [];
  let blocked: BlockedMarker[] = [];
  const renderer = {
    // Screen x grows with q, so the stacking order is easy to predict.
    dialScreenPoint: (coord: { q: number; r: number }) => ({ x: 100 + coord.q * 80, y: 300 + coord.r * 10 }),
    // The point an army is drawn at: a standing army's is its hex's dial point.
    armyHudScreenPoint: (army: ArmyOverlayMarker): { x: number; y: number } => renderer.dialScreenPoint(army.position),
    // The progress dial's map scale: 1 is the size at the settlement's default zoom.
    dialMapScale: 1,
    keyDrivesMap: vi.fn(() => true),
    // The mouse over the map and the hex under it; a test sets them to hover a marker.
    mousePoint: null as { x: number; y: number } | null,
    hoveredHexKey: null as string | null,
    tapObserver: null as ((screen: { x: number; y: number }) => void) | null,
    setTapObserver(fn: ((screen: { x: number; y: number }) => void) | null) {
      this.tapObserver = fn;
    },
    target: null as PointerTarget | null,
    /** The layer's answer to `at` (the hex the dial at a point belongs to), as the renderer calls it; null when unset. */
    pointerTarget: null as ((screen: { x: number; y: number }) => { q: number; r: number } | null) | null,
    setPointerTarget(target: PointerTarget | null) {
      this.target = target;
      this.pointerTarget = target ? (screen) => target.at(screen) : null;
    },
    frameObserver: null as (() => void) | null,
    setFrameObserver(fn: (() => void) | null) {
      this.frameObserver = fn;
    },
    markerOcclusionCircle: null as { x: number; y: number; r: number } | null,
    fogCoversMap: false,
    // Whether the layer has the settlement name badges faded out (the markers cover them).
    badgeCovered: false,
    setSettlementBadgeCovered(covered: boolean) {
      this.badgeCovered = covered;
    },
    // The renderer's construction dials; a test replaces the array to change them, and the layer is told, like the renderer does.
    get constructionDialList(): ConstructionDial[] {
      return dials;
    },
    set constructionDialList(next: ConstructionDial[]) {
      dials = next;
      this.hudListObserver?.();
    },
    // The markers playing the blocked-upgrade animation; replaced and told the same way.
    get blockedMarkerList(): BlockedMarker[] {
      return blocked;
    },
    set blockedMarkerList(next: BlockedMarker[]) {
      blocked = next;
      this.hudListObserver?.();
    },
    hudListObserver: null as (() => void) | null,
    setHudListObserver(fn: (() => void) | null) {
      this.hudListObserver = fn;
    },
    ...overrides,
  };
  return renderer as BuildingHudRenderer & {
    dialMapScale: number;
    keyDrivesMap: ReturnType<typeof vi.fn>;
    mousePoint: { x: number; y: number } | null;
    markerOcclusionCircle: { x: number; y: number; r: number } | null;
    fogCoversMap: boolean;
    hoveredHexKey: string | null;
    tapObserver: ((screen: { x: number; y: number }) => void) | null;
    pointerTarget: ((screen: { x: number; y: number }) => { q: number; r: number } | null) | null;
    target: PointerTarget | null;
    frameObserver: (() => void) | null;
    badgeCovered: boolean;
    constructionDialList: ConstructionDial[];
    blockedMarkerList: BlockedMarker[];
    hudListObserver: (() => void) | null;
  };
}

function mountLayer(renderer: BuildingHudRenderer, armies: ArmyOverlayMarker[] = []) {
  mounted = renderer as unknown as { frameObserver: (() => void) | null };
  return mount(BuildingHudLayer, {
    props: { renderer, armies },
    attachTo: document.body,
    global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
  });
}

function seedBuildings() {
  const world = useWorldStore();
  world.selectedSettlementId = 'settlement-1';
  world.hud.buildings = [
    { q: 3, r: 0, type: 'barracks', level: 2 },
    { q: 1, r: 0, type: 'longhouse', level: 1 },
    { q: 2, r: 0, type: 'tower', level: 25 },
    // A wall segment has no level to show.
    { q: 4, r: 0, type: 'palisade', level: 1 },
    // A bridge does get a marker.
    { q: 5, r: 0, type: 'bridge', level: 1 },
  ];
  return world;
}

const keyDown = (key: string, init: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ...init }));

describe('BuildingHudLayer', () => {
  let wrapper: VueWrapper | undefined;

  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    // Building info starts off for a player; these tests start from it switched on (levels and details).
    localStorage.setItem('bjarnoy.hudBuildingInfo', 'full');
    frames = [];
    mounted = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    // jsdom has no ResizeObserver, which the layer requires: a silent one that never reports a size (the box tests below
    // replace it with one a test can drive).
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    vi.unstubAllGlobals();
  });

  it('renders one marker per building that is not a wall, bridges included', () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    const coords = wrapper.findAll('.hud-marker').map((m) => m.attributes('data-coord'));
    expect(coords.sort()).toEqual(['1,0', '2,0', '3,0', '5,0']);
    expect(wrapper.get('[data-coord="3,0"] .hud-marker__inner').attributes('aria-label')).toBe('Barracks, level 2');
  });

  it('shows the level in the dial and a max ring for a building at its ceiling', () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('2');
    // The tower stands at level 25, its maximum: gold full ring.
    expect(wrapper.get('[data-coord="2,0"] polygon:nth-of-type(2)').attributes('stroke')).toBe('#ffd23f');
  });

  it('puts every marker on its building each frame with a transform', () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    runFrame();
    // The dial's centre sits on the progress dial's centre, scaled by the map scale.
    expect(wrapper.get<HTMLElement>('[data-coord="2,0"]').element.style.transform).toBe('translate3d(260.0px, 300.0px, 0) scale(1.000)');
  });

  it('places the markers from the renderer frame, from the camera of that same frame, and not from animation frames', () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    const el = () => wrapper!.get<HTMLElement>('[data-coord="2,0"]').element;
    expect(el().style.transform).toBe('translate3d(260.0px, 300.0px, 0) scale(1.000)');

    // The camera moves, but the canvas has not rendered yet: animation frames alone do not move the markers.
    renderer.dialScreenPoint = (coord) => ({ x: 500 + coord.q * 80, y: 40 });
    renderer.dialMapScale = 0.5;
    runAnimationFrame();
    runAnimationFrame();
    expect(el().style.transform).toBe('translate3d(260.0px, 300.0px, 0) scale(1.000)');

    // The renderer's frame places them from the camera it just drew.
    runFrame();
    expect(el().style.transform).toBe('translate3d(660.0px, 40.0px, 0) scale(0.500)');
    expect(frames).toEqual([]);
  });

  it('hands the frame and list observers to a renderer it is given later and lets go of the old one', async () => {
    seedBuildings();
    const first = fakeRenderer();
    wrapper = mountLayer(first);
    expect(first.frameObserver).toBeTypeOf('function');
    expect(first.hudListObserver).toBeTypeOf('function');
    const second = fakeRenderer();
    await wrapper.setProps({ renderer: second });
    expect(first.frameObserver).toBeNull();
    expect(first.hudListObserver).toBeNull();
    expect(second.frameObserver).toBeTypeOf('function');
    expect(second.hudListObserver).toBeTypeOf('function');
    wrapper.unmount();
    wrapper = undefined;
    expect(second.frameObserver).toBeNull();
    expect(second.hudListObserver).toBeNull();
  });

  it('tells the renderer to hide the settlement badges while building info is on, and to bring them back when it goes off', async () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    // Building info is on by default.
    expect(useHudPrefsStore().buildingInfo).toBe(true);
    expect(renderer.badgeCovered).toBe(true);
    useHudPrefsStore().setBuildingHudMode('off');
    await flushPromises();
    expect(renderer.badgeCovered).toBe(false);
    useHudPrefsStore().setBuildingHudMode('full');
    await flushPromises();
    expect(renderer.badgeCovered).toBe(true);
  });

  it('uncovers the badges of the renderer it lets go of, and covers those of the one it is given', async () => {
    seedBuildings();
    const first = fakeRenderer();
    wrapper = mountLayer(first);
    const second = fakeRenderer();
    await wrapper.setProps({ renderer: second });
    expect(first.badgeCovered).toBe(false);
    expect(second.badgeCovered).toBe(true);
    wrapper.unmount();
    wrapper = undefined;
    expect(second.badgeCovered).toBe(false);
  });

  it('scales the whole marker with the map like the progress dial', () => {
    seedBuildings();
    const renderer = fakeRenderer({ dialMapScale: 0.8 });
    wrapper = mountLayer(renderer);
    runFrame();
    expect(wrapper.get<HTMLElement>('[data-coord="2,0"]').element.style.transform).toContain('scale(0.800)');
    renderer.dialMapScale = 2;
    runFrame();
    expect(wrapper.get<HTMLElement>('[data-coord="2,0"]').element.style.transform).toContain('scale(2.000)');
  });

  it('shows the box from mid on, the dial alone before that, the level alone below that, and the bare ring on far', async () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    const at = async (scale: number) => {
      renderer.dialMapScale = scale;
      runFrame();
      await wrapper!.vm.$nextTick();
    };
    const marker = () => wrapper!.get('[data-coord="3,0"]');
    await at(1);
    expect(marker().attributes('data-tier')).toBe('mid');
    expect(marker().find('.hud-marker__box').exists()).toBe(true);

    await at(1.5);
    expect(marker().attributes('data-tier')).toBe('near');
    expect(marker().find('.hud-marker__box').exists()).toBe(true);

    // The box text would be under the minimum size: the dial with its level, no box.
    await at(0.8);
    expect(marker().attributes('data-tier')).toBe('dial');
    expect(marker().find('.hud-marker__box').exists()).toBe(false);
    expect(marker().find('text').text()).toBe('2');

    // Where the progress dial hides its countdown: the level's larger font still reads, so the level stays.
    await at(0.64);
    expect(marker().attributes('data-tier')).toBe('level');
    expect(marker().find('.hud-marker__box').exists()).toBe(false);
    expect(marker().find('text').text()).toBe('2');

    // The level would be under the minimum size too: ring only, no number, no box.
    await at(0.4);
    expect(marker().attributes('data-tier')).toBe('far');
    expect(marker().find('.hud-marker__box').exists()).toBe(false);
    expect(marker().find('text').exists()).toBe(false);
    expect(marker().find('svg.hud-dial polygon').exists()).toBe(true);
  });

  it('grows a hovered marker (markerScale) and brings it to the front, then lets it shrink back', async () => {
    seedBuildings();
    const renderer = fakeRenderer({ dialMapScale: 0.5 });
    wrapper = mountLayer(renderer);
    runFrame();
    await wrapper.vm.$nextTick();
    const el = () => wrapper!.get<HTMLElement>('[data-coord="1,0"]');
    expect(el().element.style.transform).toContain('scale(0.500)');
    expect(el().attributes('data-tier')).toBe('far');

    // The mouse is on the dial (the marker's dial sits at x 180, y 300): no DOM event, the map's own pointer decides.
    renderer.mousePoint = { x: 182, y: 302 };
    // Frames are 0 ms apart in the test; the tween needs real time, so step the clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(60);
      runFrame();
    }
    vi.useRealTimers();
    await wrapper.vm.$nextTick();
    expect(el().element.style.transform).toContain(`scale(${HOVERED_SMALLEST.toFixed(3)})`);
    expect(el().attributes('data-tier')).toBe('mid');
    expect(el().find('.hud-marker__box').exists()).toBe(true);
    // Left-most by x, yet above the markers to its right.
    expect(Number(el().element.style.zIndex)).toBe(3);

    renderer.mousePoint = null;
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(60);
      runFrame();
    }
    vi.useRealTimers();
    expect(el().element.style.transform).toContain('scale(0.500)');
  });

  it('reveals a tapped marker on touch and closes it with the next tap elsewhere', async () => {
    seedBuildings();
    const renderer = fakeRenderer({ dialMapScale: 0.5 });
    wrapper = mountLayer(renderer);
    runFrame();
    vi.useFakeTimers({ toFake: ['Date'] });
    renderer.tapObserver!({ x: 181, y: 301 });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(60);
      runFrame();
    }
    expect(wrapper.get<HTMLElement>('[data-coord="1,0"]').element.style.transform).toContain(`scale(${HOVERED_SMALLEST.toFixed(3)})`);
    renderer.tapObserver!({ x: 600, y: 50 });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(60);
      runFrame();
    }
    vi.useRealTimers();
    expect(wrapper.get<HTMLElement>('[data-coord="1,0"]').element.style.transform).toContain('scale(0.500)');
  });

  it('grows the marker of the hex the mouse is over, even beside its dial', async () => {
    seedBuildings();
    const renderer = fakeRenderer({ dialMapScale: 0.5 });
    wrapper = mountLayer(renderer);
    renderer.hoveredHexKey = '1,0';
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(60);
      runFrame();
    }
    vi.useRealTimers();
    expect(wrapper.get<HTMLElement>('[data-coord="1,0"]').element.style.transform).toContain(`scale(${HOVERED_SMALLEST.toFixed(3)})`);
  });

  describe('hover and tap on the box', () => {
    // jsdom has no layout and no ResizeObserver: a stand-in that reports whatever size a test gives the observed box.
    const observeOptions: (ResizeObserverOptions | undefined)[] = [];
    let observers: { cb: ResizeObserverCallback; targets: Set<Element>; disconnected: boolean }[] = [];
    beforeEach(() => {
      observers = [];
      vi.stubGlobal(
        'ResizeObserver',
        class {
          readonly rec = { cb: undefined as unknown as ResizeObserverCallback, targets: new Set<Element>(), disconnected: false };
          constructor(cb: ResizeObserverCallback) {
            this.rec.cb = cb;
            observers.push(this.rec);
          }
          observe(el: Element, options?: ResizeObserverOptions) {
            observeOptions.push(options);
            this.rec.targets.add(el);
          }
          unobserve(el: Element) {
            this.rec.targets.delete(el);
          }
          disconnect() {
            this.rec.disconnected = true;
          }
        },
      );
    });

    /** Gives every observed box the unscaled size 100 x 40 and fires the observers. */
    function sizeBoxes() {
      for (const o of observers) {
        const entries = [...o.targets].map((target) => {
          Object.defineProperty(target, 'offsetWidth', { configurable: true, value: 100 });
          Object.defineProperty(target, 'offsetHeight', { configurable: true, value: 40 });
          return { target, contentRect: { width: 1000, height: 800 } } as ResizeObserverEntry;
        });
        o.cb(entries, {} as ResizeObserver);
      }
    }
    async function mountAt(scale: number) {
      seedBuildings();
      const renderer = fakeRenderer({ dialMapScale: scale });
      wrapper = mountLayer(renderer);
      runFrame();
      await wrapper.vm.$nextTick();
      sizeBoxes();
      runFrame();
      return renderer;
    }
    function advance(frameCount = 5) {
      vi.useFakeTimers({ toFake: ['Date'] });
      for (let i = 0; i < frameCount; i++) {
        vi.advanceTimersByTime(60);
        runFrame();
      }
      vi.useRealTimers();
    }
    const scaleOf = () => wrapper!.get<HTMLElement>('[data-coord="1,0"]').element.style.transform;

    it("grows a marching army's pill with the mouse on the pill, not on the hex it counts as standing on", async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      const now = Date.now();
      const out: ArmyOverlayMarker = {
        id: 'out',
        position: { q: 6, r: 0 },
        selected: false,
        returning: false,
        isFleet: false,
        visionRadius: 0,
        stacks: [{ unit: 'spearman', count: 5 }],
        movement: {
          path: [
            { q: 6, r: 0 },
            { q: 7, r: 0 },
          ],
          cumulativeHours: [0, 2],
          edgeHours: [0, 1],
          departedAtMs: now - 1.5 * 3_600_000,
          arrivesAtMs: now + 0.5 * 3_600_000,
        },
      };
      renderer.armyHudScreenPoint = () => ({ x: 500, y: 200 });
      wrapper = mountLayer(renderer, [out]);
      runFrame();
      await flushPromises();
      sizeBoxes();
      runFrame();
      const pillScale = () => wrapper!.get<HTMLElement>('[data-army="out"]').element.style.transform;
      expect(pillScale()).toContain('scale(1.000)');
      // On the hex the army counts as standing on, away from the pill: no hover.
      renderer.hoveredHexKey = '7,0';
      renderer.mousePoint = { x: 900, y: 600 };
      advance();
      expect(pillScale()).toContain('scale(1.000)');
      // On the pill (100 x 40, centred on 500, 200).
      renderer.mousePoint = { x: 520, y: 210 };
      advance();
      expect(pillScale()).not.toContain('scale(1.000)');
    });

    it('grows a marker 1.3x when the mouse is on the dial, even zoomed in', async () => {
      const renderer = await mountAt(1.5);
      expect(scaleOf()).toContain('scale(1.500)');
      renderer.mousePoint = { x: 180, y: 300 };
      advance();
      expect(scaleOf()).toContain('scale(1.950)');
    });

    it('takes no pointer on the box: the mouse on it hovers no marker and draws the box see-through', async () => {
      const renderer = await mountAt(1.5);
      const box = () => wrapper!.get('[data-coord="1,0"] .hud-marker__box');
      // The dial is at x 180, y 300; its disc is about 41 px. The box is 100 x 40 unscaled, i.e. 150 x 60 at 1.5: it spans
      // x 180..330, y 270..330. (225, 328) is on the box, off its disc and off the neighbour's dial.
      renderer.mousePoint = { x: 225, y: 328 };
      advance();
      expect(scaleOf()).toContain('scale(1.500)');
      expect(box().classes()).toContain('hud-marker__box--see-through');
      // Off the box it is drawn as usual again.
      renderer.mousePoint = { x: 300, y: 260 };
      advance();
      expect(box().classes()).not.toContain('hud-marker__box--see-through');
      // The box starts under the dial: the mouse on the dial hovers the marker, and its box stays solid.
      renderer.mousePoint = { x: 190, y: 300 };
      advance();
      expect(scaleOf()).toContain('scale(1.950)');
      expect(box().classes()).not.toContain('hud-marker__box--see-through');
    });

    it('a touch tap on a box reveals nothing and reaches the hex under it', async () => {
      // One building, so no neighbour's dial lies over the point.
      const world = seedBuildings();
      world.hud.buildings = [{ q: 1, r: 0, type: 'longhouse', level: 1 }];
      const renderer = fakeRenderer({ dialMapScale: 1.5 });
      wrapper = mountLayer(renderer);
      runFrame();
      await wrapper.vm.$nextTick();
      sizeBoxes();
      runFrame();
      // On the box (x 180..330, y 270..330), off the dial disc.
      expect(renderer.pointerTarget!({ x: 300, y: 320 })).toBeNull();
      renderer.tapObserver!({ x: 300, y: 320 });
      advance();
      expect(scaleOf()).toContain('scale(1.500)');
      // On the dial it reveals the marker.
      renderer.tapObserver!({ x: 181, y: 301 });
      advance();
      expect(scaleOf()).toContain('scale(1.950)');
    });

    it('the hex under a box decides the hover, and the box over it turns see-through', async () => {
      const renderer = await mountAt(1.5);
      const scaleAt = (key: string) => wrapper!.get<HTMLElement>(`[data-coord="${key}"]`).element.style.transform;
      // On the box of 1,0 and off every dial disc, while the hex under the mouse is 3,0's (whose dial, even grown, stays clear).
      renderer.mousePoint = { x: 225, y: 328 };
      renderer.hoveredHexKey = '3,0';
      advance();
      expect(scaleAt('1,0')).toContain('scale(1.500)');
      expect(scaleAt('3,0')).toContain('scale(1.950)');
      expect(wrapper!.get('[data-coord="1,0"] .hud-marker__box').classes()).toContain('hud-marker__box--see-through');
    });

    it('of two dials under the mouse the one stacked on top wins: the hovered one, else the right-most', async () => {
      const renderer = await mountAt(1.5);
      const scaleAt = (key: string) => wrapper!.get<HTMLElement>(`[data-coord="${key}"]`).element.style.transform;
      // Between the dials of 1,0 (x 180) and 2,0 (x 260), on both discs: the right-most one.
      renderer.mousePoint = { x: 220, y: 300 };
      advance();
      expect(scaleAt('2,0')).toContain('scale(1.950)');
      expect(scaleAt('1,0')).toContain('scale(1.500)');
      // Nearer 1,0, still on the grown disc of 2,0: the one already hovered stays on top.
      renderer.mousePoint = { x: 215, y: 300 };
      advance();
      expect(scaleAt('2,0')).toContain('scale(1.950)');
    });

    it('tells the map only when the mouse starts or stops hovering a marker, not for a tap', async () => {
      const renderer = await mountAt(1.5);
      const hovering = () => wrapper!.emitted('update:hovering') ?? [];
      expect(hovering()).toEqual([]);
      renderer.mousePoint = { x: 180, y: 300 };
      advance();
      advance();
      expect(hovering()).toEqual([[true]]);
      // From one marker to its neighbour: still hovering, nothing sent.
      renderer.mousePoint = { x: 260, y: 300 };
      advance();
      expect(hovering()).toEqual([[true]]);
      renderer.mousePoint = null;
      renderer.hoveredHexKey = null;
      advance();
      expect(hovering()).toEqual([[true], [false]]);
      // A touch tap reveals the marker but is no mouse hover.
      renderer.tapObserver!({ x: 181, y: 301 });
      advance();
      expect(hovering()).toEqual([[true], [false]]);
    });

    it('tells the map the hover is over when the hovered marker goes away with the last one', async () => {
      const renderer = await mountAt(1.5);
      const hovering = () => wrapper!.emitted('update:hovering') ?? [];
      renderer.mousePoint = { x: 180, y: 300 };
      advance();
      expect(hovering()).toEqual([[true]]);
      // Nothing left to place (every building gone, no construction dial): the tooltip must come back all the same.
      useWorldStore().hud.buildings = [];
      useWorldStore().hud.tick += 1;
      await wrapper!.vm.$nextTick();
      advance();
      expect(wrapper!.findAll('[data-coord]')).toHaveLength(0);
      expect(hovering()).toEqual([[true], [false]]);
    });

    it('observes the border box and takes its size from the entry, falling back to the layout size', async () => {
      const renderer = await mountAt(1.5);
      expect(observeOptions.length).toBeGreaterThan(0);
      expect(observeOptions.every((o) => o?.box === 'border-box')).toBe(true);
      // The entry's border-box size (60 x 20) replaces the 100 x 40 the layout reported: the box spans x 180..270 at 1.5.
      for (const o of observers) {
        o.cb(
          [...o.targets].map((target) => ({ target, contentRect: { width: 1000, height: 800 }, borderBoxSize: [{ inlineSize: 60, blockSize: 20 }] }) as unknown as ResizeObserverEntry),
          {} as ResizeObserver,
        );
      }
      renderer.mousePoint = { x: 300, y: 300 };
      advance();
      // 300 is beyond the 90 px wide box of 1,0 (it is on 2,0's, which is hovered instead).
      expect(wrapper!.get<HTMLElement>('[data-coord="1,0"]').element.style.transform).toContain('scale(1.500)');
    });

    it('writes a marker transform only when it changed', async () => {
      const renderer = await mountAt(1.5);
      const el = wrapper!.get<HTMLElement>('[data-coord="1,0"]').element;
      const written = el.style.transform;
      expect(written).toContain('translate3d');
      // A frame that places the marker where it already is leaves the style alone (a foreign value survives it) ...
      el.style.transform = 'none';
      runFrame();
      expect(el.style.transform).toBe('none');
      // ... and one that moves it writes the new transform.
      renderer.dialScreenPoint = (coord) => ({ x: 500 + coord.q * 80, y: 300 + coord.r * 10 });
      runFrame();
      expect(el.style.transform).toContain('translate3d(580.0px');
    });

    it('stops observing a box that goes away and disconnects on unmount', async () => {
      const renderer = await mountAt(1.5);
      expect(observers.length).toBe(1);
      const observedBox = wrapper!.get('[data-coord="1,0"] .hud-marker__box').element;
      expect(observers[0]!.targets.has(observedBox)).toBe(true);
      renderer.dialMapScale = 0.8;
      runFrame();
      await wrapper!.vm.$nextTick();
      expect(wrapper!.find('[data-coord="1,0"] .hud-marker__box').exists()).toBe(false);
      expect(observers[0]!.targets.has(observedBox)).toBe(false);
      wrapper!.unmount();
      wrapper = undefined;
      expect(observers[0]!.disconnected).toBe(true);
    });
  });

  it('takes no pointer events itself and stops listening to the map when it goes away', () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    expect(renderer.tapObserver).toBeTypeOf('function');
    expect(renderer.pointerTarget).toBeTypeOf('function');
    wrapper.unmount();
    wrapper = undefined;
    expect(renderer.tapObserver).toBeNull();
    expect(renderer.pointerTarget).toBeNull();
  });

  it("sends a click on a marker's dial to the marker's own hex, not the one it is drawn over", () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    // The longhouse's dial sits at (180, 300), the tower's at (260, 300).
    expect(renderer.pointerTarget!({ x: 181, y: 290 })).toEqual({ q: 1, r: 0 });
    expect(renderer.pointerTarget!({ x: 262, y: 310 })).toEqual({ q: 2, r: 0 });
    // Off every marker: the map's own hex under the pointer.
    expect(renderer.pointerTarget!({ x: 600, y: 50 })).toBeNull();
  });

  it('tells the map which hexes carry a marker, so the tile tooltip stays away there', () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    expect(renderer.target!.marksHex('1,0')).toBe(true);
    expect(renderer.target!.marksHex('9,9')).toBe(false);
    // Building info off: no marker, the hex is a plain tile again.
    useHudPrefsStore().setBuildingHudMode('off');
    return flushPromises().then(() => {
      runFrame();
      expect(renderer.target!.marksHex('1,0')).toBe(false);
    });
  });

  it('leaves a click on a marker to the hex under it while a route is plotted or the send picker is open', () => {
    const world = seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    world.dispatchDraft = { armyId: 'a' } as unknown as typeof world.dispatchDraft;
    expect(renderer.pointerTarget!({ x: 181, y: 290 })).toBeNull();
    world.dispatchDraft = null;
    world.fieldOrderDraft = { armyId: 'a' } as unknown as typeof world.fieldOrderDraft;
    expect(renderer.pointerTarget!({ x: 181, y: 290 })).toBeNull();
    world.fieldOrderDraft = null;
    world.sendPicker = {} as unknown as typeof world.sendPicker;
    expect(renderer.pointerTarget!({ x: 181, y: 290 })).toBeNull();
    world.sendPicker = null;
    expect(renderer.pointerTarget!({ x: 181, y: 290 })).toEqual({ q: 1, r: 0 });
  });

  it('stacks markers by screen x, right-most on top', () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    runFrame();
    const z = (key: string) => Number(wrapper!.get<HTMLElement>(`[data-coord="${key}"]`).element.style.zIndex);
    expect(z('1,0')).toBeLessThan(z('2,0'));
    expect(z('2,0')).toBeLessThan(z('3,0'));
  });

  it('renders no switch of its own on desktop (the panel column has it)', () => {
    mobile.value = false;
    try {
      seedBuildings();
      wrapper = mountLayer(fakeRenderer());
      expect(wrapper.find('button.building-hud__toggle').exists()).toBe(false);
    } finally {
      mobile.value = true;
    }
  });

  it('steps full, levels only, off and back to full from the icon button, and remembers the choice', async () => {
    seedBuildings();
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    await flushPromises();
    const toggle = wrapper.get('button.building-hud__toggle');
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(toggle.attributes('aria-label')).toBe('Building info: levels and details (H)');
    expect(wrapper.findAll('.hud-marker__box').length).toBeGreaterThan(0);
    // Levels only: every dial stays, no box.
    await toggle.trigger('click');
    await flushPromises();
    expect(toggle.attributes('aria-label')).toBe('Building info: levels only (H)');
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
    expect(wrapper.findAll('.hud-marker__box')).toHaveLength(0);
    expect(localStorage.getItem('bjarnoy.hudBuildingInfo')).toBe('levels');
    // Off: no marker.
    await toggle.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
    expect(toggle.attributes('aria-pressed')).toBe('false');
    expect(useHudPrefsStore().buildingHudMode).toBe('off');
    expect(localStorage.getItem('bjarnoy.hudBuildingInfo')).toBe('off');
    // And full again.
    await toggle.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
    expect(useHudPrefsStore().buildingHudMode).toBe('full');
  });

  it('shows a box in levels-only mode only on the hovered marker', async () => {
    seedBuildings();
    useHudPrefsStore().setBuildingHudMode('levels');
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    await flushPromises();
    expect(wrapper.findAll('.hud-marker__box')).toHaveLength(0);
    renderer.mousePoint = { x: 180, y: 300 };
    runFrame();
    await flushPromises();
    expect(wrapper.findAll('.hud-marker__box')).toHaveLength(1);
    expect(wrapper.find('[data-coord="1,0"] .hud-marker__box').exists()).toBe(true);
    renderer.mousePoint = null;
    runFrame();
    await flushPromises();
    expect(wrapper.findAll('.hud-marker__box')).toHaveLength(0);
  });

  describe('the quick upgrade look', () => {
    function premium(on: boolean) {
      useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: on } as never;
    }
    const rich = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };

    it('makes room in the box for the level hex while the quick look shows: the content moves right, the box stays against the dial', async () => {
      premium(true);
      const world = seedBuildings();
      world.hud.available = { ...rich };
      world.hud.storageCap = { ...rich };
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      renderer.dialMapScale = 1;
      runFrame();
      await flushPromises();
      const box = () => wrapper!.get<HTMLElement>('[data-coord="3,0"] .hud-marker__box').element.style;
      const plain = { left: box().marginLeft, pad: parseFloat(box().paddingLeft) };

      useQuickUpgradeStore().setShift(true);
      await flushPromises();
      expect(box().marginLeft).toBe(plain.left);
      expect(parseFloat(box().paddingLeft)).toBeGreaterThan(plain.pad);

      useQuickUpgradeStore().setShift(false);
      await flushPromises();
      expect(parseFloat(box().paddingLeft)).toBe(plain.pad);
    });

    it('shows the markers with glyphs in place of levels while Shift is held, even with building info off', async () => {
      localStorage.setItem('bjarnoy.hudBuildingInfo', 'off');
      premium(true);
      const world = seedBuildings();
      world.hud.available = { ...rich };
      world.hud.storageCap = { ...rich };
      wrapper = mountLayer(fakeRenderer());
      expect(wrapper.findAll('.hud-marker')).toHaveLength(0);

      useQuickUpgradeStore().setShift(true);
      await flushPromises();
      expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
      // The barracks can be upgraded now: the double chevron, and no level number.
      const barracks = wrapper!.get('[data-coord="3,0"]');
      expect(barracks.find('.hud-dial__glyph--up').exists()).toBe(true);
      // The level moves into the small hex at the dial's corner: it is the only number the dial shows.
      expect(barracks.findAll('text')).toHaveLength(1);
      expect(barracks.get('.hud-dial__level text').text()).toBe('2');
      // The tower stands at its maximum: it keeps its level.
      expect(wrapper.get('[data-coord="2,0"] text').text()).toBe('25');
      expect(wrapper.find('[data-coord="2,0"] .hud-dial__glyph').exists()).toBe(false);

      useQuickUpgradeStore().setShift(false);
      await flushPromises();
      expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
    });

    it('draws a clock for an upgrade that cannot be ordered yet', async () => {
      premium(true);
      const world = seedBuildings();
      world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
      wrapper = mountLayer(fakeRenderer());
      useQuickUpgradeStore().start();
      await flushPromises();
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__glyph--wait').exists()).toBe(true);
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__glyph--up').exists()).toBe(false);
    });

    describe('the hovered marker\'s box', () => {
      async function hover(key: string) {
        const renderer = fakeRenderer({ dialMapScale: 1.4 });
        wrapper = mountLayer(renderer);
        renderer.hoveredHexKey = key;
        runFrame();
        await flushPromises();
        return renderer;
      }
      const line = (key: string) => wrapper!.get(`[data-coord="${key}"]`).find('[data-testid="hud-quick-upgrade"]');

      it('shows the next level\'s cost and the Shift hint while Shift is held and the upgrade is ready', async () => {
        premium(true);
        const world = seedBuildings();
        world.hud.available = { ...rich };
        world.hud.storageCap = { ...rich };
        useQuickUpgradeStore().setShift(true);
        await hover('3,0');
        expect(line('3,0').text()).toBe('Shift+click: upgrade to level 3');
        expect(wrapper!.get('[data-coord="3,0"]').find('[data-testid="hud-quick-upgrade-cost"] .resource-icon').exists()).toBe(true);
        // Only the hovered marker's box: the longhouse's stays as it was.
        expect(line('1,0').exists()).toBe(false);
      });

      it('says Upgrade in the mode', async () => {
        premium(true);
        const world = seedBuildings();
        world.hud.available = { ...rich };
        world.hud.storageCap = { ...rich };
        useQuickUpgradeStore().start();
        await hover('3,0');
        expect(line('3,0').text()).toBe('Upgrade');
        expect(wrapper!.get('[data-coord="3,0"]').find('[data-testid="hud-quick-upgrade-cost"]').exists()).toBe(true);
      });

      it('adds nothing to a blocked upgrade and nothing without hover', async () => {
        premium(true);
        const world = seedBuildings();
        world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
        useQuickUpgradeStore().setShift(true);
        await hover('3,0');
        expect(line('3,0').exists()).toBe(false);
        expect(wrapper!.get('[data-coord="3,0"]').find('.hud-marker__box .hud-chip--short, .hud-marker__box .hud-chip--blocked').exists()).toBe(true);
      });

      it('gives a free account holding Shift the locked premium line', async () => {
        premium(false);
        seedBuildings();
        useQuickUpgradeStore().setShift(true);
        await hover('3,0');
        expect(line('3,0').text()).toBe('Premium: Shift+click upgrades');
        expect(line('1,0').exists()).toBe(false);
      });

      it('shows nothing extra to a free account without Shift', async () => {
        premium(false);
        seedBuildings();
        await hover('3,0');
        expect(line('3,0').exists()).toBe(false);
      });
    });

    it('hands the time a quick upgrade hit a blocked building to that marker\'s dial, and to no other', async () => {
      premium(true);
      const world = seedBuildings();
      world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      useQuickUpgradeStore().start();
      await flushPromises();
      const dialOf = (key: string) => wrapper!.findAllComponents(BuildingHudDial).find((d) => d.element.closest(`[data-coord="${key}"]`));
      expect(dialOf('3,0')!.props('blockedAtMs')).toBeUndefined();

      const atMs = Date.now();
      renderer.blockedMarkerList = [{ key: '3,0', atMs }];
      runFrame();
      await flushPromises();
      expect(dialOf('3,0')!.props('blockedAtMs')).toBe(atMs);
      expect(dialOf('1,0')!.props('blockedAtMs')).toBeUndefined();
      // The dial plays it over the plain state: the clock stays, nothing is drawn as a refused order's dial.
      expect(wrapper.get('[data-coord="3,0"] .hud-dial').attributes('data-refused')).toBeDefined();
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__glyph--wait').exists()).toBe(true);
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__burst').exists()).toBe(false);
    });

    // Regression (quick-upgrade.spec.ts flake): the layer took the flash over only in the next map frame. With the loop paced
    // (framePacing.ts) that frame came about a second later, so the 1.5 s refusal, timed from the click, played cut short or not
    // at all. The renderer's list observer hands it over at once.
    it('starts the refusal as soon as the renderer reports the hit, without waiting for a map frame', async () => {
      premium(true);
      const world = seedBuildings();
      world.hud.available = { wood: 0, stone: 0, food: 0, iron: 0 };
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      useQuickUpgradeStore().start();
      runFrame();
      await flushPromises();
      const dial = () => wrapper!.get('[data-coord="3,0"] .hud-dial');
      expect(dial().attributes('data-refused')).toBeUndefined();

      // The renderer replaces the list and tells the layer; no map frame runs.
      renderer.blockedMarkerList = [{ key: '3,0', atMs: Date.now() }];
      await flushPromises();
      expect(dial().attributes('data-refused')).toBeDefined();
    });

    it('starts a refused order\'s animation as soon as the renderer reports it, without waiting for a map frame', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await flushPromises();
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__burst').exists()).toBe(false);

      renderer.constructionDialList = [{ coord: { q: 3, r: 0 }, startMs: null, endMs: null, state: 'pending', queuePosition: null, rejectedAtMs: Date.now() }];
      await flushPromises();
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__burst').exists()).toBe(true);
    });

    it('a free account keeps the levels: Shift and the mode change nothing', async () => {
      premium(false);
      seedBuildings();
      wrapper = mountLayer(fakeRenderer());
      const quick = useQuickUpgradeStore();
      quick.setShift(true);
      quick.start();
      await flushPromises();
      expect(wrapper.find('.hud-dial__glyph').exists()).toBe(false);
      expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('2');
    });
  });

  describe('armies', () => {
    const HOUR = 3_600_000;
    function army(id: string, q: number, overrides: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker {
      return {
        id,
        position: { q, r: 0 },
        selected: false,
        returning: false,
        isFleet: false,
        visionRadius: 0,
        stacks: [
          { unit: 'spearman', count: 14 },
          { unit: 'bowman', count: 6 },
        ],
        ...overrides,
      };
    }
    /** An own army half way along a two-hour leg from q to q + 1: it counts as standing on q + 1 from the half on. */
    function marching(id: string, q: number): ArmyOverlayMarker {
      const now = Date.now();
      return army(id, q, {
        movement: {
          path: [
            { q, r: 0 },
            { q: q + 1, r: 0 },
          ],
          cumulativeHours: [0, 2],
          edgeHours: [],
          departedAtMs: now - 1.5 * HOUR,
          arrivesAtMs: now + 0.5 * HOUR,
        },
      });
    }
    async function settle() {
      runFrame();
      await flushPromises();
      runFrame();
      await flushPromises();
    }

    it('puts an army on a building hex at the foot of its box, and gives one elsewhere a chips pill on its own hex', async () => {
      seedBuildings();
      wrapper = mountLayer(fakeRenderer(), [army('home', 3), army('rival', 7, { foreign: true, color: 0x9b5cf0 })]);
      await settle();
      // The barracks' box ends with the army's line: the owner dot and a chip per unit type.
      const line = wrapper.get('[data-coord="3,0"] .hud-marker__box [data-testid="hud-army-line"]');
      expect(line.get<HTMLElement>('.hud-dot').element.style.background).toBe('rgb(63, 127, 232)');
      expect(line.findAll('.hud-chip').map((c) => c.text())).toEqual(['14', '6']);
      expect(wrapper.find('.hud-marker--army[data-coord="3,0"]').exists()).toBe(false);
      // The rival army on open ground: a pill, placed where a dial on its hex would be.
      const pill = wrapper.get<HTMLElement>('.hud-marker--army[data-coord="7,0"]');
      expect(pill.element.style.transform).toBe('translate3d(660.0px, 300.0px, 0) scale(1.000)');
      expect(pill.get<HTMLElement>('.hud-pill .hud-dot').element.style.background).toBe('rgb(155, 92, 240)');
      // A foreign army shows no march time: its route is only the stretch we see.
      expect(pill.find('.hud-eta').exists()).toBe(false);
    });

    it('gives an own army on the march its time left in gold and the bar under its line, on the hex it has nearly reached', async () => {
      seedBuildings();
      wrapper = mountLayer(fakeRenderer(), [marching('out', 6)]);
      await settle();
      const pill = wrapper.get('.hud-marker--army[data-coord="7,0"] .hud-pill');
      expect(pill.get('.hud-eta').text()).toBe('30:00');
      expect(pill.get<HTMLElement>('.hud-bar > b').element.style.width).toBe('75%');
    });

    it('places a pill at the point its army is drawn at: an army on the march between hexes, a standing one at its hex', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      renderer.armyHudScreenPoint = (a) => (a.id === 'out' ? { x: 123.4, y: 234.5 } : renderer.dialScreenPoint(a.position));
      wrapper = mountLayer(renderer, [marching('out', 6), army('field', 9)]);
      await settle();
      expect(wrapper.get<HTMLElement>('[data-army="out"]').element.style.transform).toBe('translate3d(123.4px, 234.5px, 0) scale(1.000)');
      expect(wrapper.get<HTMLElement>('[data-army="field"]').element.style.transform).toBe('translate3d(820.0px, 300.0px, 0) scale(1.000)');
    });

    it('keeps the marching army\'s pill when its step passes the half and its hex changes', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      const now = Date.now();
      const leg = (doneHours: number) =>
        army('out', 6, {
          movement: {
            path: [
              { q: 6, r: 0 },
              { q: 7, r: 0 },
            ],
            cumulativeHours: [0, 2],
            edgeHours: [],
            departedAtMs: now - doneHours * HOUR,
            arrivesAtMs: now + (2 - doneHours) * HOUR,
          },
        });
      wrapper = mountLayer(renderer, [leg(0.5)]);
      await settle();
      const pill = wrapper.get('[data-army="out"]');
      expect(pill.attributes('data-coord')).toBe('6,0');
      await wrapper.setProps({ armies: [leg(1.5)] });
      await settle();
      const after = wrapper.get('[data-army="out"]');
      expect(after.attributes('data-coord')).toBe('7,0');
      expect(after.element).toBe(pill.element);
    });

    it('lets standing armies on a hex share one pill and gives a marching army on that hex its own', async () => {
      seedBuildings();
      wrapper = mountLayer(fakeRenderer(), [army('one', 7), army('two', 7), marching('out', 6)]);
      await settle();
      const shared = wrapper.get('[data-army="one"]');
      expect(shared.findAll('[data-testid="hud-army-line"]')).toHaveLength(2);
      expect(wrapper.find('[data-army="two"]').exists()).toBe(false);
      const own = wrapper.get('[data-army="out"]');
      expect(own.attributes('data-coord')).toBe('7,0');
      expect(own.findAll('[data-testid="hud-army-line"]')).toHaveLength(1);
      expect(wrapper.findAll('.hud-marker--army')).toHaveLength(2);
    });

    it('keeps the shared pill when another army on its hex is selected and its line moves to the top', async () => {
      seedBuildings();
      wrapper = mountLayer(fakeRenderer(), [army('one', 7), army('two', 7)]);
      await settle();
      const pill = wrapper.get('.hud-marker--army[data-coord="7,0"]');
      await wrapper.setProps({ armies: [army('one', 7), army('two', 7, { selected: true })] });
      await settle();
      const after = wrapper.get('.hud-marker--army[data-coord="7,0"]');
      expect(after.element).toBe(pill.element);
      expect(after.attributes('data-army')).toBe('one');
    });

    it('in levels only shows the pill as the owner dot and the total, and an army on a building only in its hovered box', async () => {
      seedBuildings();
      useHudPrefsStore().setBuildingHudMode('levels');
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer, [army('home', 3), army('field', 7)]);
      await settle();
      const pill = wrapper.get('.hud-marker--army[data-coord="7,0"] .hud-pill');
      expect(pill.findAll('.hud-chip')).toHaveLength(0);
      expect(pill.get('[data-testid="hud-army-line"]').text()).toBe('20');
      expect(wrapper.find('[data-coord="3,0"] .hud-marker__box').exists()).toBe(false);
      renderer.hoveredHexKey = '3,0';
      await settle();
      expect(wrapper.find('[data-coord="3,0"] [data-testid="hud-army-line"]').exists()).toBe(true);
    });

    it('hides the pills with building info off, also while the quick upgrade shows the building markers', async () => {
      seedBuildings();
      useHudPrefsStore().setBuildingHudMode('off');
      wrapper = mountLayer(fakeRenderer(), [army('field', 7)]);
      await settle();
      expect(wrapper.find('.hud-marker--army[data-coord="7,0"]').exists()).toBe(false);
      useQuickUpgradeStore().shiftHeld = true;
      await settle();
      expect(wrapper.find('.hud-marker--army[data-coord="7,0"]').exists()).toBe(false);
    });

    it('shows no pill below mid, where the box text would be too small', async () => {
      seedBuildings();
      const renderer = fakeRenderer({ dialMapScale: 0.8 });
      wrapper = mountLayer(renderer, [army('field', 7)]);
      await settle();
      expect(wrapper.get('.hud-marker--army[data-coord="7,0"]').attributes('data-tier')).toBe('dial');
      expect(wrapper.find('.hud-marker--army[data-coord="7,0"] .hud-pill').exists()).toBe(false);
    });

    it('takes no tap and no click on a pill: the hex under it keeps them', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer, [army('field', 7)]);
      await settle();
      expect(renderer.pointerTarget?.({ x: 660, y: 300 })).toBeNull();
    });
  });

  it('starts hidden when the player turned it off before', () => {
    localStorage.setItem('bjarnoy.hudBuildingInfo', 'off');
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
  });

  it('steps through the modes on the H key', async () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    keyDown('h');
    await flushPromises();
    expect(useHudPrefsStore().buildingHudMode).toBe('levels');
    expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
    keyDown('h');
    await flushPromises();
    expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
    keyDown('H');
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
  });

  it('leaves H alone where the renderer would ignore a key (locked, covered, typing, modifier)', async () => {
    seedBuildings();
    const renderer = fakeRenderer();
    renderer.keyDrivesMap.mockReturnValue(false);
    wrapper = mountLayer(renderer);
    keyDown('h');
    await wrapper.vm.$nextTick();
    expect(useHudPrefsStore().buildingInfo).toBe(true);
    expect(renderer.keyDrivesMap).toHaveBeenCalledTimes(1);
  });

  it('ignores Shift+H and key auto-repeat', async () => {
    seedBuildings();
    wrapper = mountLayer(fakeRenderer());
    keyDown('H', { shiftKey: true });
    keyDown('h', { repeat: true });
    await wrapper.vm.$nextTick();
    expect(useHudPrefsStore().buildingInfo).toBe(true);
  });

  it('counts a running upgrade down inside the dial on mid and shows the ring and arc only on far', async () => {
    const world = seedBuildings();
    world.hud.queueFetchedAt = Date.now();
    world.hud.queue = [
      {
        id: 'o1', q: 3, r: 0, building: 'barracks', kind: 'build', targetLevel: 3, state: 'building', slotCost: 1,
        completesAtGameTime: null, completesInSeconds: 125, totalSeconds: 250,
      },
    ];
    const renderer = fakeRenderer();
    wrapper = mountLayer(renderer);
    runFrame();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('2:05');
    // On far the dial is the ring and the yellow arc only.
    renderer.dialMapScale = 0.5;
    runFrame();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-coord="3,0"] text').exists()).toBe(false);
    expect(wrapper.find('[data-coord="3,0"] path.hud-dial__arc').exists()).toBe(true);
  });
  it('ages the countdown each tick without rebuilding the markers that do not tick', async () => {
    const world = seedBuildings();
    vi.useFakeTimers({ toFake: ['Date'] });
    world.hud.queueFetchedAt = Date.now();
    world.hud.queue = [
      {
        id: 'o1', q: 3, r: 0, building: 'barracks', kind: 'build', targetLevel: 3, state: 'building', slotCost: 1,
        completesAtGameTime: null, completesInSeconds: 125, totalSeconds: 250,
      },
    ];
    wrapper = mountLayer(fakeRenderer());
    runFrame();
    await wrapper.vm.$nextTick();
    const tower = wrapper.get('[data-coord="2,0"] .hud-marker__box').element;
    expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('2:05');
    vi.advanceTimersByTime(5000);
    world.hud.tick += 1;
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('2:00');
    // The tower's box is the same element: nothing on it changed.
    expect(wrapper.get('[data-coord="2,0"] .hud-marker__box').element).toBe(tower);
    vi.useRealTimers();
  });

  describe('the dial draws every order state of a standing building', () => {
    const waiting = (q: number, over: Record<string, unknown> = {}) => ({
      id: `w${q}`, q, r: 0, building: 'barracks', kind: 'build' as const, targetLevel: 3, state: 'waiting' as const, slotCost: 1,
      completesAtGameTime: null, completesInSeconds: null, totalSeconds: 0, ...over,
    });
    /** The renderer hands in a new dial list (the layer is told at once), and the next frame places the markers. */
    async function setDials(renderer: ReturnType<typeof fakeRenderer>, dials: ConstructionDial[]) {
      renderer.constructionDialList = dials;
      runFrame();
      await wrapper!.vm.$nextTick();
    }

    it('shows #place on the plain track for a queued order', async () => {
      const world = seedBuildings();
      world.hud.queue = [waiting(3)];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, Date.now()));
      expect(wrapper.get('[data-coord="3,0"] text').text()).toBe('#1');
      expect(wrapper.find('[data-coord="3,0"] .hud-dial__arc').exists()).toBe(false);
      // The track is the white, dimmed one of a running dial.
      expect(wrapper.get('[data-coord="3,0"] polygon:nth-of-type(2)').attributes('stroke-opacity')).toBe('0.3');
    });

    it('shows the orbiting sweep and the dots for a pending order, still segments with reduced motion', async () => {
      const world = seedBuildings();
      world.hud.queue = [makePendingOrder('barracks', { q: 3, r: 0 }, 'build', 3)];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, Date.now()));
      const dial = () => wrapper!.get('[data-coord="3,0"]');
      expect(dial().findAll('.hud-dial__sweep')).toHaveLength(1);
      expect(dial().findAll('.hud-dial__dot')).toHaveLength(3);
      expect(dial().find('text').exists()).toBe(false);
    });

    it('plays the refusal (red burst with a cross) and is the plain dial again once it is over', async () => {
      const world = seedBuildings();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      vi.useFakeTimers({ toFake: ['Date'] });
      await setDials(renderer, rejectDialAt([], { q: 3, r: 0 }, Date.now()));
      const dial = () => wrapper!.get('[data-coord="3,0"]');
      vi.advanceTimersByTime(500);
      runFrame();
      await wrapper.vm.$nextTick();
      expect(dial().find('.hud-dial__burst').exists()).toBe(true);
      expect(dial().find('.hud-dial__burst polygon[stroke="#ff4d3d"]').exists()).toBe(true);
      expect(dial().findAll('.hud-dial__burst polyline').length).toBeGreaterThan(0);
      expect(dial().find('text').exists()).toBe(false);
      // The renderer prunes the refused dial after DIAL_REJECT_MS; the next frame sees the list change.
      vi.advanceTimersByTime(DIAL_REJECT_MS);
      await setDials(renderer, []);
      expect(dial().find('.hud-dial__burst').exists()).toBe(false);
      expect(dial().get('text').text()).toBe('2');
      vi.useRealTimers();
      void world;
    });

    it('plays the finish (yellow flash, check mark) when a running order ends, then shows the new level', async () => {
      const world = seedBuildings();
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(3, { state: 'building', completesInSeconds: 0.5, totalSeconds: 10 })];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      const dial = () => wrapper!.get('[data-coord="3,0"]');
      expect(dial().find('.hud-dial__burst').exists()).toBe(false);
      vi.advanceTimersByTime(800);
      runFrame();
      await wrapper.vm.$nextTick();
      expect(dial().find('.hud-dial__burst').exists()).toBe(true);
      expect(dial().find('.hud-dial__burst polygon[stroke="#ffd23f"]').exists()).toBe(true);
      // The order is gone from the queue, the building is one level up and the finished dial has been pruned.
      world.hud.queue = [];
      world.hud.buildings = world.hud.buildings.map((b) => (b.q === 3 ? { ...b, level: 3 } : b));
      vi.advanceTimersByTime(3000);
      await setDials(renderer, []);
      expect(dial().find('.hud-dial__burst').exists()).toBe(false);
      expect(dial().get('text').text()).toBe('3');
      vi.useRealTimers();
    });

    it('shows no colour and no number once the time is up, until the next poll brings the new level', async () => {
      const world = seedBuildings();
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(3, { state: 'building', completesInSeconds: 0.5, totalSeconds: 10 })];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      const dial = () => wrapper!.get('[data-coord="3,0"]');
      expect(dial().get('text').text()).toBe('0:01');
      // The time is up: the finish animation plays, its frames carry no number.
      vi.advanceTimersByTime(800);
      world.hud.tick += 1;
      runFrame();
      await wrapper.vm.$nextTick();
      expect(dial().find('.hud-dial__burst').exists()).toBe(true);
      expect(dial().find('text').exists()).toBe(false);
      // The animation is over and the renderer pruned the dial, but no poll has come yet: the queue still holds the order.
      vi.advanceTimersByTime(3000);
      world.hud.tick += 1;
      await setDials(renderer, []);
      expect(dial().find('.hud-dial__burst').exists()).toBe(false);
      expect(dial().find('text').exists()).toBe(false);
      expect(dial().find('.hud-dial__arc').exists()).toBe(false);
      const track = dial().get('polygon:nth-of-type(2)');
      expect(track.attributes('stroke')).toBe('#fff');
      expect(Number(track.attributes('stroke-opacity'))).toBeLessThan(0.3);
      expect(dial().html()).not.toContain('#ffd23f');
      expect(dial().html()).not.toContain('#ffc55c');
      // The poll: the order is gone and the building is a level up.
      world.hud.queue = [];
      world.hud.buildings = world.hud.buildings.map((b) => (b.q === 3 ? { ...b, level: 3 } : b));
      world.hud.tick += 1;
      await wrapper.vm.$nextTick();
      expect(dial().get('text').text()).toBe('3');
      vi.useRealTimers();
    });

    it('draws a new build as a dial-only marker: no building marker, no box, just the dial with its countdown', async () => {
      const world = seedBuildings();
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(9, { state: 'building', completesInSeconds: 300, totalSeconds: 600 })];
      const renderer = fakeRenderer({ dialMapScale: 0.5 });
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      runFrame();
      await wrapper.vm.$nextTick();
      expect(wrapper.find('[data-coord="9,0"]').exists()).toBe(false);
      const marker = wrapper.get<HTMLElement>('[data-dial-only="9,0"]');
      expect(marker.find('.hud-marker__box').exists()).toBe(false);
      expect(marker.find('.hud-dial__arc').exists()).toBe(true);
      expect(marker.element.style.transform).toBe('translate3d(820.0px, 300.0px, 0) scale(0.500)');
      // Far tier is the ring only; hovering it grows it (markerScale) and shows the countdown.
      expect(marker.find('text').exists()).toBe(false);
      renderer.hoveredHexKey = '9,0';
      vi.useFakeTimers({ toFake: ['Date'] });
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(60);
        runFrame();
      }
      vi.useRealTimers();
      await wrapper.vm.$nextTick();
      expect(marker.element.style.transform).toContain(`scale(${markerScale(0.5, 1).toFixed(3)})`);
      expect(marker.get('text').text()).toBe('5:00');
    });

    it('runs the arc of a dial-only raze counter-clockwise, and of a dial-only build clockwise', async () => {
      const world = seedBuildings();
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [
        waiting(9, { state: 'building', kind: 'raze', completesInSeconds: 300, totalSeconds: 600 }),
        waiting(10, { state: 'building', completesInSeconds: 300, totalSeconds: 600 }),
      ];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      runFrame();
      await wrapper.vm.$nextTick();
      // Pointy-top hex from the top vertex: the second point lies left of it counter-clockwise, right of it clockwise.
      const firstTwoX = (hexKey: string) =>
        [...wrapper!.get(`[data-dial-only="${hexKey}"] .hud-dial__arc`).attributes('d')!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].slice(0, 2).map((m) => Number(m[1]));
      const [razeTop, razeNext] = firstTwoX('9,0');
      expect(razeNext!).toBeLessThan(razeTop!);
      const [buildTop, buildNext] = firstTwoX('10,0');
      expect(buildNext!).toBeGreaterThan(buildTop!);
    });

    it('turns the countdown of a dial-only marker yellow in its last minute and shows #place for a queued one', async () => {
      const world = seedBuildings();
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(9, { state: 'building', completesInSeconds: 45, totalSeconds: 600 }), waiting(10)];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      runFrame();
      await wrapper.vm.$nextTick();
      expect(wrapper.get('[data-dial-only="9,0"] text').attributes('fill')).toBe('#ffd23f');
      expect(wrapper.get('[data-dial-only="10,0"] text').text()).toBe('#1');
      expect(wrapper.get('[data-dial-only="10,0"] text').attributes('fill')).toBe('#fff');
    });

    it('is not tied to the building info switch: dial-only markers show with it off and in a layer without building markers', async () => {
      const world = seedBuildings();
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(9, { state: 'building', completesInSeconds: 300, totalSeconds: 600 })];
      useHudPrefsStore().setBuildingHudMode('off');
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      runFrame();
      await wrapper.vm.$nextTick();
      expect(wrapper.findAll('[data-coord]')).toHaveLength(0);
      expect(wrapper.find('[data-dial-only="9,0"]').exists()).toBe(true);
      wrapper.unmount();

      useHudPrefsStore().setBuildingHudMode('full');
      const landing = fakeRenderer();
      landing.constructionDialList = constructionDialsFromQueue(world.hud.queue, now);
      wrapper = mount(BuildingHudLayer, {
        props: { renderer: landing, buildingMarkers: false },
        attachTo: document.body,
        global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
      });
      mounted = landing;
      runFrame();
      await wrapper.vm.$nextTick();
      expect(wrapper.findAll('[data-coord]')).toHaveLength(0);
      expect(wrapper.find('[data-dial-only="9,0"]').exists()).toBe(true);
      expect(wrapper.find('.building-hud__toggle').exists()).toBe(false);
      keyDown('h');
      expect(landing.keyDrivesMap).not.toHaveBeenCalled();
      expect(useHudPrefsStore().buildingInfo).toBe(true);
    });

    it('lets a dial-only marker be revealed by a tap like any other marker', async () => {
      const world = seedBuildings();
      const now = Date.now();
      world.hud.queueFetchedAt = now;
      world.hud.queue = [waiting(9, { state: 'building', completesInSeconds: 300, totalSeconds: 600 })];
      const renderer = fakeRenderer({ dialMapScale: 0.5 });
      wrapper = mountLayer(renderer);
      runFrame();
      await setDials(renderer, constructionDialsFromQueue(world.hud.queue, now));
      runFrame();
      await wrapper.vm.$nextTick();
      vi.useFakeTimers({ toFake: ['Date'] });
      renderer.tapObserver!({ x: 821, y: 301 });
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(60);
        runFrame();
      }
      vi.useRealTimers();
      expect(wrapper.get<HTMLElement>('[data-dial-only="9,0"]').element.style.transform).toContain(`scale(${markerScale(0.5, 1).toFixed(3)})`);
    });
  });

  describe('motion and the hand-over of the upgrade dial', () => {
    let fake: FakeAnimate | undefined;
    afterEach(() => {
      fake?.restore();
      fake = undefined;
    });

    const upgradeOrder = (q: number, over: Record<string, unknown> = {}) => ({
      id: `o${q}`,
      q,
      r: 0,
      building: 'barracks',
      kind: 'build' as const,
      targetLevel: 3,
      state: 'building' as const,
      slotCost: 1,
      completesAtGameTime: null,
      completesInSeconds: 600,
      totalSeconds: 1200,
      ...over,
    });

    it('shows a dial on a hex with a marker on that marker, and on a hex without one as a dial-only marker', async () => {
      const world = seedBuildings();
      world.hud.queue = [upgradeOrder(3), upgradeOrder(2, { state: 'waiting' })];
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      const now = Date.now();
      renderer.constructionDialList = constructionDialsFromQueue([...world.hud.queue, upgradeOrder(9)], now);
      runFrame();
      await wrapper.vm.$nextTick();
      // Every marker's hex (walls have none): its own marker draws the dial; the new build on 9,0 is dial-only.
      expect(wrapper.findAll('[data-dial-only]').map((m) => m.attributes('data-dial-only'))).toEqual(['9,0']);
      // Switched off: every dial is a dial-only marker.
      useHudPrefsStore().setBuildingHudMode('off');
      await flushPromises();
      expect(wrapper.findAll('[data-dial-only]').map((m) => m.attributes('data-dial-only')).sort()).toEqual(['2,0', '3,0', '9,0']);
    });

    it('keeps each dial-only marker until its building marker has drawn its own, and brings it back marker by marker on a hide', async () => {
      seedBuildings();
      fake = installFakeAnimate();
      vi.useFakeTimers();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      const prefs = useHudPrefsStore();
      const now = Date.now();
      const dial = (q: number): ConstructionDial => ({ coord: { q, r: 0 }, startMs: now - 1000, endMs: now + 600_000, state: 'building', queuePosition: null });
      renderer.constructionDialList = [dial(1), dial(3)];
      runFrame();
      await vi.advanceTimersByTimeAsync(0);
      const dialOnlyAt = (key: string) => wrapper!.find(`[data-dial-only="${key}"]`).exists();
      expect(dialOnlyAt('1,0') || dialOnlyAt('3,0')).toBe(false);
      // Hide: the longhouse marker (q 1, the wave's origin) is gone first, the barracks (q 3, 160 px away) later.
      prefs.setBuildingHudMode('off');
      await vi.advanceTimersByTimeAsync(0);
      expect(dialOnlyAt('1,0') || dialOnlyAt('3,0')).toBe(false);
      await vi.advanceTimersByTimeAsync(100 + 300);
      expect(dialOnlyAt('1,0')).toBe(true);
      expect(dialOnlyAt('3,0')).toBe(false);
      await vi.advanceTimersByTimeAsync(400);
      expect(dialOnlyAt('3,0')).toBe(true);
      fake.finishAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(wrapper.findAll('[data-coord]')).toHaveLength(0);
      // Show: every dial-only marker stays until its marker's dial starts to spin in (the wave delay).
      prefs.setBuildingHudMode('full');
      await vi.advanceTimersByTimeAsync(0);
      // The longhouse marker (the wave's origin) starts at once; the barracks' dial 192 ms later.
      expect(dialOnlyAt('1,0')).toBe(false);
      expect(dialOnlyAt('3,0')).toBe(true);
      await vi.advanceTimersByTimeAsync(150);
      expect(dialOnlyAt('3,0')).toBe(true);
      await vi.advanceTimersByTimeAsync(50);
      expect(dialOnlyAt('3,0')).toBe(false);
      vi.useRealTimers();
    });

    it('swaps the dial of a marker on an order dial at once on a hide and a show: only its box folds, the dial never spins', async () => {
      // Shift released with building info off: a queued building's marker must not spin its dial away and pop back as the
      // dial-only marker; the dial stays put and only the box folds.
      useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: true } as never;
      seedBuildings();
      const prefs = useHudPrefsStore();
      prefs.setBuildingHudMode('off');
      fake = installFakeAnimate();
      vi.useFakeTimers();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      // The barracks (q 3) is queued; the longhouse (q 1) has no order.
      renderer.constructionDialList = [{ coord: { q: 3, r: 0 }, startMs: null, endMs: null, state: 'queued', queuePosition: 2 }];
      runFrame();
      await vi.advanceTimersByTimeAsync(0);
      const dialOnlyAt = (key: string) => wrapper!.find(`[data-dial-only="${key}"]`).exists();
      const dialOf = (key: string) => wrapper!.get(`[data-coord="${key}"] .hud-marker__dial`);
      const animated = (el: Element) => fake!.animations.some((a) => a.target === el);
      expect(dialOnlyAt('3,0')).toBe(true);

      const quick = useQuickUpgradeStore();
      quick.setShift(true);
      await vi.advanceTimersByTimeAsync(0);
      runFrame();
      await vi.advanceTimersByTimeAsync(0);
      // Show: the barracks' marker takes its dial over at once, without a spin; the longhouse's dial spins in.
      expect(dialOnlyAt('3,0')).toBe(false);
      expect(dialOf('3,0').classes()).not.toContain('hud-marker__dial--handed-over');
      expect(animated(dialOf('3,0').element)).toBe(false);
      expect(animated(dialOf('1,0').element)).toBe(true);
      fake.finishAll();
      await vi.advanceTimersByTimeAsync(0);

      quick.setShift(false);
      await vi.advanceTimersByTimeAsync(0);
      // Hide: the dial-only marker is back at once and the marker's own dial is hidden under it; the box still folds.
      expect(dialOnlyAt('3,0')).toBe(true);
      expect(dialOf('3,0').classes()).toContain('hud-marker__dial--handed-over');
      const spun = fake.animations.filter((a) => a.target === dialOf('3,0').element);
      expect(spun).toHaveLength(0);
      expect(animated(wrapper.get('[data-coord="3,0"] .hud-marker__box').element)).toBe(true);
      fake.finishAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(wrapper.findAll('[data-coord]')).toHaveLength(0);
      expect(dialOnlyAt('3,0')).toBe(true);
      vi.useRealTimers();
    });

    it('keeps the same dial-only element on screen while building info is switched on, until its marker takes the dial over', async () => {
      seedBuildings();
      fake = installFakeAnimate();
      vi.useFakeTimers();
      const prefs = useHudPrefsStore();
      prefs.setBuildingHudMode('off');
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      const now = Date.now();
      renderer.constructionDialList = [{ coord: { q: 3, r: 0 }, startMs: now - 1000, endMs: now + 600_000, state: 'building', queuePosition: null }];
      runFrame();
      await vi.advanceTimersByTimeAsync(0);
      const before = wrapper.get('[data-dial-only="3,0"]').element;
      // Watch every change while the switch flips: the hex must never be without its dial-only element in between.
      const removed: Node[] = [];
      const observer = new MutationObserver((records) => records.forEach((r) => removed.push(...r.removedNodes)));
      observer.observe(wrapper.element, { childList: true, subtree: true });
      prefs.setBuildingHudMode('full');
      await vi.advanceTimersByTimeAsync(0);
      observer.takeRecords().forEach((r) => removed.push(...r.removedNodes));
      observer.disconnect();
      expect(removed).not.toContain(before);
      expect(wrapper.get('[data-dial-only="3,0"]').element).toBe(before);
      fake.finishAll();
      vi.useRealTimers();
    });

    it('keeps the markers until the hide animation has ended', async () => {
      const world = seedBuildings();
      world.hud.queue = [upgradeOrder(3)];
      fake = installFakeAnimate();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      useHudPrefsStore().setBuildingHudMode('off');
      await flushPromises();
      expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
      expect(fake.running().length).toBeGreaterThan(0);
      fake.finishAll();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
    });

    it('hides from levels only without growing boxes: the markers leave as they were shown', async () => {
      seedBuildings();
      const prefs = useHudPrefsStore();
      prefs.setBuildingHudMode('levels');
      fake = installFakeAnimate();
      wrapper = mountLayer(fakeRenderer());
      runFrame();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker__box')).toHaveLength(0);
      prefs.setBuildingHudMode('off');
      await flushPromises();
      runFrame();
      await flushPromises();
      // Still on screen for the hide animation, still without boxes.
      expect(wrapper.findAll('.hud-marker')).toHaveLength(4);
      expect(wrapper.findAll('.hud-marker__box')).toHaveLength(0);
      fake.finishAll();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker')).toHaveLength(0);
      // Shown again in full: the boxes are back.
      prefs.setBuildingHudMode('full');
      await flushPromises();
      runFrame();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker__box').length).toBeGreaterThan(0);
    });

    it('keeps the boxes of the quick upgrade look through its hide, even after levels only was switched off', async () => {
      useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: true } as never;
      const world = seedBuildings();
      world.hud.available = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
      world.hud.storageCap = { wood: 1e6, stone: 1e6, food: 1e6, iron: 1e6 };
      const prefs = useHudPrefsStore();
      prefs.setBuildingHudMode('levels');
      fake = installFakeAnimate();
      wrapper = mountLayer(fakeRenderer());
      runFrame();
      prefs.setBuildingHudMode('off');
      await flushPromises();
      fake.finishAll();
      await flushPromises();
      // Off, then Shift held: the quick upgrade shows the markers in full, boxes included.
      useQuickUpgradeStore().setShift(true);
      await flushPromises();
      runFrame();
      await flushPromises();
      const boxes = wrapper.findAll('.hud-marker__box').length;
      expect(boxes).toBeGreaterThan(0);
      // Shift released: the markers hide with their boxes still on.
      useQuickUpgradeStore().setShift(false);
      await flushPromises();
      runFrame();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker').length).toBeGreaterThan(0);
      expect(wrapper.findAll('.hud-marker__box')).toHaveLength(boxes);
    });

    it('turns around when switched back on mid-animation: the same markers, the running animations reversed', async () => {
      seedBuildings();
      fake = installFakeAnimate();
      wrapper = mountLayer(fakeRenderer());
      runFrame();
      const prefs = useHudPrefsStore();
      prefs.setBuildingHudMode('off');
      await flushPromises();
      const dials = wrapper.findAll('.hud-marker__dial').map((d) => d.element);
      const started = fake.animations.length;
      prefs.setBuildingHudMode('full');
      await flushPromises();
      expect(fake.animations).toHaveLength(started);
      expect(fake.animations.every((a) => a.reversed)).toBe(true);
      fake.finishAll();
      await flushPromises();
      expect(wrapper.findAll('.hud-marker__dial').map((d) => d.element)).toEqual(dials);
      expect(fake.animations.every((a) => a.playState === 'idle')).toBe(true);
    });

    it('delays each marker by its distance to the Longhouse marker', async () => {
      seedBuildings();
      fake = installFakeAnimate();
      wrapper = mountLayer(fakeRenderer());
      runFrame();
      useHudPrefsStore().setBuildingHudMode('off');
      await flushPromises();
      // The Longhouse is at q 1 (x 180); the tower at q 2 is 80 px away, the barracks at q 3 is 160 px away.
      const spinDelay = (key: string) =>
        fake!.animations.find((a) => a.target === wrapper!.get(`[data-coord="${key}"] .hud-marker__dial`).element)!.timing.delay;
      expect(spinDelay('1,0')).toBe(100);
      expect(spinDelay('2,0')).toBe(100 + 96);
      expect(spinDelay('3,0')).toBe(100 + 192);
    });

    // Regression: the level badges stood on the bare white fog while the map loaded.
    it('shows no marker, and lets none react, while the fog hides the whole map', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      renderer.fogCoversMap = true;
      wrapper = mountLayer(renderer);
      runFrame();
      await wrapper.vm.$nextTick();
      const markers = () => wrapper!.get('.building-hud__markers');
      const dial = renderer.dialScreenPoint({ q: 3, r: 0 });
      expect(markers().classes()).toContain('building-hud__markers--fogged');
      expect(renderer.pointerTarget!(dial)).toBeNull();

      renderer.fogCoversMap = false;
      runFrame();
      await wrapper.vm.$nextTick();
      expect(markers().classes()).not.toContain('building-hud__markers--fogged');
      expect(renderer.pointerTarget!(dial)).toEqual({ q: 3, r: 0 });

      // Covered again (founding turns the fog on over a visible map): the markers placed before stop reacting too.
      renderer.fogCoversMap = true;
      runFrame();
      await wrapper.vm.$nextTick();
      expect(markers().classes()).toContain('building-hud__markers--fogged');
      expect(renderer.pointerTarget!(dial)).toBeNull();
    });

    it('fades a marker out beneath an open ring menu and back when it closes', async () => {
      seedBuildings();
      const renderer = fakeRenderer();
      wrapper = mountLayer(renderer);
      runFrame();
      const el = () => wrapper!.get<HTMLElement>('[data-coord="3,0"]').element;
      // Reduced motion is off, the fade takes real frame time: the footprint covers the barracks' dial at x 340.
      renderer.markerOcclusionCircle = { x: 340, y: 300, r: 30 };
      vi.useFakeTimers({ toFake: ['Date'] });
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(60);
        runFrame();
      }
      expect(Number(el().style.opacity)).toBe(0);
      expect(el().classList.contains('hud-marker--occluded')).toBe(true);
      // Another marker outside the footprint is untouched.
      expect(wrapper.get<HTMLElement>('[data-coord="1,0"]').element.style.opacity).toBe('');
      renderer.markerOcclusionCircle = null;
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(60);
        runFrame();
      }
      vi.useRealTimers();
      expect(el().style.opacity).toBe('');
    });
  });
});
