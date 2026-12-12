// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import ArmyPanel from './ArmyPanel.vue';
import { useWorldStore } from '../../stores/world';
import type { ArmyResponse, UnitDefinitionResponse } from '../../api/types';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import unitSnapshot from '../../data/unit-catalogue.json';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import { ApiError } from '../../api/client';

const { recallArmy, haltArmy } = vi.hoisted(() => ({ recallArmy: vi.fn(), haltArmy: vi.fn() }));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { ...actual.api, recallArmy, haltArmy } };
});

function army(overrides: Partial<ArmyResponse> = {}): ArmyResponse {
  return {
    id: 'army-1',
    settlementId: 'settlement-1',
    mission: 'move',
    targetSettlementId: null,
    atHome: false,
    supporting: false,
    position: { q: 1, r: 1 },
    provisions: 10,
    totalSpeed: 4,
    visionRadius: 2,
    totalUpkeepPerHour: 2,
    stacks: [{ unit: 'spearman', count: 10 }],
    movement: {
      departedAt: '2026-01-01T00:00:00Z',
      path: [{ q: 0, r: 0 }, { q: 1, r: 1 }, { q: 2, r: 2 }],
      cumulativeHours: [0, 1, 2],
      edgeHours: [0, 0.5, 1.5],
      arrivesAt: '2026-01-01T02:00:00Z',
      returnPath: [],
      returnCumulativeHours: [],
      returnEdgeHours: [],
      // Standing on its destination and not yet turned home (relative to the real clock), so it can still be recalled.
      turnAroundAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
      returnArrivesAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
      isReturning: false,
      isStranded: false,
      isFleeing: false,
    },
    starvesAt: null,
    ...overrides,
  };
}

describe('ArmyPanel row double tap', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('emits focus-army with the row\'s army id', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' }), army({ id: 'army-2' })];
    const wrapper = mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
    const rows = wrapper.findAll('[data-testid="army-row-head"]');
    expect(rows).toHaveLength(2);
    await rows[1].trigger('click');
    await rows[1].trigger('click');
    expect(wrapper.emitted('focus-army')).toEqual([['army-2']]);
    expect(world.selectedArmyId).toBe('army-2');
  });
});

describe('ArmyPanel recall refusal', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    recallArmy.mockReset();
  });

  /** The detail with Recall opens under the selected row only. */
  const item = (wrapper: ReturnType<typeof mountPanel>, index: number) => wrapper.findAll('[data-testid="army-row"]')[index];

  function mountPanel() {
    return mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
  }

  it('a refused recall (409) shows the translated rejection on the clicked row', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' }), army({ id: 'army-2' })];
    recallArmy.mockRejectedValue(
      new ApiError(409, { title: 'No route home.', detail: 'No route home exists.', status: 409, rejection: 'NoRouteHome' }),
    );

    world.selectArmy('army-1');
    const wrapper = mountPanel();
    await item(wrapper, 0).get('[data-testid="army-recall"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall-refusal"]').exists()).toBe(true));

    expect(wrapper.findAll('[data-testid="army-recall-refusal"]')).toHaveLength(1);
    expect(item(wrapper, 0).get('[data-testid="army-recall-refusal"]').text()).toBe('No route home from where the army is now.');
  });

  it('drops the refusal once the army has moved on (e.g. the next poll shows it already returning)', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' })];
    recallArmy.mockRejectedValue(
      new ApiError(409, { title: 'Nothing to recall.', status: 409, rejection: 'NothingToRecall' }),
    );

    world.selectArmy('army-1');
    const wrapper = mountPanel();
    await wrapper.get('[data-testid="army-recall"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall-refusal"]').exists()).toBe(true));

    world.armies = [army({ id: 'army-1', movement: { ...army().movement!, isReturning: true } })];
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall-refusal"]').exists()).toBe(false));
  });

  it('keeps a second row pending while the first row\'s recall finishes', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' }), army({ id: 'army-2' })];
    let finishFirst!: () => void;
    recallArmy
      .mockReturnValueOnce(new Promise<void>((resolve) => { finishFirst = resolve; }))
      .mockReturnValueOnce(new Promise<void>(() => {}));
    vi.spyOn(world, 'refreshArmies').mockResolvedValue(undefined);

    const wrapper = mountPanel();
    const recallOf = () => wrapper.get('[data-testid="army-recall"]');
    world.selectArmy('army-1');
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall"]').exists()).toBe(true));
    await recallOf().trigger('click');
    world.selectArmy('army-2');
    await vi.waitFor(() => expect(item(wrapper, 1).find('[data-testid="army-recall"]').exists()).toBe(true));
    await recallOf().trigger('click');
    finishFirst();

    world.selectArmy('army-1');
    await vi.waitFor(() => expect(item(wrapper, 0).find('[data-testid="army-recall"]').exists()).toBe(true));
    await vi.waitFor(() => expect(recallOf().attributes('disabled')).toBeUndefined());
    world.selectArmy('army-2');
    await vi.waitFor(() => expect(item(wrapper, 1).find('[data-testid="army-recall"]').exists()).toBe(true));
    expect(recallOf().attributes('disabled')).toBeDefined();
  });

  it('a recall refused without a rejection code (429) shows the generic recall error', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' })];
    recallArmy.mockRejectedValue(new ApiError(429, undefined));

    world.selectArmy('army-1');
    const wrapper = mountPanel();
    await wrapper.get('[data-testid="army-recall"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall-refusal"]').exists()).toBe(true));

    expect(wrapper.get('[data-testid="army-recall-refusal"]').text()).toBe('Recall failed.');
  });
});

