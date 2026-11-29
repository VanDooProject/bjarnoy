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

const NOW = ARMY_FIXTURE_NOW;

const foe = (id: string, size: number, relation: ForeignArmyResponse['relation'] = 'rival') =>
  foreignArmy({ id, relation, stacks: [{ unit: 'spearman', count: size }] });

const BOUNDS = { left: 16, top: 76, right: 1264, bottom: 704 };

describe('ArmyRingMenu', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useAuthStore().user = { id: 'u1', userName: 'p', role: 'player', preferredLocale: null, isPremium: true } as never;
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

    useAuthStore().user = { id: 'u1', userName: 'p', role: 'player', preferredLocale: null, isPremium: false } as never;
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
});
