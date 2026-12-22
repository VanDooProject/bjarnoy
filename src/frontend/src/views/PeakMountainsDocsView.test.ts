// @vitest-environment jsdom
//
// The peak mountains docs page: every catalogue entry sits under its section, the art placeholder stands in while the atlas has no
// peak frames, players see only the player text, and an admin with notes on sees the study numbers read from the snapshot.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import PeakMountainsDocsView from './PeakMountainsDocsView.vue';

// The page's own behaviour, not the vendored atlas's state: every piece's art lookup finds no frames, as before the peak pack ships.
// PeakPiece.test.ts covers the art path.
vi.mock('../lib/docs/peak/peakArt', async (importActual) => ({
  ...(await importActual<typeof import('../lib/docs/peak/peakArt')>()),
  peakPieceParts: () => undefined,
}));
import { useAuthStore } from '../stores/auth';
import { useDocsAdminNotes } from '../composables/useDocsAdminNotes';
import type { UserResponse } from '../api/types';
import { createTestI18n } from '../test/i18n';
import enDocs from '../i18n/locales/en/docs.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';
import { PEAK_CATALOGUE, PEAK_SECTIONS, PEAK_SNAPSHOT, connectedBySize, coverageLevel, peakNamesInGroups } from '../lib/docs/peak/peakDocs';

const percent = (v: number) =>
  new Intl.NumberFormat('en', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v);
const count = (v: number) => new Intl.NumberFormat('en').format(v);

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }, { path: '/docs', component: { template: '<div />' } }],
  });
  const wrapper = mount(PeakMountainsDocsView, {
    attachTo: document.body,
    global: {
      plugins: [createTestI18n({ docs: enDocs, catalogue: enCatalogue }), router],
      stubs: { TopBar: true, HudNav: true, MobileHudDrawer: true },
    },
  });
  await flushPromises();
  return wrapper;
}

function asRole(role: 'player' | 'admin', notes: boolean) {
  const permissions = role === 'admin' ? { 'admin.worlds': 'ReadWrite' } : {};
  useAuthStore().user = { permissions, adminWorldIds: {} } as unknown as UserResponse;
  useDocsAdminNotes().setEnabled(notes);
}