describe('ArmyPanel armies without a home', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('lists them under a "Without home" heading after the realm\'s own armies, with no Recall but a field order', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'lost', settlementId: null }), army({ id: 'own' })];
    const wrapper = mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });

    // Both detail views are needed to see the buttons: open each army in turn.
    const list = wrapper.find('.army-list');
    const heading = list.find('[data-testid="army-group-without-home"]');
    expect(heading.text()).toBe('Without home');
    const children = list.element.children;
    const rows = wrapper.findAll('[data-testid="army-row"]');
    expect(rows).toHaveLength(2);
    // The own army first, then the heading, then the army without a home.
    expect(Array.from(children).indexOf(rows[0].element)).toBeLessThan(Array.from(children).indexOf(heading.element));
    expect(Array.from(children).indexOf(heading.element)).toBeLessThan(Array.from(children).indexOf(rows[1].element));

    world.selectArmy('lost');
    await nextTick();
    expect(rows[1].find('[data-testid="army-recall"]').exists()).toBe(false);
    expect(rows[1].find('[data-testid="army-field-order"]').exists()).toBe(true);
    world.selectArmy('own');
    await nextTick();
    expect(rows[0].find('[data-testid="army-recall"]').exists()).toBe(true);
  });

  it('shows no heading while every army has a home', () => {
    const world = useWorldStore();
    world.armies = [army()];
    const wrapper = mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });

    expect(wrapper.find('[data-testid="army-group-without-home"]').exists()).toBe(false);
  });
});

