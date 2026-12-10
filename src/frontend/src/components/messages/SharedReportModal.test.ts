// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SharedReportModal from './SharedReportModal.vue';
import { ApiError } from '../../api/client';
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

async function mountModal(query: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push(`/settlement?${query}`);
  const wrapper = mount(SharedReportModal, {
    global: { plugins: [createPinia(), router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, profile: enProfile })], stubs: { teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

describe('SharedReportModal', () => {
  it('loads the attachment of the conversation named in the URL and draws it with the report detail', async () => {
    getConversationAttachment.mockResolvedValue({ kind: 'trade', report: trade });
    const wrapper = await mountModal('sharedReport=c-1~att-1');
    expect(getConversationAttachment).toHaveBeenCalledWith('c-1', 'att-1');
    expect(wrapper.text()).toContain('Shared report');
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
});
