// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, createWebHistory } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SharedReportModal from './SharedReportModal.vue';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import { useWorldStore } from '../../stores/world';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enReports from '../../i18n/locales/en/reports.json';
import enHud from '../../i18n/locales/en/hud.json';
import enProfile from '../../i18n/locales/en/profile.json';

const { getConversationAttachment } = vi.hoisted(() => ({ getConversationAttachment: vi.fn() }));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { getConversationAttachment } };
});

const camp = {
  id: 'camp-1',
  kind: 'hunt',
  occurredAt: '2026-01-10T12:00:00Z',
  camp: { q: 4, r: 7, family: 'wolfden', effectiveLevel: 1 },
  settlementId: 's1',
  armyId: 'a1',
  winner: 'army',
  armyPower: 300,
  campPower: 195,
  armyVolleyPower: 0,
  units: [],
  beasts: [],
  loot: { wood: 0, stone: 0, food: 0, iron: 0 },
  campCleared: true,
  tower: null,
  towerBurned: false,
  read: true,
};

const field = {
  id: 'f1',
  occurredAt: '2026-01-10T12:00:00Z',
  hex: { q: 3, r: 4 },
  sideASettlementId: 's1',
  sideBSettlementId: 's2',
  winner: 'sidea',
  sideAPower: 100,
  sideBPower: 50,
  sideAWasDefending: false,
  sideBWasDefending: true,
  sideAVolleyPower: 0,
  sideBVolleyPower: 0,
  lines: [],
  lootTaken: { wood: 0, stone: 0, food: 0, iron: 0 },
  viewerSide: 'sidea',
  read: true,
};

const trade = {
  id: 't1',
  offerId: 'o1',
  completedAt: '2026-01-10T12:00:00Z',
  posterSettlementId: 's1',
  acceptorSettlementId: 's2',
  offeredResource: 'wood',
  offeredAmount: 100,
  requestedResource: 'iron',
  requestedAmount: 20,
  travelHours: 1.5,
  guildTrade: false,
  viewerSide: 'poster',
  read: true,
};

async function mountModal(query: string, worldId = 'w-1', viewerId = 'viewer') {
  const pinia = createPinia();
  setActivePinia(pinia);
  useWorldStore().worldId = worldId;
  useAuthStore().user = { id: viewerId, userName: 'viewer', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push(`/settlement?${query}`);
  const wrapper = mount(SharedReportModal, {
    global: { plugins: [pinia, router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, profile: enProfile })], stubs: { teleport: true } },
  });
  await flushPromises();
  return Object.assign(wrapper, { router });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

describe('SharedReportModal', () => {
  it('loads the attachment of the conversation named in the URL and draws it with the report detail', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: trade });
    const wrapper = await mountModal('sharedReport=c-1~att-1');
    expect(getConversationAttachment).toHaveBeenCalledWith('c-1', 'att-1');
    expect(wrapper.text()).toContain('Reports');
    expect(wrapper.text()).toContain('Shared report');
    // Resources by their names, not their keys.
    expect(wrapper.text()).toContain('100');
    expect(wrapper.find('[data-testid="shared-report-error"]').exists()).toBe(false);
  });

  it('says the report is no longer available on a 404 and on a malformed key, without calling the API for the latter', async () => {
    getConversationAttachment.mockRejectedValue(new ApiError(404, undefined));
    expect((await mountModal('sharedReport=c-1~att-1')).get('[data-testid="shared-report-error"]').text()).toBe('This report is no longer available.');
    getConversationAttachment.mockClear();
    expect((await mountModal('sharedReport=broken')).get('[data-testid="shared-report-error"]').text()).toBe('This report is no longer available.');
    expect(getConversationAttachment).not.toHaveBeenCalled();
  });

  it('shows a load error for any other failure', async () => {
    getConversationAttachment.mockRejectedValue(new Error('boom'));
    expect((await mountModal('sharedReport=c-1~att-1')).get('[data-testid="shared-report-error"]').text()).toBe('Could not load this report.');
  });

  it('closes back to the chat the report was opened from, not to the page underneath', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: trade });
    const wrapper = await mountModal('sharedReport=c-1~att-1');
    await wrapper.get('.close-button').trigger('click');
    await flushPromises();
    expect(wrapper.router.currentRoute.value.fullPath).toBe('/settlement?messages=c-1');
  });

  it('draws locations as links on the viewer\'s own world and as plain text for a report from another world', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'camp', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: camp });
    const same = await mountModal('sharedReport=c-1~att-1', 'w-1');
    expect(same.find('[data-testid="report-location-link"]').exists()).toBe(true);
    expect(same.find('[data-testid="report-location-plain"]').exists()).toBe(false);

    getConversationAttachment.mockResolvedValue({ kind: 'camp', worldId: 'w-2', sharerUserId: 'ketil', sharerName: 'Ketil', report: camp });
    const other = await mountModal('sharedReport=c-1~att-1', 'w-1');
    expect(other.find('[data-testid="report-location-link"]').exists()).toBe(false);
    expect(other.get('[data-testid="report-location-plain"]').text()).toBe('(4, 7)');
  });

  it('reads "you" as the sharer\'s name for another player, in every kind, and keeps "you" for the sharer', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: trade });
    const other = await mountModal('sharedReport=c-1~att-1');
    expect(other.text()).toContain('Ketil gave');
    expect(other.text()).toContain('Ketil received');
    expect(other.text()).not.toContain('You gave');

    getConversationAttachment.mockResolvedValue({ kind: 'camp', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: { ...camp, kind: 'tower' } });
    const tower = await mountModal('sharedReport=c-1~att-1');
    expect(tower.text()).toContain("Ketil's units");
    expect(tower.text()).toContain("attacked Ketil's tower");
    expect(tower.text()).not.toContain('Your units');

    getConversationAttachment.mockResolvedValue({ kind: 'field', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: field });
    const fight = await mountModal('sharedReport=c-1~att-1');
    expect(fight.get('[data-testid="field-battle-you"]').text()).toBe('Ketil');

    // The sharer opening their own shared report still reads "you".
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: trade });
    const own = await mountModal('sharedReport=c-1~att-1', 'w-1', 'ketil');
    expect(own.text()).toContain('You gave');
    expect(own.text()).not.toContain('Ketil gave');
  });

  it('goes one step back to the chat when that is the entry before, instead of stacking another copy of it', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', sharerUserId: 'ketil', sharerName: 'Ketil', report: trade });
    const router = createRouter({ history: createWebHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
    await router.push('/settlement?messages=c-1');
    await router.push('/settlement?sharedReport=c-1~att-1');
    const pinia = createPinia();
    setActivePinia(pinia);
    const wrapper = mount(SharedReportModal, {
      global: { plugins: [pinia, router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, profile: enProfile })], stubs: { teleport: true } },
    });
    await flushPromises();
    await wrapper.get('.close-button').trigger('click');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=c-1');
    // It was a step back: the shared report is still ahead in the history, not a second chat entry after it.
    expect(router.options.history.state.forward).toBeTruthy();
  });
});