describe('ArmyPanel rows', () => {
  beforeEach(() => setActivePinia(createPinia()));

  function mountPanel() {
    return mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
  }

  it('shows every army as a compact row with a time line, and opens only the selected one into its detail', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' }), army({ id: 'army-2' })];
    const wrapper = mountPanel();

    expect(wrapper.findAll('[data-testid="army-row-head"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-testid="army-timeline-bar"]')).toHaveLength(2);
    expect(wrapper.find('[data-testid="army-detail"]').exists()).toBe(false);

    await wrapper.findAll('[data-testid="army-row-head"]')[1].trigger('click');

    expect(world.selectedArmyId).toBe('army-2');
    const details = wrapper.findAll('[data-testid="army-detail"]');
    expect(details).toHaveLength(1);
    expect(wrapper.findAll('[data-testid="army-row"]')[1].find('[data-testid="army-detail"]').exists()).toBe(true);
    // The opened army has its full bar with clock times and the food numbers next to the thin one of its row.
    expect(wrapper.findAll('[data-testid="army-timeline-bar"]')).toHaveLength(3);
    // Only what is still ahead sits under the bar (no clock labels, nothing past), and the names have their own line.
    const upcoming = details[0].get('[data-testid="army-upcoming"]').text();
    expect(upcoming).toMatch(/^Turns home \d{2}:\d{2} (AM|PM) · Home \d{2}:\d{2} (AM|PM)$/);
    expect(details[0].get('[data-testid="army-names"]').text()).toBe('10 Spearman');
    expect(details[0].text()).toContain('Spare');
    expect(details[0].text()).toContain('per hour');
  });

  it('"Show on map" focuses the army', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' })];
    world.selectArmy('army-1');
    const wrapper = mountPanel();

    await wrapper.get('[data-testid="army-show-on-map"]').trigger('click');

    expect(wrapper.emitted('focus-army')).toEqual([['army-1']]);
  });

  it('starts the field order from the detail', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' })];
    world.selectArmy('army-1');
    const start = vi.spyOn(world, 'startFieldOrder').mockImplementation(() => {});
    const wrapper = mountPanel();

    await wrapper.get('[data-testid="army-field-order"]').trigger('click');

    expect(start).toHaveBeenCalledWith('army-1');
  });

  it('a Move on draft of an army with five settlers offers a Settle tab that keeps the route', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1', stacks: [{ unit: 'settler', count: 5 }] })];
    world.ownArmies = world.armies;
    world.startFieldOrder('army-1');
    world.addFieldOrderWaypoint({ q: 3, r: 3 });
    const wrapper = mountPanel();

    await wrapper.get('[data-testid="field-order-mission-found"]').trigger('click');

    expect(world.fieldOrderDraft).toMatchObject({ mission: 'found', route: [{ q: 3, r: 3 }] });
    expect(wrapper.get('[data-testid="field-order-mission-found"]').classes()).toContain('active');
    expect(wrapper.find('[data-testid="field-order-mission-setupcamp"]').exists()).toBe(false);
  });

  it('shows no mission tabs on an attack order, even for an army that could found', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1', stacks: [{ unit: 'settler', count: 5 }] })];
    world.ownArmies = world.armies;
    world.startFieldOrder('army-1');
    world.fieldOrderDraft!.mission = 'attack';
    world.fieldOrderDraft!.targetSettlementId = 'rival';
    const wrapper = mountPanel();

    expect(wrapper.find('[data-testid="field-order-mission-tabs"]').exists()).toBe(false);
  });

  it('shows no mission tabs for an army that can only move', async () => {
    const world = useWorldStore();
    world.armies = [army({ id: 'army-1' })];
    world.startFieldOrder('army-1');
    const wrapper = mountPanel();

    expect(wrapper.find('[data-testid="field-order-mission-tabs"]').exists()).toBe(false);
  });
});

