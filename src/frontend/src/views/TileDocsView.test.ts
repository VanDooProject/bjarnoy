// @vitest-environment jsdom
//
// The tiles page lists what can be built on each tile: the river buildings under the river, never under a ground.
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import TileDocsView from './TileDocsView.vue';
import { useAuthStore } from '../stores/auth';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import { useDocsAdminNotes } from '../composables/useDocsAdminNotes';
import buildingCatalogue from '../data/building-catalogue.json';
import type { BuildingDefinitionResponse, UserResponse } from '../api/types';
import { createTestI18n } from '../test/i18n';
import enDocs from '../i18n/locales/en/docs.json';

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  const wrapper = mount(TileDocsView, {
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
  useAuthStore().user = { permissions: {}, adminWorldIds: {} } as unknown as UserResponse;
  useDocsAdminNotes().setEnabled(false);
});

describe('TileDocsView', () => {
  it('lists the Sawmill, Crop Mill and bridge under the river, and under no ground', async () => {
    const wrapper = await mountPage();
    const buildingsOf = (id: string) => wrapper.get(`[id="${id}"]`).get('.buildings').text();
    const riverBuildings = ['Sawmill', 'Crop mill', 'Bridge'];
    for (const name of riverBuildings) expect(buildingsOf('river')).toContain(name);
    for (const ground of ['sand', 'grass', 'forest', 'mountain']) {
      for (const name of riverBuildings) expect(buildingsOf(ground), `${name} on ${ground}`).not.toContain(name);
    }
    wrapper.unmount();
  });
});
