// @vitest-environment jsdom
//
// The tower's numbers beside its ring: the rows, the line about the next level, and the cut-off wording.
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import TowerAreaCard from './TowerAreaCard.vue';
import { towerAreaFor, type TowerArea } from '../../lib/map/towerArea';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import { maxLevelFor } from '../../lib/map/buildingEconomy';

const at = { q: 0, r: 0 };
function areaOf(level: number, connected = true, ravens = 0): TowerArea {
  return towerAreaFor(at, { ...at, terrain: 'grass', ownerId: 'me', buildingType: 'tower', buildingLevel: level }, {
    isOwn: () => true,
    isConnected: () => connected,
    ravensRings: () => ravens,
  })!;
}
function card(area: TowerArea) {
  return mount(TowerAreaCard, { props: { area }, global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] } });
}
const rows = (wrapper: ReturnType<typeof card>) => wrapper.get('[data-testid="tower-card-rows"]').text();

describe('TowerAreaCard', () => {
  it('lists claim, vision, explored rings and the defence of the level', () => {
    const wrapper = card(areaOf(5));
    expect(rows(wrapper)).toContain('Claim5 rings');
    expect(rows(wrapper)).toContain('Vision6 rings');
    expect(rows(wrapper)).toContain('Explored8 rings');
    expect(rows(wrapper)).toContain('Defence+5%');
    expect(wrapper.text()).toContain('Level 5');
  });

  it('counts Odin\'s Ravens into vision and explored rings', () => {
    expect(rows(card(areaOf(5, true, 2)))).toContain('Vision8 rings');
  });

  it('says only the defence for the next level from 5 to 6', () => {
    expect(card(areaOf(5)).get('[data-testid="tower-card-next"]').text()).toBe('Level 6: defence +6%');
  });

  it('adds the new sight when the next level also reaches a ring further', () => {
    expect(card(areaOf(7)).get('[data-testid="tower-card-next"]').text()).toBe('Level 8: vision 7 rings, defence +8%');
  });

  it('has no next-level line at the top level', () => {
    expect(card(areaOf(maxLevelFor('tower'))).find('[data-testid="tower-card-next"]').exists()).toBe(false);
  });

  it('says a cut-off tower claims and sees nothing, without numbers', () => {
    const wrapper = card(areaOf(4, false));
    expect(wrapper.get('[data-testid="tower-card-cut-off"]').text()).toContain('cut off from your longhouses');
    expect(wrapper.find('[data-testid="tower-card-rows"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="tower-card-next"]').exists()).toBe(false);
  });
});
