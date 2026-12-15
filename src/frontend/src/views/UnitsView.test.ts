// @vitest-environment jsdom
//
// The units docs page: the land table holds every unit that is not a ship and the ship table only ships, grouped by training building and level,
// with the figures read off the unit catalogue; the fight rules render in both languages.
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import UnitsView from './UnitsView.vue';
import { useAuthStore } from '../stores/auth';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import unitCatalogue from '../data/unit-catalogue.json';
import type { UnitDefinitionResponse, UserResponse } from '../api/types';
import { createI18n } from 'vue-i18n';
import { createTestI18n } from '../test/i18n';
import enCommon from '../i18n/locales/en/common.json';
import deCommon from '../i18n/locales/de/common.json';
import { datetimeFormats, numberFormats } from '../i18n/formats';
import enDocs from '../i18n/locales/en/docs.json';
import deDocs from '../i18n/locales/de/docs.json';

const catalogue = unitCatalogue.data as UnitDefinitionResponse[];

function i18nFor(locale: 'en' | 'de') {
  if (locale === 'en') return createTestI18n({ docs: enDocs });
  return createI18n({
    legacy: false,
    locale: 'de',
    messages: { de: { common: deCommon, docs: deDocs }, en: { common: enCommon, docs: enDocs } },
    datetimeFormats,
    numberFormats,
    missing: (_locale, key) => {
      throw new Error(`Missing i18n key in test: ${key}`);
    },
  });
}

async function mountPage(locale: 'en' | 'de' = 'en') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  const wrapper = mount(UnitsView, {
    attachTo: document.body,
    global: {
      plugins: [i18nFor(locale), router],
      stubs: { TopBar: true, HudNav: true, MobileHudDrawer: true },
    },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  useUnitCatalogueStore().definitions = catalogue;
  useAuthStore().user = { role: 'player' } as unknown as UserResponse;
});

describe('UnitsView', () => {
  it('puts the land units and the ships in separate tables, grouped by training building and level', async () => {
    const wrapper = await mountPage();
    const land = wrapper.findAll('[data-testid=land-units-table] tbody tr').map((tr) => tr.attributes('data-unit'));
    const ships = wrapper.findAll('[data-testid=ship-units-table] tbody tr').map((tr) => tr.attributes('data-unit'));
    expect(land).toEqual([
      'thrall', 'spearman', 'axeman', 'shieldman', 'berserker',
      'bowman', 'skirmisher',
      'provisioner', 'settler', 'campbuilder',
      'catapult', 'ram',
    ]);
    expect(ships).toEqual(['faering', 'byrding', 'karve', 'knarr', 'snekkja', 'fireraft', 'firehulk', 'skeid']);
    wrapper.unmount();
  });

  it('reads the figures off the catalogue and shows each unit in the volley column', async () => {
    const wrapper = await mountPage();
    const row = (type: string) => wrapper.get(`tr[data-unit=${type}]`);
    for (const unit of catalogue.filter((u) => u.class !== 'ship')) {
      const tr = row(unit.type);
      expect(tr.get('[data-col=attack]').text()).toBe(String(unit.attack));
      expect(tr.get('[data-col=defense]').text()).toBe(String(unit.defense));
    }
    expect(row('bowman').get('[data-col=volley]').text()).toBe('strikes');
    expect(row('shieldman').get('[data-col=volley]').text()).toBe('losses ×0.5');
    expect(row('spearman').get('[data-col=volley]').text()).toBe('–');
    const striking = wrapper.findAll('[data-col=volley]').filter((td) => td.text() === 'strikes').length;
    expect(striking).toBe(catalogue.filter((u) => u.ranged && u.class !== 'ship').length);
    const ship = catalogue.find((u) => u.class === 'ship')!;
    expect(row(ship.type).get('[data-col=slots]').text()).toBe(String(ship.shipSlots));
    wrapper.unmount();
  });

  it('shows the column headings and the fight rules in German', async () => {
    const wrapper = await mountPage('de');
    expect(wrapper.findAll('[data-testid=ship-units-table] thead th').map((th) => th.text())).toContain('Truppenplätze');
    expect(wrapper.get('tr[data-unit=shieldman] [data-col=volley]').text()).toBe('Verluste ×0,5');
    expect(wrapper.get('#fight h2').text()).toBe('So läuft ein Kampf');
    expect(wrapper.findAll('#fight li')).toHaveLength(7);
    wrapper.unmount();
  });
});
