// @vitest-environment jsdom
//
// The opened army's founding buttons (the phone drawer's detail and the desktop panel's inline one): Settle / Land here for an own army
// standing on free land with its settlers, hidden otherwise; pressing it starts the founding at the army's hex through the store.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ArmyDetail from './ArmyDetail.vue';
import { useWorldStore } from '../../stores/world';
import { createTestI18n } from '../../test/i18n';
import { ARMY_FIXTURE_NOW, ownArmy } from '../../test/armyFixtures';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import type { ArmyRow } from '../../composables/useArmyRows';

const HERE = { q: 4, r: 0 };
const standing = (stacks = [{ unit: 'settler', count: 5 }]) =>
  ownArmy({
    position: HERE,
    stacks,
    movement: { ...ownArmy().movement!, path: [{ q: 0, r: 0 }, HERE], arrivesAt: '2025-12-31T00:00:00Z', turnAroundAt: '2026-06-01T00:00:00Z', returnArrivesAt: '2026-06-02T00:00:00Z' },
  });
const row = { id: 'own-1', stacks: [{ unit: 'settler', count: 5 }], status: 'Standing', tone: 'default', timeline: null, eta: null, canRecall: false, canHalt: false, canFieldOrder: true, fieldOrderLocked: false, fieldOrderLabel: 'Move on', mission: null } as unknown as ArmyRow;

describe('ArmyDetail founding button', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.setSystemTime(ARMY_FIXTURE_NOW);
    const w = useWorldStore();
    w.selectedSettlementId = 'home-1';
    w.model = { getTile: (q: number, r: number) => ({ q, r, terrain: 'grass' }), terrainOf: () => 'grass', giantAnchorAt: () => null, allClaimDiscs: () => [], getRiverTile: () => undefined, getSettlement: () => undefined } as never;
    w.hud.renown = { total: 99, requiredForNextSettlement: 10, canFoundAnother: true } as never;
  });
  afterEach(() => vi.useRealTimers());

  const mountDetail = () =>
    mount(ArmyDetail, {
      props: { row, layout: 'sheet', recalling: false, halting: false, busy: false, refusal: null },
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });

  it('a standing army with five settlers offers Settle here; pressing it starts the founding at its hex and tells the parent', async () => {
    const w = useWorldStore();
    w.armies = [standing()];
    const start = vi.spyOn(w, 'startFoundingAt').mockImplementation(() => undefined);
    const detail = mountDetail();

    await detail.get('[data-testid="army-found"]').trigger('click');

    expect(detail.get('[data-testid="army-found"]').text()).toBe('Settle here');
    expect(start).toHaveBeenCalledWith(HERE, 'found');
    expect(detail.emitted('found')).toHaveLength(1);
  });

  it('no button for an army with too few settlers', () => {
    useWorldStore().armies = [standing([{ unit: 'settler', count: 4 }])];

    expect(mountDetail().find('[data-testid="army-found"]').exists()).toBe(false);
  });
});
