// @vitest-environment jsdom
//
// The army info card as the hover card, the army ring and the phone sheet show it: our own army reads the same row the Armies panel does
// (units with a total in men, ships not counted, the mission, where it goes, the ETA), a foreign one only what a viewer may see (its
// relation, the way it heads, the exact units) and says the rest is unknown. A unit type the catalogue has never heard of must not break it.
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ArmyInfoCard from './ArmyInfoCard.vue';
import { useWorldStore } from '../../stores/world';
import { useAuthStore } from '../../stores/auth';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import { createTestI18n } from '../../test/i18n';
import { ARMY_FIXTURE_NOW, foreignArmy, ownArmy } from '../../test/armyFixtures';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import type { ArmyResponse, UnitDefinitionResponse } from '../../api/types';

const NOW = ARMY_FIXTURE_NOW;

/** The card's own army: an attack on a named town with spearmen, bowmen and two ships. */
const attacker = (overrides: Partial<ArmyResponse> = {}) =>
  ownArmy({
    mission: 'attack',
    targetSettlementId: 'rival-town',
    stacks: [
      { unit: 'spearman', count: 40 },
      { unit: 'bowman', count: 25 },
      { unit: 'karve', count: 2 },
    ],
    ...overrides,
  });

function unit(type: string, unitClass: string): UnitDefinitionResponse {
  return { type, class: unitClass } as UnitDefinitionResponse;
}

describe('ArmyInfoCard', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium: true } as never;
    useUnitCatalogueStore().definitions = [unit('spearman', 'infantry'), unit('bowman', 'infantry'), unit('axeman', 'infantry'), unit('karve', 'ship')];
  });
  afterEach(() => vi.useRealTimers());

  function mountCard(armyId: string) {
    return mount(ArmyInfoCard, { props: { armyId }, global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] } });
  }

  it('own army: the units with a total in men (ships are no men), the mission, the target, the ETA and the food', () => {
    const world = useWorldStore();
    world.armies = [attacker()];
    vi.spyOn(world.model, 'getSettlement').mockImplementation(((id: string) => (id === 'rival-town' ? { name: 'Hrafnvik' } : undefined)) as never);

    const card = mountCard('own-1');

    expect(card.attributes('data-kind')).toBe('own');
    expect(card.text()).toContain('Your fleet');
    expect(card.get('[data-testid="army-card-mission"]').text()).toBe('Attack');
    expect(card.get('[data-testid="army-card-target"]').text()).toBe('→ Hrafnvik');
    // 40 spearmen + 25 bowmen; the two ships are not men.
    expect(card.get('[data-testid="army-card-total"]').text()).toBe('65 men');
    expect(card.get('[data-testid="army-card-units"]').text()).toContain('40');
    expect(card.get('[data-testid="army-card-eta"]').text()).toMatch(/^arrives in 3h/);
    expect(card.find('[data-testid="army-timeline-bar"]').exists()).toBe(true);
    expect(card.text()).toContain('120');
    expect(card.text()).toContain('6 food/h');
  });

  it('own army that is a land army reads as an army, one that turned home names its home', () => {
    const world = useWorldStore();
    world.armies = [
      attacker({
        stacks: [{ unit: 'spearman', count: 1 }],
        movement: { ...attacker().movement!, isReturning: true },
      }),
    ];
    vi.spyOn(world.model, 'getSettlement').mockImplementation(((id: string) => (id === 's1' ? { name: 'Bjarnoy' } : undefined)) as never);

    const card = mountCard('own-1');

    expect(card.text()).toContain('Your army');
    expect(card.get('[data-testid="army-card-total"]').text()).toBe('1 man');
    expect(card.get('[data-testid="army-card-target"]').text()).toBe('Returning to Bjarnoy');
  });

  it('own army that cannot get home shows the stranded state in the stranded colour class', () => {
    const world = useWorldStore();
    world.armies = [attacker({ movement: { ...attacker().movement!, isStranded: true } })];

    const card = mountCard('own-1');

    const target = card.get('[data-testid="army-card-target"]');
    expect(target.text()).toBe('Cannot get home');
    expect(target.classes()).toContain('is-stranded');
  });

  it('foreign army: relation name, heading, the exact units with a total and the "unknown" line, no mission', () => {
    useWorldStore().foreignArmies = [foreignArmy({ stacks: [{ unit: 'spearman', count: 30 }, { unit: 'axeman', count: 20 }] })];

    const card = mountCard('foe-1');

    expect(card.attributes('data-kind')).toBe('foreign');
    expect(card.text()).toContain('Rival army');
    expect(card.get('[data-testid="army-card-heading"]').text()).toBe('Marching east');
    expect(card.get('[data-testid="army-card-total"]').text()).toBe('50 men');
    expect(card.findAll('.u').map((u) => u.attributes('title'))).toEqual(['Spearman', 'Axeman']);
    expect(card.get('[data-testid="army-card-unknown"]').text()).toBe('Mission and target unknown');
    expect(card.find('[data-testid="army-card-mission"]').exists()).toBe(false);
  });

  it.each([
    ['guild', false, 'Guild army'],
    ['treaty', false, 'Treaty army'],
    ['rival', true, 'Rival fleet'],
  ] as const)('foreign %s army (fleet %s) is named "%s"', (relation, isFleet, name) => {
    useWorldStore().foreignArmies = [foreignArmy({ relation, isFleet, stacks: [{ unit: 'karve', count: 3 }] })];

    const card = mountCard('foe-1');

    expect(card.text()).toContain(name);
    // A fleet of ships only: its size is counted in ships.
    expect(card.get('[data-testid="army-card-total"]').text()).toBe('3 ships');
  });

  it('a unit type nobody knows falls back to its own name and still counts', () => {
    useWorldStore().foreignArmies = [foreignArmy({ stacks: [{ unit: 'fenrirpup', count: 4 }] })];

    const card = mountCard('foe-1');

    expect(card.get('.u').attributes('title')).toBe('fenrirpup');
    expect(card.get('[data-testid="army-card-total"]').text()).toBe('4 men');
  });

  it('shows nothing for an army that is gone', () => {
    const card = mountCard('nope');

    expect(card.find('[data-testid="army-info-card"]').exists()).toBe(false);
  });
});
