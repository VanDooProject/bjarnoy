// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminWorldsView from './AdminWorldsView.vue';
import type { AdminWorldResponse } from '../../api/types';
import { ApiError } from '../../api/client';
import { formatDateTime } from '../../lib/dateTimeFormat';
import { createTestI18n } from '../../test/i18n';
import adminWorlds from '../../i18n/locales/en/adminWorlds.json';
import { DEFAULT_GENERATION } from '../../lib/map/worldGenerator';
import { generationSettings } from '../../lib/map/testing/generationFixture';

const { adminListWorlds, adminCreateWorld, adminUpdateWorldSettings, adminSetWorldRunState, adminGetRuneSettingsSuggestion, getTerrainChunks, getWorld } = vi.hoisted(
  () => ({
    adminGetRuneSettingsSuggestion: vi.fn(),
    getTerrainChunks: vi.fn(),
    getWorld: vi.fn(),
    adminListWorlds: vi.fn(),
    adminCreateWorld: vi.fn(),
    adminUpdateWorldSettings: vi.fn(),
    adminSetWorldRunState: vi.fn(),
  }),
);

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: { adminListWorlds, adminCreateWorld, adminUpdateWorldSettings, adminSetWorldRunState, adminGetRuneSettingsSuggestion, getTerrainChunks, getWorld },
  };
});

function world(overrides: Partial<AdminWorldResponse> = {}): AdminWorldResponse {
  return {
    id: 'world-1',
    name: 'Midgard',
    status: 'active',
    maxPlayers: 500,
    playerCount: 2,
    freeSpawnCount: 7,
    spawnCount: 40,
    speedFactor: 1,
    startsAt: null,
    joinsClosed: false,
    frozenIslesEnabled: false,
    assetPack: 'default',
    assetPackFrom: null,
    assetPackUntil: null,
    mountainStyle: 'singleTile',
    renownFollowsSpeed: false,
    hidden: false,
    endbossAt: null,
    endbossTriggeredAt: null,
    runState: 'running',
    runStateSince: '2026-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    seed: 1234,
    generation: generationSettings(),
    creationError: null,
    runeCopies: null,
    bifrostWakeIntervalHours: null,
    bifrostLeadTimeHours: null,
    midgameAt: null,
    midgameStartedAt: null,
    ...overrides,
  };
}

// The real canvas needs WebGL; the wizard only has to hand it the model built from the world's islands.
const panTo = vi.fn();
vi.mock('../../components/map/WorldMapCanvas.vue', () => ({
  default: {
    name: 'WorldMapCanvas',
    props: ['worldModel', 'playerId'],
    setup: () => ({ renderer: { panTo } }),
    template: '<div class="map-container" />',
  },
}));

