// @vitest-environment jsdom
//
// The production page: one table row per producer and mill with figures read off the catalogue and the economy formulas, and the admin-only note kept from players.
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import ResourceProductionView from './ResourceProductionView.vue';
import { useAuthStore } from '../stores/auth';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { useDocsAdminNotes } from '../composables/useDocsAdminNotes';
import buildingCatalogue from '../data/building-catalogue.json';
import unitCatalogue from '../data/unit-catalogue.json';
import type { BuildingDefinitionResponse, UnitDefinitionResponse, UserResponse } from '../api/types';
import { createTestI18n } from '../test/i18n';
import { setPlacementRules } from '../lib/map/placementRules';
import enDocs from '../i18n/locales/en/docs.json';

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  const wrapper = mount(ResourceProductionView, {
    attachTo: document.body,
    global: {
      plugins: [createTestI18n({ docs: enDocs }), router],
      stubs: { TopBar: true, HudNav: true, MobileHudDrawer: true },
    },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  useBuildingCatalogueStore().definitions = buildingCatalogue.data as BuildingDefinitionResponse[];
  useUnitCatalogueStore().definitions = unitCatalogue.data as UnitDefinitionResponse[];
  useAuthStore().user = { role: 'player' } as unknown as UserResponse;
  useDocsAdminNotes().setEnabled(false);
});

describe('ResourceProductionView', () => {
  it('reads the switched-off Quarry from the loaded catalogue, not from the placement registry (empty until a catalogue loads, as on a direct visit)', async () => {
    setPlacementRules([]);
    try {
      const wrapper = await mountPage();
      expect(wrapper.findAll('[data-testid=producers-table] tbody tr')).toHaveLength(8);
      expect(wrapper.find('[data-producer=quarry]').exists()).toBe(false);
      expect(wrapper.find('[data-boost=quarry]').exists()).toBe(false);
    } finally {
      setPlacementRules(buildingCatalogue.data as BuildingDefinitionResponse[]);
    }
  });

  it('lists the producers a player can still place (no Quarry) and the Longhouse with their level 1 and level 10 output', async () => {
    const wrapper = await mountPage();

    const rows = wrapper.findAll('[data-testid=producers-table] tbody tr');
    expect(rows.map((r) => r.attributes('data-producer'))).toEqual([
      'lumberjack',
      'reindeerherder',
      'farm',
      'pumpkinfarm',
      'fishinghut',
      'claybrickworks',
      'bogoreworks',
      'longhouse',
    ]);
    const cells = (type: string) => wrapper.get(`[data-producer=${type}]`).findAll('td').map((td) => td.text());
    expect(cells('lumberjack').slice(0, 3)).toEqual(['Wood', '8', '208']);
    expect(cells('pumpkinfarm').slice(0, 3)).toEqual(['Food', '13', '337']);
    expect(cells('bogoreworks').slice(0, 3)).toEqual(['Iron', '4', '104']);
    expect(cells('longhouse').slice(0, 3)).toEqual(['Wood / Food', '15 / 15', '150 / 150']);
    wrapper.unmount();
  });

  it('names where each producer stands and what unlocks it, from the catalogue', async () => {
    const wrapper = await mountPage();

    const cells = (type: string) => wrapper.get(`[data-producer=${type}]`).findAll('td').map((td) => td.text());
    expect(cells('farm')[3]).toContain('Grassland');
    expect(cells('farm')[3]).toContain('wheat soil');
    expect(cells('farm')[4]).toContain('Longhouse 4');
    expect(cells('farm')[4]).toContain('Reindeer Herder 3');
    expect(cells('fishinghut')[3]).toContain('Shallow (coastal) water');
    expect(cells('fishinghut')[3]).toContain('bog-lake shore with water on one, two or three sides');
    expect(cells('pumpkinfarm')[3]).toContain('pumpkin soil');
    wrapper.unmount();
  });

  it('shows the neighbour boost with its cap and the buildings it applies to, without the disabled Quarry', async () => {
    const wrapper = await mountPage();

    expect(wrapper.get('#boost').text()).toContain('adds 10% to its output, up to 50%');
    expect(wrapper.findAll('[data-testid=boost-table] tbody tr').map((r) => r.attributes('data-boost'))).toEqual([
      'fishinghut',
      'bogoreworks',
    ]);
    expect(wrapper.get('#boost').text()).toContain('The Lumberjack, ');
    expect(wrapper.get('[data-boost=fishinghut]').text()).toContain('Open water, Bog lake');
    wrapper.unmount();
  });

  it('shows what each mill raises and its boost and reach at levels 1, 5, 10 and 20; the Crop Mill raises Farms only', async () => {
    const wrapper = await mountPage();

    const cells = (type: string) => wrapper.get(`[data-mill=${type}]`).findAll('td').map((td) => td.text());
    expect(cells('sawmill')[0]).toBe('Lumberjack');
    expect(cells('sawmill').slice(3)).toEqual(['5% · 1 ring', '25% · 2 rings', '50% · 3 rings', '100% · 5 rings']);
    expect(cells('cropmill')[0]).toBe('Farm');
    expect(cells('hammerschmiede')[0]).toBe('Bog-Ore Works');
    expect(cells('cropmill')[1]).toContain('River (straight or bend)');
    expect(cells('cropmill')[1]).toContain('wheat soil');
    expect(cells('sawmill')[1]).not.toContain('soil');
    wrapper.unmount();
  });

  it('shows the storage buildings and the Great Storehouse count rule', async () => {
    const wrapper = await mountPage();

    const longhouse = wrapper.get('[data-storage=longhouse]').text();
    expect(longhouse).toContain('Level 1: 250');
    expect(longhouse).toContain('Level 30: 7,500');
    expect(wrapper.get('#storage').text()).toContain('the limit is 500 of each resource');
    expect(wrapper.get('#storage').text()).toContain('needs a Storehouse at level 25');
    expect(wrapper.find('[data-testid=storehouse-steps]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('links a building only at its first mention and links the shrines page', async () => {
    const wrapper = await mountPage();

    // Table subjects (first column) always link: the producers row (the boost table no longer lists the Lumberjack), plus the page's one first-mention link.
    expect(wrapper.findAll('th [data-building-link=link][data-type=lumberjack]')).toHaveLength(1);
    expect(wrapper.findAll(':not(th) > [data-building-link=link][data-type=lumberjack]')).toHaveLength(1);
    expect(wrapper.findAll('[data-building-link=plain]').length).toBeGreaterThan(0);
    // The Longhouse row's own name links although the Longhouse was already named in row 1's "Unlocks at" cell.
    expect(wrapper.find('[data-producer=longhouse] th [data-building-link=link]').exists()).toBe(true);
    expect(wrapper.find('a[href="/docs/shrines"]').exists()).toBe(true);
    expect(wrapper.find('a[href="/docs/land-movement"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('keeps the admin note from players, even with the stored admin toggle on', async () => {
    useDocsAdminNotes().setEnabled(true);
    const wrapper = await mountPage();

    expect(wrapper.find('[data-testid=admin-note]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('shows the admin note to an admin with the notes switched on', async () => {
    useAuthStore().user = { role: 'admin' } as unknown as UserResponse;
    useDocsAdminNotes().setEnabled(true);
    const wrapper = await mountPage();

    expect(wrapper.get('[data-testid=admin-note]').text()).toContain('include the neighbour boost');
    wrapper.unmount();
  });
});
