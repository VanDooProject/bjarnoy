// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SharedReportModal from './SharedReportModal.vue';
import { ApiError } from '../../api/client';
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

async function mountModal(query: string, worldId = 'w-1') {
  const pinia = createPinia();
  setActivePinia(pinia);
  useWorldStore().worldId = worldId;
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
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', report: trade });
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
    getConversationAttachment.mockResolvedValue({ kind: 'trade', worldId: 'w-1', report: trade });
    const wrapper = await mountModal('sharedReport=c-1~att-1');
    await wrapper.get('.close-button').trigger('click');
    await flushPromises();
    expect(wrapper.router.currentRoute.value.fullPath).toBe('/settlement?messages=c-1');
  });

  it('draws locations as links on the viewer\'s own world and as plain text for a report from another world', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'camp', worldId: 'w-1', report: camp });
    const same = await mountModal('sharedReport=c-1~att-1', 'w-1');
    expect(same.find('[data-testid="report-location-link"]').exists()).toBe(true);
    expect(same.find('[data-testid="report-location-plain"]').exists()).toBe(false);

    getConversationAttachment.mockResolvedValue({ kind: 'camp', worldId: 'w-2', report: camp });
    const other = await mountModal('sharedReport=c-1~att-1', 'w-1');
    expect(other.find('[data-testid="report-location-link"]').exists()).toBe(false);
    expect(other.get('[data-testid="report-location-plain"]').text()).toBe('(4, 7)');
  });
});