async function mountView(worlds: AdminWorldResponse[] = [world()]) {
  adminListWorlds.mockResolvedValue(worlds);
  const wrapper = mount(AdminWorldsView, {
    global: { stubs: { RouterLink: RouterLinkStub }, plugins: [createTestI18n({ adminWorlds })] },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('AdminWorldsView', () => {
  it('shows a world that is being created without its settings and polls until it is active', async () => {
    vi.useFakeTimers();
    try {
      adminListWorlds.mockResolvedValue([world({ id: 'new', name: 'Alfheim', status: 'creating' })]);
      const wrapper = mount(AdminWorldsView, {
        global: { stubs: { RouterLink: RouterLinkStub }, plugins: [createTestI18n({ adminWorlds })] },
      });
      await flushPromises();

      expect(wrapper.text()).toContain(adminWorlds.statuses.creating);
      expect(wrapper.text()).toContain(adminWorlds.creatingNote);
      expect(wrapper.find('.panel .fields').exists()).toBe(false);
      expect(wrapper.find('.panel .actions').exists()).toBe(false);

      adminListWorlds.mockResolvedValue([world({ id: 'new', name: 'Alfheim', status: 'active', seed: 99 })]);
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();

      expect(wrapper.text()).toContain(adminWorlds.statuses.active);
      expect(wrapper.text()).not.toContain(adminWorlds.creatingNote);
      expect(wrapper.find('.panel .fields').exists()).toBe(true);

      // Nothing is being created any more, so the poll has stopped.
      const calls = adminListWorlds.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(adminListWorlds.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why a world failed to be created', async () => {
    const wrapper = await mountView([
      world({ id: 'bad', name: 'Niflheim', status: 'failed', creationError: 'Seed 7 at radius 30 produced no islands.' }),
    ]);

    expect(wrapper.text()).toContain(adminWorlds.statuses.failed);
    expect(wrapper.text()).toContain('Seed 7 at radius 30 produced no islands.');
    expect(wrapper.find('.panel .fields').exists()).toBe(false);
  });

  it('lists every world with its admin-only fields', async () => {
    const wrapper = await mountView([
      world(),
      world({ id: 'world-2', name: 'Utgard', runState: 'paused', seed: 5678 }),
    ]);

    expect(wrapper.text()).toContain('Midgard');
    expect(wrapper.text()).toContain('Utgard');
    expect(wrapper.text()).toContain('2 / 500');
    // Free spawn spots, separate from player slots: expansions take them too.
    expect(wrapper.text()).toContain('7 / 40');
    expect(wrapper.text()).toContain('Paused');
    // The world's active generation seed, surfaced so an admin can tell what
    // seed produced the current map without having to regenerate it first.
    expect(wrapper.text()).toContain('1234');
    expect(wrapper.text()).toContain('5678');
  });

  async function pickRunState(wrapper: Awaited<ReturnType<typeof mountView>>, value: string) {
    await wrapper.find('.run-state select').setValue(value);
  }

  const applyButton = (wrapper: Awaited<ReturnType<typeof mountView>>) => wrapper.find('button.apply-run-state');

  it('preselects the current run state and keeps Apply disabled until the selection differs', async () => {
    const wrapper = await mountView([world({ runState: 'maintenance' })]);

    expect((wrapper.find('.run-state select').element as HTMLSelectElement).value).toBe('maintenance');
    expect(wrapper.findAll('.run-state option').map((o) => o.text())).toEqual([
      'Running',
      'Paused',
      'Maintenance',
      'Locked',
    ]);
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined();

    await pickRunState(wrapper, 'locked');
    expect(applyButton(wrapper).attributes('disabled')).toBeUndefined();

    await pickRunState(wrapper, 'maintenance');
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('says since when the world is in its run state', async () => {
    const wrapper = await mountView([
      world({ runState: 'locked', runStateSince: new Date(Date.now() - 3 * 3_600_000).toISOString() }),
    ]);

    const text = wrapper.find('.run-state-since').text();
    expect(text).toMatch(/^Locked since \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(3 h.*ago\)$/);
  });

  it('confirms, then applies the picked run state through the matching action', async () => {
    const wrapper = await mountView();
    adminSetWorldRunState.mockResolvedValue(world({ runState: 'paused' }));

    await pickRunState(wrapper, 'paused');
    await applyButton(wrapper).trigger('click');
    await flushPromises();

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(adminSetWorldRunState).toHaveBeenCalledWith('world-1', { action: 'pause', graceMinutes: undefined });
    // The dropdown follows the world's new state and Apply goes back to disabled.
    expect((wrapper.find('.run-state select').element as HTMLSelectElement).value).toBe('paused');
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it.each([
    ['maintenance', 'maintenance'],
    ['locked', 'lock'],
  ])('maps %s to the %s action', async (state, action) => {
    const wrapper = await mountView();
    adminSetWorldRunState.mockResolvedValue(world({ runState: state }));

    await pickRunState(wrapper, state);
    await applyButton(wrapper).trigger('click');
    await flushPromises();

    expect(adminSetWorldRunState).toHaveBeenCalledWith('world-1', { action, graceMinutes: undefined });
  });

  it('shows the grace minutes only when resuming a world that is not running, and sends them', async () => {
    const wrapper = await mountView([world({ runState: 'paused' })]);
    adminSetWorldRunState.mockResolvedValue(world({ runState: 'running' }));

    expect(wrapper.find('.grace').exists()).toBe(false);
    await pickRunState(wrapper, 'locked');
    expect(wrapper.find('.grace').exists()).toBe(false);

    await pickRunState(wrapper, 'running');
    await wrapper.find('.grace input').setValue('15');
    await applyButton(wrapper).trigger('click');
    await flushPromises();

    expect(adminSetWorldRunState).toHaveBeenCalledWith('world-1', { action: 'resume', graceMinutes: 15 });
  });

  it('hides the grace minutes for a running world', async () => {
    const wrapper = await mountView();
    await pickRunState(wrapper, 'running');
    expect(wrapper.find('.grace').exists()).toBe(false);
  });

  it('leaves the run state alone when the confirmation is dismissed', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const wrapper = await mountView();

    await pickRunState(wrapper, 'locked');
    await applyButton(wrapper).trigger('click');
    await flushPromises();

    expect(adminSetWorldRunState).not.toHaveBeenCalled();
  });

  // Issue #133: reseeding is destructive enough to live behind its own route,
  // where the candidate map is previewed before anything is committed — this
  // view only points at it.
  it('links each world to its own reseed page', async () => {
    const wrapper = await mountView([world(), world({ id: 'world-2', name: 'Utgard' })]);

    const links = wrapper.findAllComponents(RouterLinkStub);
    expect(links.map((link) => link.props('to'))).toEqual([
      '/admin/worlds/world-1/reseed',
      '/admin/worlds/world-2/reseed',
    ]);
    expect(links[0].text()).toContain('Reseed map');
  });

  it('creates a world and adds it to the list', async () => {
    const wrapper = await mountView([world()]);
    adminCreateWorld.mockResolvedValue(world({ id: 'world-2', name: 'Alfheim', maxPlayers: 200 }));

    await wrapper.find('.create input[type="text"]').setValue('Alfheim');
    const numbers = wrapper.findAll('.create input[type="number"]');
    await numbers[0]!.setValue('77');
    await numbers[2]!.setValue('200');
    await wrapper.find('.create').trigger('submit');
    await flushPromises();

    expect(adminCreateWorld).toHaveBeenCalledWith({
      name: 'Alfheim',
      seed: 77,
      radius: 4000,
      maxPlayers: 200,
    });
    expect(wrapper.text()).toContain('Alfheim');
  });

  it('leaves the seed out entirely when the field is blank, so the backend draws one', async () => {
    const wrapper = await mountView([]);
    adminCreateWorld.mockResolvedValue(world({ id: 'world-2', name: 'Alfheim' }));

    await wrapper.find('.create input[type="text"]').setValue('Alfheim');
    await wrapper.find('.create').trigger('submit');
    await flushPromises();

    expect(adminCreateWorld).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Alfheim', seed: undefined }),
    );
  });

  it('saves the frozen isles flag alongside the other settings', async () => {
    const wrapper = await mountView();
    adminUpdateWorldSettings.mockResolvedValue(world({ frozenIslesEnabled: true }));

    const checkbox = wrapper.find('input#frozen-world-1');
    expect((checkbox.element as HTMLInputElement).checked).toBe(false);
    await checkbox.setValue(true);

    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ frozenIslesEnabled: true }),
    );
  });

  it('saves the mountain style alongside the other settings', async () => {
    const wrapper = await mountView();
    adminUpdateWorldSettings.mockResolvedValue(world({ mountainStyle: 'peak' }));

    const select = wrapper.find('select#mountain-style-world-1');
    expect((select.element as HTMLSelectElement).value).toBe('singleTile');
    await select.setValue('peak');

    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ mountainStyle: 'peak' }),
    );
  });

  it('shows the mountain style and generation version in the world table', async () => {
    const v1 = world({ id: 'world-v1', name: 'Old', playerCount: 10, generation: { ...generationSettings(), generationVersion: 1 } });
    const v2 = world({ id: 'world-v2', name: 'New', playerCount: 10, generation: { ...generationSettings(), generationVersion: 2 } });
    const wrapper = await mountView([v1, v2]);
    const rows = wrapper.findAll('tbody tr').map((tr) => tr.findAll('td').map((td) => td.text()));
    expect(rows[0]).toContain('Single tile');
    // the version is the cell right after the mountain style
    const versionAfterStyle = (cells: string[]) => cells[cells.indexOf('Single tile') + 1];
    expect(versionAfterStyle(rows[0])).toBe('1');
    expect(versionAfterStyle(rows[1])).toBe('2');
  });

  it('shows dates as text in the UI language layout and sends them back as ISO', async () => {
    const startsAt = new Date(2026, 2, 5, 19, 30);
    const wrapper = await mountView([world({ startsAt: startsAt.toISOString() })]);
    adminUpdateWorldSettings.mockResolvedValue(world());

    const field = wrapper.find('input#starts-world-1');
    expect((field.element as HTMLInputElement).value).toBe('2026-03-05 19:30');
    expect((field.element as HTMLInputElement).placeholder).toBe('YYYY-MM-DD HH:mm');

    await wrapper.find('input#endboss-world-1').setValue('2026-04-01 08:15');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({
        startsAt: startsAt.toISOString(),
        endbossAt: new Date(2026, 3, 1, 8, 15).toISOString(),
      }),
    );
  });

  it('rewrites typed dates into the new layout when the UI language changes', async () => {
    adminListWorlds.mockResolvedValue([world({ startsAt: new Date(2026, 2, 5, 19, 30).toISOString() })]);
    const i18n = createTestI18n({ adminWorlds });
    i18n.global.setLocaleMessage('de', i18n.global.getLocaleMessage('en'));
    const wrapper = mount(AdminWorldsView, {
      global: { stubs: { RouterLink: RouterLinkStub }, plugins: [i18n] },
    });
    await flushPromises();
    await wrapper.find('input#endboss-world-1').setValue('2026-04-01 08:15');

    i18n.global.locale.value = 'de';
    await flushPromises();

    expect((wrapper.find('input#starts-world-1').element as HTMLInputElement).value).toBe('05.03.2026 19:30');
    expect((wrapper.find('input#endboss-world-1').element as HTMLInputElement).value).toBe('01.04.2026 08:15');
  });

  it('clears a date when its field is emptied', async () => {
    const wrapper = await mountView([world({ startsAt: new Date(2026, 2, 5, 19, 30).toISOString() })]);
    adminUpdateWorldSettings.mockResolvedValue(world());

    await wrapper.find('input#starts-world-1').setValue('');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith('world-1', expect.objectContaining({ startsAt: null }));
  });

  it('shows an inline error for an unreadable date and does not save', async () => {
    const wrapper = await mountView();

    await wrapper.find('input#starts-world-1').setValue('05.03.2026 19:30');
    expect(wrapper.find('.datetime-error').text()).toContain('YYYY-MM-DD HH:mm');

    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).not.toHaveBeenCalled();
    expect(wrapper.find('.panel .error').exists()).toBe(true);
  });

  it('shows the snow dates only while Snow is picked, and saves the landscape with them', async () => {
    const wrapper = await mountView();
    adminUpdateWorldSettings.mockResolvedValue(world());

    expect(wrapper.find('input#asset-pack-from-world-1').exists()).toBe(false);
    await wrapper.find('select#asset-pack-world-1').setValue('snow');
    expect(wrapper.text()).toContain(adminWorlds.fields.assetPackFromHint);
    await wrapper.find('input#asset-pack-from-world-1').setValue('2026-12-01 00:00');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ assetPack: 'snow', assetPackFrom: new Date(2026, 11, 1).toISOString(), assetPackUntil: null }),
    );
  });

  it('sends no snow dates for the standard landscape', async () => {
    const wrapper = await mountView([
      world({ assetPack: 'snow', assetPackFrom: '2026-12-01T00:00:00Z', assetPackUntil: '2027-01-07T00:00:00Z' }),
    ]);
    adminUpdateWorldSettings.mockResolvedValue(world());

    await wrapper.find('select#asset-pack-world-1').setValue('default');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ assetPack: 'default', assetPackFrom: null, assetPackUntil: null }),
    );
  });

  it('does not save an unreadable snow date', async () => {
    const wrapper = await mountView([world({ assetPack: 'snow' })]);

    await wrapper.find('input#asset-pack-until-world-1').setValue('soon');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).not.toHaveBeenCalled();
    expect(wrapper.find('.panel .error').exists()).toBe(true);
  });

  it('shows in the world table what landscape each world has now', async () => {
    const past = '2000-01-01T00:00:00.000Z';
    const future = '2999-01-01T00:00:00.000Z';
    const date = (iso: string) => formatDateTime(iso, 'en');
    const wrapper = await mountView([
      world({ id: 'w1' }),
      world({ id: 'w2', assetPack: 'snow' }),
      world({ id: 'w3', assetPack: 'snow', assetPackFrom: future }),
      world({ id: 'w4', assetPack: 'snow', assetPackFrom: past, assetPackUntil: future }),
      world({ id: 'w5', assetPack: 'snow', assetPackUntil: past }),
    ]);

    const column = wrapper.findAll('thead th').findIndex((th) => th.text() === adminWorlds.columns.assetPack);
    expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td')[column].text())).toEqual([
      'Standard',
      'Snow',
      `Snow from ${date(future)}`,
      `Snow until ${date(future)}`,
      'Standard',
    ]);
  });

  it('edits the world name and the hidden flag alongside the other settings', async () => {
    const wrapper = await mountView();
    adminUpdateWorldSettings.mockResolvedValue(world({ name: 'Asgard', hidden: true }));

    // The name is the first field of the panel.
    expect(wrapper.find('.panel .fields input').attributes('id')).toBe('name-world-1');
    const name = wrapper.find('input#name-world-1');
    expect((name.element as HTMLInputElement).value).toBe('Midgard');
    await name.setValue('  Asgard  ');
    await wrapper.find('input#hidden-world-1').setValue(true);

    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ name: 'Asgard', hidden: true }),
    );
  });

  it('sends the renown-follows-speed flag from the panel checkbox', async () => {
    const wrapper = await mountView();
    adminUpdateWorldSettings.mockResolvedValue(world({ renownFollowsSpeed: true }));

    const box = wrapper.find('input#renown-speed-world-1');
    expect((box.element as HTMLInputElement).checked).toBe(false);
    await box.setValue(true);
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ renownFollowsSpeed: true }),
    );
  });

  it('shows the renown-follows-speed flag as a column of the overview table', async () => {
    const wrapper = await mountView([
      world(),
      world({ id: 'world-2', name: 'Utgard', renownFollowsSpeed: true }),
    ]);

    const col = wrapper.findAll('thead th').map((th) => th.text()).indexOf('Renown follows speed');
    expect(col).toBeGreaterThan(-1);

    const [off, on] = wrapper.findAll('tbody tr').map((tr) => tr.findAll('td').map((td) => td.text()));
    expect(off[col]).toBe('No');
    expect(on[col]).toBe('Yes');
  });

  it('refuses a panel name shorter than three characters without calling the API', async () => {
    const wrapper = await mountView();

    await wrapper.find('input#name-world-1').setValue(' ab ');
    await wrapper.find('.actions button').trigger('click');
    await flushPromises();

    expect(adminUpdateWorldSettings).not.toHaveBeenCalled();
    expect(wrapper.find('.panel .error').text()).toContain('at least three characters');
  });

  it('shows the hidden flag as a column of the overview table', async () => {
    const wrapper = await mountView([
      world(),
      world({ id: 'world-2', name: 'Utgard', hidden: true }),
    ]);

    const headers = wrapper.findAll('thead th').map((th) => th.text());
    const hiddenCol = headers.indexOf('Hidden');
    expect(hiddenCol).toBeGreaterThan(-1);

    const [visible, hidden] = wrapper.findAll('tbody tr').map((tr) => tr.findAll('td').map((td) => td.text()));
    expect(visible[hiddenCol]).toBe('No');
    expect(hidden[hiddenCol]).toBe('Yes');
  });

  it('refuses a name too short to be a world name without calling the API', async () => {
    const wrapper = await mountView([]);

    await wrapper.find('.create input[type="text"]').setValue('ab');
    await wrapper.find('.create').trigger('submit');
    await flushPromises();

    expect(adminCreateWorld).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('at least three characters');
  });

  describe('starting the midgame', () => {
    const islands = [
      { id: 'i-settled', index: 0, name: 'Hvalsey', q: 0, r: 0, free: false, freeLandShare: 0.6 },
      { id: 'i-small', index: 1, name: 'Skarn', q: 10, r: 0, free: true, freeLandShare: 1 },
      { id: 'i-big', index: 2, name: 'Vik', q: 20, r: 0, free: true, freeLandShare: 1 },
    ];
    const suggestion = {
      freeIslands: 480,
      expectedPlayers: 1000,
      copiesByIslands: 10,
      copiesByPlayers: 5,
      recommendedCopies: 5,
      minCopies: 2,
      defaultBifrostWakeIntervalHours: 12,
      defaultBifrostLeadTimeHours: 48,
      islands,
    };

    function field(testId: string): HTMLInputElement {
      return document.body.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    }

    async function setField(testId: string, value: string) {
      const input = field(testId);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new Event('change'));
      await flushPromises();
    }

    // The dialog teleports into the document body, so a wizard left mounted by one test would answer the next one's queries.
    const mounted: { unmount: () => void }[] = [];
    afterEach(() => {
      mounted.splice(0).forEach((w) => w.unmount());
    });

    async function openWizard(overrides: Partial<AdminWorldResponse> = {}) {
      adminGetRuneSettingsSuggestion.mockResolvedValue(suggestion);
      getTerrainChunks.mockResolvedValue([]);
      getWorld.mockResolvedValue({ seed: 1234, generation: DEFAULT_GENERATION, mountainStyle: 'singleTile' });
      const wrapper = await mountView([world(overrides)]);
      mounted.push(wrapper);
      await wrapper.find('button.start-midgame').trigger('click');
      await flushPromises();
      return wrapper;
    }

    it('shows the midgame column as none, scheduled and started and hides the button once started', async () => {
      const none = await mountView([world()]);
      expect(none.find('button.start-midgame').exists()).toBe(true);

      const scheduled = await mountView([world({ midgameAt: '2026-06-01T00:00:00Z' })]);
      expect(scheduled.find('tbody').text()).toContain(adminWorlds.midgameStatus.scheduled);

      const started = await mountView([world({ midgameAt: '2026-06-01T00:00:00Z', midgameStartedAt: '2026-06-01T00:00:10Z' })]);
      expect(started.find('tbody').text()).toContain(adminWorlds.midgameStatus.started);
      expect(started.find('button.start-midgame').exists()).toBe(false);
    });

    it('prefills copies, pacing and the instant and starts the midgame with them in one request', async () => {
      const wrapper = await openWizard();

      expect(adminGetRuneSettingsSuggestion).toHaveBeenCalledWith('world-1', 500);
      expect(document.body.querySelector('[data-testid="wizard-suggestion"]')!.textContent).toContain('Free islands: 480');
      expect(field('wizard-copies').value).toBe('5');
      expect(field('wizard-wake-interval').value).toBe('12');
      expect(field('wizard-lead-time').value).toBe('48');
      expect(field('wizard-start-at').value).not.toBe('');

      adminUpdateWorldSettings.mockResolvedValue(world({ runeCopies: 5, midgameAt: '2026-06-01T00:00:00Z' }));
      document.body.querySelector('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();

      const body = adminUpdateWorldSettings.mock.calls[0]![1];
      expect(body).toMatchObject({ runeCopies: 5, bifrostWakeIntervalHours: 12, bifrostLeadTimeHours: 48 });
      expect(Math.abs(new Date(body.midgameAt as string).getTime() - Date.now())).toBeLessThan(120_000);
      expect(body).not.toHaveProperty('status');
      expect(wrapper.find('tbody').text()).toContain(adminWorlds.midgameStatus.scheduled);
    });

    it('draws the map from the world seed and its islands and lists free islands before settled ones', async () => {
      await openWizard();

      const canvas = document.body.querySelector('[data-testid="midgame-map"] .map-container');
      expect(canvas).not.toBeNull();
      expect(getTerrainChunks).toHaveBeenCalledWith('world-1');
      expect(getWorld).toHaveBeenCalledWith('world-1');
      const rows = [...document.body.querySelectorAll('[data-testid="midgame-island"]')];
      expect(rows.map((r) => r.querySelector('.name')!.textContent)).toEqual(['Skarn', 'Vik', 'Hvalsey']);
      expect(rows.map((r) => r.getAttribute('data-free'))).toEqual(['true', 'true', 'false']);

      (rows[2] as HTMLElement).click();
      expect(panTo).toHaveBeenCalledWith({ q: 0, r: 0 });
    });

    it('reloads the suggestion for a new expected player count and follows it until the copies are edited', async () => {
      await openWizard();
      adminGetRuneSettingsSuggestion.mockResolvedValue({ ...suggestion, expectedPlayers: 2000, copiesByPlayers: 10, recommendedCopies: 10 });

      await setField('wizard-expected-players', '2000');
      expect(adminGetRuneSettingsSuggestion).toHaveBeenLastCalledWith('world-1', 2000);
      expect(field('wizard-copies').value).toBe('10');

      await setField('wizard-copies', '7');
      adminGetRuneSettingsSuggestion.mockResolvedValue({ ...suggestion, recommendedCopies: 3 });
      await setField('wizard-expected-players', '700');
      expect(field('wizard-copies').value).toBe('7');
    });

    it('refuses copies below the minimum, bad hours and a bad instant without calling the API', async () => {
      await openWizard();

      await setField('wizard-copies', '1');
      document.body.querySelector('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();
      expect(document.body.querySelector('p.error')!.textContent).toContain('at least 2 copies');

      await setField('wizard-copies', '3');
      await setField('wizard-lead-time', '0');
      document.body.querySelector('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();
      expect(document.body.querySelector('p.error')!.textContent).toContain('greater than 0');

      await setField('wizard-lead-time', '48');
      await setField('wizard-start-at', 'tomorrow');
      document.body.querySelector('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();
      expect(document.body.querySelector('p.error')!.textContent).toContain('valid date');

      expect(adminUpdateWorldSettings).not.toHaveBeenCalled();
    });

    it('starts from the stored settings of a world whose midgame is only scheduled', async () => {
      await openWizard({ runeCopies: 3, bifrostWakeIntervalHours: 6, bifrostLeadTimeHours: 24, midgameAt: '2026-06-01T12:00:00Z' });

      expect(field('wizard-copies').value).toBe('3');
      expect(field('wizard-wake-interval').value).toBe('6');
      expect(field('wizard-lead-time').value).toBe('24');
    });

    it('shows the API refusal in the wizard', async () => {
      await openWizard();
      adminUpdateWorldSettings.mockRejectedValue(new ApiError(400, { title: 'Bad Request', detail: 'The midgame has started.' } as never));

      document.body.querySelector('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();

      expect(document.body.querySelector('p.error')!.textContent).toContain('The midgame has started.');
    });
  });
});
