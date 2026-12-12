// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ShareToPicker from './ShareToPicker.vue';
import NestedDialog from '../modal/NestedDialog.vue';
import type { CampReportResponse } from '../../api/types';
import { ApiError } from '../../api/client';
import type { InboxItem } from '../../lib/units/inbox';
import { useMessagesStore } from '../../stores/messages';
import { useWorldStore } from '../../stores/world';
import { conversationItem, reportSummary } from '../../test/messagesFixtures';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enReports from '../../i18n/locales/en/reports.json';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';
import enCommon from '../../i18n/locales/en/common.json';

const { sendConversationMessage, previewSharedReports, listConversations, getConversationsUnreadCount } = vi.hoisted(() => ({
  sendConversationMessage: vi.fn(),
  previewSharedReports: vi.fn(),
  listConversations: vi.fn(),
  getConversationsUnreadCount: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { sendConversationMessage, previewSharedReports, listConversations, getConversationsUnreadCount } };
});

function campItem(n: number): InboxItem {
  const report: CampReportResponse = {
    id: `camp-${n}`,
    kind: 'hunt',
    occurredAt: new Date(Date.UTC(2026, 0, 10, 12, n)).toISOString(),
    camp: { q: n, r: 2, family: 'wolfden', effectiveLevel: 1 },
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
  return { kind: 'camp', report } as InboxItem;
}

async function mountPicker(items: InboxItem[]) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  const wrapper = mount(ShareToPicker, {
    props: { items },
    global: { plugins: [router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, common: enCommon, catalogue: enCatalogue })], stubs: { teleport: true } },
  });
  return { wrapper, router };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  listConversations.mockResolvedValue({ items: [], page: 1, pageSize: 20 });
  // The server builds the cards; the preview shows what it answers, one per report in order.
  previewSharedReports.mockImplementation((reports: unknown[]) => Promise.resolve(reports.map((_, i) => reportSummary({ attachmentId: `p${i}` }))));
  getConversationsUnreadCount.mockResolvedValue({ unread: 0 });
  useWorldStore().worldId = 'w-1';
  const store = useMessagesStore();
  store.items = [conversationItem('guild-1', 0, { kind: 'guild' }), conversationItem('direct-1')];
  store.loaded = true;
});

describe('ShareToPicker', () => {
  it('previews what will be sent as the server builds it: one report as a rich card, several as one collapsed group that expands', async () => {
    const one = await mountPicker([campItem(1)]);
    await flushPromises();
    expect(previewSharedReports).toHaveBeenCalledWith([{ worldId: 'w-1', kind: 'camp', reportId: 'camp-1' }]);
    expect(one.wrapper.findAll('[data-testid="report-card"]')).toHaveLength(1);
    expect(one.wrapper.find('[data-testid="report-card-open"]').exists()).toBe(false);

    const many = await mountPicker([campItem(1), campItem(2), campItem(3)]);
    await flushPromises();
    expect(many.wrapper.text()).toContain('3 reports');
    expect(many.wrapper.findAll('[data-testid="report-card"]')).toHaveLength(0);
    await many.wrapper.get('[data-testid="report-group-toggle"]').trigger('click');
    expect(many.wrapper.findAll('[data-testid="report-card"]')).toHaveLength(3);
    expect(many.wrapper.find('[data-testid="report-card-open"]').exists()).toBe(false);
  });

  it('says when the preview cannot be loaded and retries', async () => {
    previewSharedReports.mockRejectedValueOnce(new Error('offline'));
    const { wrapper } = await mountPicker([campItem(1)]);
    await flushPromises();
    expect(wrapper.text()).toContain('Could not load the preview.');
    await wrapper.get('[data-testid="share-preview-retry"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-testid="report-card"]')).toHaveLength(1);
  });

  it('cannot send before a chat is picked, then sends the reports and the note to it and opens that chat', async () => {
    sendConversationMessage.mockResolvedValue({});
    const { wrapper, router } = await mountPicker([campItem(1), campItem(2)]);
    expect(wrapper.get('[data-testid="share-send"]').attributes('disabled')).toBeDefined();
    await wrapper.findAll('[data-testid="conversation-row"]')[1]!.trigger('click');
    await wrapper.get('[data-testid="share-note"]').setValue('Two hunts.');
    await wrapper.get('[data-testid="share-send"]').trigger('click');
    await flushPromises();
    expect(sendConversationMessage).toHaveBeenCalledWith('direct-1', {
      body: 'Two hunts.',
      reports: [
        { worldId: 'w-1', kind: 'camp', reportId: 'camp-1' },
        { worldId: 'w-1', kind: 'camp', reportId: 'camp-2' },
      ],
    });
    // The dialog fades out and is then gone: the owner is told with `close` only then.
    expect(wrapper.find('[data-testid="share-picker"]').exists()).toBe(false);
    wrapper.findComponent(NestedDialog).vm.$emit('closed');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=direct-1');
  });

  it('sends without a note as reports only, and shows the backend error without closing', async () => {
    sendConversationMessage.mockRejectedValue(new ApiError(400, { title: 'You can only share reports you are a party to.' }));
    const { wrapper } = await mountPicker([campItem(1)]);
    await wrapper.findAll('[data-testid="conversation-row"]')[0]!.trigger('click');
    await wrapper.get('[data-testid="share-send"]').trigger('click');
    await flushPromises();
    expect(sendConversationMessage).toHaveBeenCalledWith('guild-1', { body: undefined, reports: [{ worldId: 'w-1', kind: 'camp', reportId: 'camp-1' }] });
    // Worded by the UI, never the server's text.
    expect(wrapper.get('[data-testid="share-error"]').text()).toBe('Could not share the reports.');
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('asks to pick a chat when Enter is pressed in the note field before one is', async () => {
    const { wrapper } = await mountPicker([campItem(1)]);
    await wrapper.get('[data-testid="share-note"]').trigger('keydown.enter');
    expect(wrapper.get('[data-testid="share-error"]').text()).toBe('Pick a conversation to share to.');
    expect(sendConversationMessage).not.toHaveBeenCalled();
  });

  it('lists more chats on request, the same older pages the Messages window pages in', async () => {
    const store = useMessagesStore();
    store.hasMore = true;
    listConversations.mockResolvedValue({ items: [conversationItem('older')], page: 2, pageSize: 20 });
    const { wrapper } = await mountPicker([campItem(1)]);
    await wrapper.get('[data-testid="share-load-more"]').trigger('click');
    await flushPromises();
    expect(listConversations).toHaveBeenLastCalledWith({ page: 2, pageSize: 20 });
    expect(wrapper.findAll('[data-testid="conversation-row"]').map((r) => r.text()).join(' ')).toContain('user-older');
  });

  it('closes on Escape without the key reaching the window below, and takes focus into the dialog', async () => {
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
    await router.push('/settlement');
    const wrapper = mount(ShareToPicker, {
      props: { items: [campItem(1)] },
      attachTo: document.body,
      global: { plugins: [router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, common: enCommon, catalogue: enCatalogue })], stubs: { teleport: true } },
    });
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').attributes('aria-modal')).toBe('true');
    expect(wrapper.get('[role="dialog"]').element.contains(document.activeElement)).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-testid="share-picker"]').exists()).toBe(false);
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outer);
    wrapper.unmount();
  });
});
