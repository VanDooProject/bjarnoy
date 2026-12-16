// @vitest-environment jsdom
//
// The army ring's bubbles and what they hand the map view: our own army offers Field order, Halt and Recall (with the Armies panel's gating)
// and Tile; a foreign army Send army here and Tile; several armies under the click show as a list (the hub says how many) and picking
// one swaps to its ring, the hub going back up to the list. 12 o'clock stays empty, the army's info card stands beside the ring.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ArmyRingMenu from './ArmyRingMenu.vue';
import { useWorldStore } from '../../stores/world';
import { useAuthStore } from '../../stores/auth';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import { createTestI18n } from '../../test/i18n';
import { ARMY_FIXTURE_NOW, foreignArmy, ownArmy } from '../../test/armyFixtures';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import type { ForeignArmyResponse, UnitDefinitionResponse } from '../../api/types';

// The tile ring offers a beach camp in live mode only, and so does the army ring.
vi.mock('../../config', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../config')>()), DEMO_MODE: false }));

const NOW = ARMY_FIXTURE_NOW;

const foe = (id: string, size: number, relation: ForeignArmyResponse['relation'] = 'rival') =>
  foreignArmy({ id, relation, stacks: [{ unit: 'spearman', count: size }] });

const BOUNDS = { left: 16, top: 76, right: 1264, bottom: 704 };

describe('ArmyRingMenu', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: true } as never;
    useUnitCatalogueStore().definitions = [{ type: 'spearman', class: 'infantry' } as UnitDefinitionResponse];
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function mountRing(armyIds: string[]) {
    return mount(ArmyRingMenu, {
      props: { x: 640, y: 380, scale: 1, armyIds, bounds: BOUNDS, cardBounds: BOUNDS },
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
      attachTo: document.body,
    });
  }
  const labels = (w: ReturnType<typeof mountRing>) => w.findAll('.ring-bubble').map((b) => b.text());
  const bubble = (w: ReturnType<typeof mountRing>, label: string) => {
    const found = w.findAll('.ring-bubble').find((b) => b.text() === label);
    if (!found) throw new Error(`no bubble "${label}" among ${JSON.stringify(labels(w))}`);
    return found;
  };

  it('own army: Field order, Halt, Recall and Tile, the hub names the army and its men, its card stands beside the ring', () => {
    useWorldStore().armies = [ownArmy()];

    const ring = mountRing(['own-1']);

    expect(labels(ring)).toEqual(['Append goal', 'Halt', 'Recall', 'Tile']);
    expect(ring.get('.ring-hub').text()).toContain('Your army');
    expect(ring.get('.ring-hub').text()).toContain('77 men');
    expect(ring.get('[data-testid="ring-side-card"] [data-testid="army-info-card"]').attributes('data-kind')).toBe('own');
    // Recall carries the rival-red tint.
    expect(bubble(ring, 'Recall').attributes('style')).toContain('--tint: var(--rival)');
  });

  it('keeps 12 o\'clock free: no bubble stands straight above the hub', () => {
    useWorldStore().armies = [ownArmy()];

    const ring = mountRing(['own-1']);

    const hub = ring.get('.ring-hub').element as HTMLElement;
    const hubX = parseFloat(hub.style.left);
    const hubY = parseFloat(hub.style.top);
    for (const b of ring.findAll('.ring-bubble')) {
      const el = b.element as HTMLElement;
      const dx = parseFloat(el.style.left) - hubX;
      const dy = parseFloat(el.style.top) - hubY;
      const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      expect(Math.abs(deg)).toBeGreaterThan(5);
    }
  });

  it('Field order hands the army to the view; a locked one (free account mid-march) is disabled and says why', async () => {
    useWorldStore().armies = [ownArmy()];
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Append goal').trigger('click');
    expect(ring.emitted('field-order')).toEqual([['own-1']]);

    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: false } as never;
    // Still on the way out: appending a goal mid-march costs premium.
    useWorldStore().armies = [ownArmy()];
    await flushPromises();
    const locked = ring.findAll('.ring-bubble').find((b) => b.attributes('aria-disabled') === 'true');
    expect(locked?.text()).toBe('Append goal');
    expect(locked?.attributes('aria-description')).toBe('Premium required to redirect an army that is still travelling');
  });

  it('Recall goes through the world store and closes the ring once the army is recalled', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    const recall = vi.spyOn(world, 'recallArmyLive').mockResolvedValue(undefined as never);
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Recall').trigger('click');
    await flushPromises();

    expect(recall).toHaveBeenCalledWith('own-1');
    expect(ring.emitted('close')).toHaveLength(1);
  });

  it('Halt goes through the world store and closes the ring once the army is halted', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    const halt = vi.spyOn(world, 'haltArmyLive').mockResolvedValue(undefined as never);
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Halt').trigger('click');
    await flushPromises();

    expect(halt).toHaveBeenCalledWith('own-1');
    expect(ring.emitted('close')).toHaveLength(1);
  });

  it('Recall refused keeps the ring open and shows the refusal in it', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    vi.spyOn(world, 'recallArmyLive').mockRejectedValue(new Error('no'));
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Recall').trigger('click');
    await flushPromises();

    expect(ring.emitted('close')).toBeUndefined();
    expect(ring.find('[data-testid="ring-error"]').exists()).toBe(true);
  });

  it('Halt refused keeps the ring open and shows the halt refusal in it', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    vi.spyOn(world, 'haltArmyLive').mockRejectedValue(new Error('no'));
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Halt').trigger('click');
    await flushPromises();

    expect(ring.emitted('close')).toBeUndefined();
    expect(ring.get('[data-testid="ring-error"]').text()).toBe(enHud.armyPanel.haltFailed);
  });

  it('while one order runs, both Halt and Recall wait', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    vi.spyOn(world, 'recallArmyLive').mockReturnValue(new Promise(() => {}) as never);
    const ring = mountRing(['own-1']);

    await bubble(ring, 'Recall').trigger('click');
    await flushPromises();

    expect(bubble(ring, enHud.armyPanel.recalling).attributes('aria-disabled')).toBe('true');
    expect(bubble(ring, 'Halt').attributes('aria-disabled')).toBe('true');
  });

  it('an army at home has no Halt, no Recall and no Field order, only Tile', () => {
    useWorldStore().armies = [ownArmy({ atHome: true, movement: null })];

    expect(labels(mountRing(['own-1']))).toEqual(['Tile']);
  });

  it('foreign army: Send army here and Tile, named by its relation, with its units in the card', async () => {
    useWorldStore().foreignArmies = [foe('foe-1', 62)];

    const ring = mountRing(['foe-1']);

    expect(labels(ring)).toEqual(['Send army here', 'Tile']);
    expect(ring.get('.ring-hub').text()).toContain('Rival army');
    expect(ring.get('.ring-hub').text()).toContain('62 men');
    expect(ring.get('[data-testid="army-info-card"]').attributes('data-kind')).toBe('foreign');
    await bubble(ring, 'Send army here').trigger('click');
    expect(ring.emitted('send-here')).toEqual([['foe-1']]);
    await bubble(ring, 'Tile').trigger('click');
    expect(ring.emitted('tile')).toHaveLength(1);
  });

  it('several armies: the hub counts them, one bubble each; picking swaps to that ring and the hub goes back up, then out', async () => {
    const world = useWorldStore();
    world.armies = [ownArmy()];
    world.foreignArmies = [foe('foe-1', 62), foe('foe-2', 12, 'guild')];

    const ring = mountRing(['foe-1', 'own-1', 'foe-2']);

    expect(ring.get('.ring-hub').text()).toContain('3 armies');
    expect(labels(ring)).toEqual(['Rival · 62', 'Yours · 77', 'Guild · 12']);
    expect(ring.find('[data-testid="army-info-card"]').exists()).toBe(false);

    await bubble(ring, 'Rival · 62').trigger('click');
    expect(labels(ring)).toEqual(['Send army here', 'Tile']);
    expect(ring.get('[data-testid="army-info-card"]').attributes('data-kind')).toBe('foreign');

    await ring.get('.ring-hub').trigger('click');
    expect(labels(ring)).toEqual(['Rival · 62', 'Yours · 77', 'Guild · 12']);
    expect(ring.emitted('close')).toBeUndefined();

    await ring.get('.ring-hub').trigger('click');
    expect(ring.emitted('close')).toHaveLength(1);
  });

  // Settle / Land here and Set up camp: the tile ring's founding bubbles for an own army standing on its hex.
  describe('founding from the army ring', () => {
    const HERE = { q: 4, r: 0 };
    const FIELD_BUILDERS = [{ unit: 'campbuilder', count: 2 }];
    const standing = (overrides: Partial<ReturnType<typeof ownArmy>> = {}) =>
      ownArmy({
        position: HERE,
        stacks: [{ unit: 'settler', count: 5 }],
        loot: { wood: 200, stone: 100, food: 0, iron: 0 },
        // Arrived long ago.
        movement: { ...ownArmy().movement!, path: [{ q: 0, r: 0 }, HERE], arrivesAt: '2025-12-31T00:00:00Z', turnAroundAt: '2026-06-01T00:00:00Z', returnArrivesAt: '2026-06-02T00:00:00Z' },
        ...overrides,
      });
    function world(terrain: 'grass' | 'sand' | 'forest', river = false, discs: { q: number; r: number; radius: number }[] = []) {
      const coast = terrain === 'sand';
      const w = useWorldStore();
      w.selectedSettlementId = 'home-1';
      w.model = {
        getTile: (q: number, r: number) => ({ q, r, terrain }),
        terrainOf: (q: number, r: number) => (coast && q === 5 && r === 0 ? 'sea' : terrain),
        giantAnchorAt: () => null,
        allClaimDiscs: () => discs,
        getRiverTile: () => (river ? { shape: 'straight', width: 'stream' } : undefined),
        getSettlement: () => undefined,
      } as never;
      w.hud.renown = { total: 99, requiredForNextSettlement: 10, canFoundAnother: true } as never;
      return w;
    }

    it('a standing army with five settlers on free inland land offers Settle here, and picking it starts the founding at its hex', async () => {
      const w = world('grass');
      w.armies = [standing()];
      const start = vi.spyOn(w, 'startFoundingAt').mockImplementation(() => undefined);
      const ring = mountRing(['own-1']);

      expect(labels(ring)).toContain('Settle here');
      expect(labels(ring)).not.toContain('Set up camp');
      await bubble(ring, 'Settle here').trigger('click');

      expect(start).toHaveBeenCalledWith(HERE, 'found');
      expect(ring.emitted('close')).toHaveLength(1);
    });

    it('on a shoreline hex it says Land here, and a sand hex with two builders and a camp cost also offers Set up camp', async () => {
      const w = world('sand');
      w.armies = [standing({ stacks: [{ unit: 'settler', count: 5 }, ...FIELD_BUILDERS] })];
      const start = vi.spyOn(w, 'startFoundingAt').mockImplementation(() => undefined);
      const ring = mountRing(['own-1']);

      expect(labels(ring)).toContain('Land here');
      await bubble(ring, 'Set up camp').trigger('click');
      expect(start).toHaveBeenCalledWith(HERE, 'setupcamp');
    });

    it('is not offered to a marching army, one with too few settlers, or on a claimed hex', () => {
      const w = world('grass');
      w.armies = [standing({ movement: { ...standing().movement!, arrivesAt: '2026-06-01T00:00:00Z' } })];
      expect(labels(mountRing(['own-1']))).not.toContain('Settle here');

      w.armies = [standing({ stacks: [{ unit: 'settler', count: 4 }] })];
      expect(labels(mountRing(['own-1']))).not.toContain('Settle here');

      world('grass', false, [{ q: HERE.q - 1, r: HERE.r, radius: 2 }]).armies = [standing()];
      expect(labels(mountRing(['own-1']))).not.toContain('Settle here');
    });

    it('is offered right beyond a claim border, with no spacing to it', () => {
      const w = world('grass', false, [{ q: HERE.q - 3, r: HERE.r, radius: 2 }]);
      w.armies = [standing()];

      expect(labels(mountRing(['own-1']))).toContain('Settle here');
    });

    it('is not offered on a hex with a building on it', () => {
      const w = world('grass');
      const tile = w.model.getTile(HERE.q, HERE.r)!;
      w.model.getTile = (q: number, r: number) => ({ ...tile, q, r, buildingType: 'tower' }) as never;
      w.armies = [standing()];

      expect(labels(mountRing(['own-1']))).not.toContain('Settle here');
    });

    it('offers neither Settle here, Land here nor Set up camp on a river hex: the river replaces the ground', () => {
      const w = world('sand', true);
      w.armies = [standing({ stacks: [{ unit: 'settler', count: 5 }, ...FIELD_BUILDERS] })];

      const shown = labels(mountRing(['own-1']));
      expect(shown).not.toContain('Land here');
      expect(shown).not.toContain('Settle here');
      expect(shown).not.toContain('Set up camp');
    });

    it('offers no founding on forest, even for an army standing on it', () => {
      const w = world('forest');
      w.armies = [standing()];

      const shown = labels(mountRing(['own-1']));
      expect(shown).not.toContain('Settle here');
      expect(shown).not.toContain('Land here');
    });

    it('Set up camp is not offered without the camp cost in the army\'s loot or with a single builder', () => {
      const w = world('sand');
      w.armies = [standing({ stacks: FIELD_BUILDERS, loot: { wood: 199, stone: 100, food: 0, iron: 0 } })];
      expect(labels(mountRing(['own-1']))).not.toContain('Set up camp');

      w.armies = [standing({ stacks: [{ unit: 'campbuilder', count: 1 }] })];
      expect(labels(mountRing(['own-1']))).not.toContain('Set up camp');
    });

    it('the founding renown lock shows the bubble disabled with its hint and starts nothing', async () => {
      const w = world('grass');
      w.hud.renown = { total: 3, requiredForNextSettlement: 10, canFoundAnother: false } as never;
      w.armies = [standing()];
      const start = vi.spyOn(w, 'startFoundingAt').mockImplementation(() => undefined);
      const ring = mountRing(['own-1']);

      const locked = ring.findAll('.ring-bubble').find((b) => b.text() === 'Settle here')!;
      expect(locked.attributes('aria-disabled')).toBe('true');
      expect(locked.attributes('aria-description')).toBeTruthy();
      await locked.trigger('click');
      expect(start).not.toHaveBeenCalled();
    });
  });
});