describe('PeakMountainsDocsView', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    asRole('player', false);
  });

  it('lists every catalogue entry under its group section, connected pieces under a heading per hex count', async () => {
    const wrapper = await mountPage();

    for (const section of PEAK_SECTIONS) {
      const root = wrapper.get(`#section-${section.id}`);
      for (const name of peakNamesInGroups(section.groups)) {
        expect(root.find(`#${name}`).exists(), `${name} in ${section.id}`).toBe(true);
      }
    }
    expect(wrapper.findAll('section.tile')).toHaveLength(Object.keys(PEAK_CATALOGUE.pieces).length);

    const sizes = connectedBySize();
    expect(wrapper.findAll('#section-connected h3').map((h) => h.text())).toEqual(
      sizes.map(({ hexes }) => (hexes === 1 ? '1 field' : `${hexes} fields`)),
    );
    // each piece sits under its own size heading, and entries are h4 under it
    const connected = wrapper.get('#section-connected');
    expect(connected.findAll('h4')).toHaveLength(sizes.reduce((sum, s) => sum + s.names.length, 0));
    wrapper.unmount();
  });

  it('shows the art placeholder with the hex count while the atlas has no peak frames', async () => {
    const wrapper = await mountPage();

    const pending = wrapper.findAll('[data-testid=peak-art-pending]');
    expect(pending).toHaveLength(Object.keys(PEAK_CATALOGUE.pieces).length);
    expect(pending[0]!.text()).toContain('Art not in the game yet');
    expect(wrapper.get('#peaks_massif7 [data-testid=peak-art-pending]').text()).toContain('7 fields');
    expect(wrapper.get('#peaks_knoll [data-testid=peak-art-pending]').text()).toContain('1 field');
    wrapper.unmount();
  });

  it('shows a player the piece text only: no catalogue names, no numbers, no snapshot', async () => {
    const wrapper = await mountPage();

    const text = wrapper.text();
    expect(text).not.toMatch(/peaksc?_|peakt_|peakspring_|peakfall_/);
    expect(text.toLowerCase()).not.toContain('snapshot');
    expect(text).not.toContain('placements');
    expect(wrapper.find('[data-testid=admin-note]').exists()).toBe(false);
    expect(wrapper.get('#peaksc_bend').text()).toContain('The range turns by 60 degrees');
    wrapper.unmount();
  });

  it('shows an admin with notes on the study snapshot label, its seed range and both tables', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const label = wrapper.get('[data-testid=peak-snapshot]').text();
    expect(label).toContain('Study snapshot');
    expect(label).toContain(`seeds ${PEAK_SNAPSHOT.seeds.from}–${PEAK_SNAPSHOT.seeds.to}`);
    for (const [ref, sha] of Object.entries(PEAK_SNAPSHOT.source.refs)) {
      expect(label).toContain(`${ref} ${sha.slice(0, 7)}`);
    }
    expect(wrapper.findAll('[data-testid=peak-table-all] tbody tr')).toHaveLength(Object.keys(PEAK_CATALOGUE.pieces).length);
    expect(wrapper.findAll('[data-testid=peak-table-slots] tbody tr')).toHaveLength(PEAK_SNAPSHOT.slots.length);
    wrapper.unmount();
  });

  it('shows an admin the placements and shares of a piece, as read from the snapshot', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const share = PEAK_SNAPSHOT.pieces['peaksc_bend']!;
    const note = wrapper.get('[data-testid=peak-admin-peaksc_bend]');
    expect(note.get('[data-testid=peak-placements]').text()).toBe(
      `Placements: ${count(share.placements)} (${percent(share.placementShare)} of all placements)`,
    );
    expect(note.get('[data-testid=peak-map-share]').text()).toContain(percent(share.mapHexShare));
    expect(note.text()).toContain(`NW ${share.byOrientation.NW}`);
    expect(note.text()).toContain('Footprint: 1 hexes, 2 exits');

    const base = PEAK_SNAPSHOT.pieces['peaks_single_s']!;
    expect(wrapper.get('[data-testid=peak-admin-peaks_single_s]').text()).toContain(
      `Range placements: ${count(base.rangePlacements)}, foothill placements: ${count(base.foothillPlacements)}`,
    );
    expect(wrapper.get('[data-testid=peak-admin-peaksc_bend]').text()).not.toContain('Range placements');
    wrapper.unmount();
  });

  it('shows an admin a water look its slot, competing looks, fallback, readability and water base', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const name = 'peakspring_bend_crook';
    const look = PEAK_SNAPSHOT.looks[name]!;
    const slot = PEAK_SNAPSHOT.slots.find((s) => s.id === look.slot)!;
    const note = wrapper.get(`[data-testid=peak-admin-${name}]`);

    expect(note.get('[data-testid=peak-slot]').text()).toBe(
      `Slot: ${slot.id} (chain pieces: ${PEAK_CATALOGUE.pieces[name]!.slotPieces!.join(', ')})`,
    );
    const competing = Object.keys(slot.looks).filter((other) => other !== name);
    expect(competing.length).toBeGreaterThan(0);
    expect(note.findAll('[data-testid=peak-competing] a').map((a) => a.attributes('href'))).toEqual(
      competing.map((other) => `#${other}`),
    );
    expect(note.get('[data-testid=peak-fallback]').text()).toBe(
      `Placed ${count(slot.looks[name]!)} times (${count(look.placedByTier.reads)} where it reads, ${count(look.placedByTier.partial)} partly, ` +
        `${count(look.placedByTier.plain)} as the plain-spring fallback); the slot kept its plain piece ${count(slot.kept)} times (${percent(slot.keptShare)})`,
    );
    expect(look.inRule).toBe(true);
    expect(note.find('[data-testid=peak-not-in-rule]').exists()).toBe(false);
    const chips = note.findAll('[data-testid=peak-readability] .chip').map((c) => c.text());
    expect(chips).toHaveLength(6);
    expect(chips[0]).toBe(`E: ${look.readability!.E!.rating}`);
    expect(note.text()).toContain(look.readabilitySource!);
    expect(note.text()).toContain('Water base');
    wrapper.unmount();
  });

  it('says "not rated" for a look without readability (the gorge)', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const note = wrapper.get('[data-testid=peak-admin-peakt_gorge1]');
    expect(PEAK_SNAPSHOT.looks['peakt_gorge1']!.readability).toBeNull();
    expect(note.get('[data-testid=peak-readability]').text()).toContain('not rated');
    expect(note.find('[data-testid=peak-not-in-rule]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('turns each entry on its own, starting at SE', async () => {
    const wrapper = await mountPage();

    const active = (id: string) => wrapper.get(`#${id}`).findAll('.variant-button.active').map((b) => b.text());
    expect(active('peaks_pair')).toEqual(['SE']);
    const nw = wrapper.get('#peaks_pair').findAll('.variant-button').find((b) => b.text() === 'NW')!;
    await nw.trigger('click');
    expect(active('peaks_pair')).toEqual(['NW']);
    expect(active('peaks_twin')).toEqual(['SE']);
    wrapper.unmount();
  });

  it('shows an admin the rock coverage of a piece: badge from the JSON rule, hex values from the JSON', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const [name, piece] = Object.entries(PEAK_SNAPSHOT.coverage.pieces).find(([, p]) => !p.rule.exempt) ?? Object.entries(PEAK_SNAPSHOT.coverage.pieces)[0]!;
    const block = wrapper.get(`[data-testid=peak-coverage-${name}]`);
    const expected = piece.rule.exempt ? 'exempt (1 field)' : piece.rule.pass ? 'rule met' : 'rule failed';
    expect(block.get('[data-testid=peak-coverage-badge]').text()).toBe(expected);
    expect(wrapper.get(`[data-testid=peak-rule-${name}]`).text()).toBe(expected);
    if (!piece.rule.exempt && !piece.rule.pass) {
      if (!piece.rule.meanOk) expect(block.text()).toContain('piece mean under 60.0%');
      if (!piece.rule.floorOk) expect(block.text()).toContain('a hex under 45.0%');
    }

    const [part, hex] = Object.entries(piece.hexes)[0]!;
    const rows = block.findAll('[data-testid=peak-coverage-hexes] tbody tr');
    expect(rows).toHaveLength(Object.keys(piece.hexes).length);
    const row = rows.find((r) => r.find('code').text() === part)!;
    const meanCell = row.findAll('td')[1]!;
    expect(meanCell.text()).toBe(percent(hex.mean));
    expect(meanCell.classes()).toContain(`level-${coverageLevel(hex.mean)}`);
    expect(block.text()).toContain('* exit faces the viewer');
    wrapper.unmount();
  });

  it('shows an admin the coverage rule, note, source and the world tables from the JSON', async () => {
    asRole('admin', true);
    const wrapper = await mountPage();

    const c = PEAK_SNAPSHOT.coverage;
    expect(wrapper.get('[data-testid=peak-coverage-rule]').text()).toContain('relaxed rule is the reference');
    expect(wrapper.get('[data-testid=peak-coverage-note]').text()).toContain(c.note);
    expect(wrapper.get('[data-testid=peak-coverage-source]').text()).toContain(c.tool);
    expect(wrapper.findAll('[data-testid=peak-coverage-families] tbody tr')).toHaveLength(c.world.families.length);
    expect(wrapper.findAll('[data-testid=peak-coverage-seeds] tbody tr')).toHaveLength(c.world.seeds.length);
    wrapper.unmount();
  });

  it('shows a player no coverage data, and an entry without coverage data no coverage block', async () => {
    let wrapper = await mountPage();
    expect(wrapper.find('[data-testid=peak-coverage-rule]').exists()).toBe(false);
    expect(wrapper.html()).not.toContain('peak-coverage-');
    wrapper.unmount();

    asRole('admin', true);
    wrapper = await mountPage();
    const without = Object.keys(PEAK_CATALOGUE.pieces).find((name) => !PEAK_SNAPSHOT.coverage.pieces[name])!;
    expect(without).toBeDefined();
    expect(wrapper.find(`[data-testid=peak-coverage-${without}]`).exists()).toBe(false);
    expect(wrapper.get(`[data-testid=peak-rule-${without}]`).text()).toBe('–');
    wrapper.unmount();
  });
});