describe('ArmyPanel dispatch unit rows', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('the All button sends every unit of that kind and proposes the food they can take', async () => {
    const world = useWorldStore();
    useUnitCatalogueStore().definitions = unitSnapshot.data as UnitDefinitionResponse[];
    world.selectedSettlementId = 'home-1';
    world.hud.garrison = [{ unit: 'spearman', count: 7 }];
    world.hud.available.food = 100_000;
    world.startDispatch();
    const wrapper = mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
    await nextTick();

    const all = wrapper.get('.unit-picker-row .unit-picker-all');
    await all.trigger('click');

    expect(world.dispatchDraft!.unitCounts.spearman).toBe(7);
    const spearman = (unitSnapshot.data as UnitDefinitionResponse[]).find((u) => u.type === 'spearman')!;
    expect(world.dispatchDraft!.provisions).toBe(spearman.foodCarryCapacity * 7);
    expect((all.element as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ArmyPanel dispatch camp materials', () => {
  beforeEach(() => setActivePinia(createPinia()));

  function openDraft(garrison: Array<{ unit: string; count: number }>, wood = 1000) {
    const world = useWorldStore();
    useUnitCatalogueStore().definitions = unitSnapshot.data as UnitDefinitionResponse[];
    world.selectedSettlementId = 'home-1';
    world.hud.garrison = garrison;
    world.hud.available.food = 100_000;
    world.hud.available.wood = wood;
    world.hud.available.stone = 1000;
    world.startDispatch();
    world.addWaypoint({ q: 2, r: 2 });
    for (const g of garrison) world.setDispatchUnitCount(g.unit, g.count);
    const wrapper = mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
    return wrapper;
  }
  const sendDisabled = (wrapper: ReturnType<typeof openDraft>) => (wrapper.get('.dispatch-actions .primary').element as HTMLButtonElement).disabled;

  it('shows what the builders take along and sends when the realm can pay and the builders carry it', async () => {
    const wrapper = openDraft([{ unit: 'campbuilder', count: 2 }]);
    await nextTick();

    expect(wrapper.get('[data-testid="camp-materials"]').text()).toContain('200 Wood · 100 Brick');
    expect(wrapper.find('.materials-over').exists()).toBe(false);
    expect(sendDisabled(wrapper)).toBe(false);
  });

  it('blocks Send with a reason when the realm cannot pay the materials', async () => {
    const wrapper = openDraft([{ unit: 'campbuilder', count: 2 }], 199);
    await nextTick();

    expect(wrapper.get('.materials-over').text()).toContain('does not have these materials free');
    expect(sendDisabled(wrapper)).toBe(true);
  });

  it('blocks Send on a fleet whose ships cannot carry a camp cost: one Karve is not enough, two are', async () => {
    const one = openDraft([{ unit: 'campbuilder', count: 2 }, { unit: 'karve', count: 1 }]);
    await nextTick();
    expect(one.get('.materials-over').text()).toContain('only the ships');
    expect(sendDisabled(one)).toBe(true);

    setActivePinia(createPinia());
    const two = openDraft([{ unit: 'campbuilder', count: 2 }, { unit: 'karve', count: 2 }]);
    await nextTick();
    expect(two.find('.materials-over').exists()).toBe(false);
    expect(sendDisabled(two)).toBe(false);
  });

  it('shows nothing without a full pair of camp builders', async () => {
    const wrapper = openDraft([{ unit: 'spearman', count: 3 }]);
    await nextTick();

    expect(wrapper.find('[data-testid="camp-materials"]').exists()).toBe(false);
  });
});

describe('ArmyPanel halt', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    haltArmy.mockReset();
  });

  function mountPanel() {
    return mount(ArmyPanel, {
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
  }

  /** Still on its way out: arrives in an hour. */
  const marching = (id: string) =>
    army({ id, movement: { ...army().movement!, arrivesAt: new Date(Date.now() + 3600_000).toISOString() } });

  it('shows Halt for an army on the move, not for one standing on its destination', async () => {
    const world = useWorldStore();
    world.armies = [marching('army-1')];
    world.selectArmy('army-1');
    const wrapper = mountPanel();
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-halt"]').exists()).toBe(true));
    expect(wrapper.find('[data-testid="army-recall"]').exists()).toBe(true);

    world.armies = [army({ id: 'army-1' })];
    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-halt"]').exists()).toBe(false));
    expect(wrapper.find('[data-testid="army-recall"]').exists()).toBe(true);
  });

  it('calls the halt endpoint and refreshes the armies', async () => {
    const world = useWorldStore();
    world.armies = [marching('army-1')];
    world.selectArmy('army-1');
    haltArmy.mockResolvedValue(army({ id: 'army-1' }));
    const refresh = vi.spyOn(world, 'refreshArmies').mockResolvedValue(undefined);

    const wrapper = mountPanel();
    await wrapper.get('[data-testid="army-halt"]').trigger('click');

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(haltArmy).toHaveBeenCalledWith('army-1', undefined);
  });

  it('a refused halt (409) shows the translated rejection on the row', async () => {
    const world = useWorldStore();
    world.armies = [marching('army-1')];
    world.selectArmy('army-1');
    haltArmy.mockRejectedValue(new ApiError(409, { title: 'Nothing to halt.', status: 409, rejection: 'NothingToHalt' }));

    const wrapper = mountPanel();
    await wrapper.get('[data-testid="army-halt"]').trigger('click');

    await vi.waitFor(() => expect(wrapper.find('[data-testid="army-recall-refusal"]').exists()).toBe(true));
    expect(wrapper.get('[data-testid="army-recall-refusal"]').text()).toBe('The army is not on the move.');
  });
});
