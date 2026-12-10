// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { describe, expect, it } from 'vitest';
import ReportCard from './ReportCard.vue';
import ReportCardGroup from './ReportCardGroup.vue';
import MessageBubble from './MessageBubble.vue';
import { chatMessage, reportSummary } from '../../test/messagesFixtures';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enReports from '../../i18n/locales/en/reports.json';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';

async function mountWith(component: object, props: Record<string, unknown>) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  const wrapper = mount(component as never, {
    props: props as never,
    global: { plugins: [router, createTestI18n({ messages: enMessages, reports: enReports, hud: enHud, catalogue: enCatalogue })] },
  });
  return { wrapper, router };
}

describe('ReportCard', () => {
  it('shows outcome and mission, the route and time, the troops sent and lost, and the loot', async () => {
    const { wrapper } = await mountWith(ReportCard, { summary: reportSummary(), conversationId: 'c-1' });
    expect(wrapper.get('[data-testid="report-card-title"]').text()).toBe('Victory · Raid');
    expect(wrapper.get('[data-testid="report-card-where"]').text()).toContain('Ravnsborg → Skarvnes');
    expect(wrapper.get('[data-testid="report-card-troops"]').text()).toMatch(/axemen\s*60\s*4/i);
    // The column heads are the battle report's own words.
    expect(wrapper.get('[data-testid="report-card-troops"]').text()).toContain('Sent');
    expect(wrapper.get('[data-testid="report-card-loot"]').text()).toBe('Loot: 420 Wood, 180 Food');
    expect(wrapper.classes()).toContain('tone-win');
  });

  it('is tinted for a defeat, says "Loot: none" with no loot and leaves the troop table out when the report has none', async () => {
    const { wrapper } = await mountWith(ReportCard, {
      summary: reportSummary({ outcome: 'defeat', mission: 'attack', loot: { wood: 0, stone: 0, food: 0, iron: 0 }, troops: null }),
      conversationId: 'c-1',
    });
    expect(wrapper.get('[data-testid="report-card-title"]').text()).toBe('Defeat · Attack');
    expect(wrapper.classes()).toContain('tone-loss');
    expect(wrapper.get('[data-testid="report-card-loot"]').text()).toBe('Loot: none');
    expect(wrapper.find('[data-testid="report-card-troops"]').exists()).toBe(false);
  });

  it('words every kind like the Reports list does (one heading helper) and tints trades and ties too', async () => {
    const cases: [Partial<ReturnType<typeof reportSummary>>, string, string][] = [
      [{ kind: 'camp', outcome: 'victory', mission: 'hunt' }, 'Won · Hunt', 'tone-win'],
      [{ kind: 'camp', outcome: 'defeat', mission: 'ambush' }, 'Lost · Ambush', 'tone-loss'],
      [{ kind: 'field', outcome: 'tie', mission: null }, 'Tied · Field battle', 'tone-tie'],
      [{ kind: 'field', outcome: 'victory', mission: null }, 'Won · Field battle', 'tone-win'],
      [{ kind: 'army', outcome: 'other', mission: 'stuck', loot: null, route: null }, 'Army stuck · Armies', 'tone-tie'],
      [{ kind: 'army', outcome: 'other', mission: 'starved', loot: null, route: null }, 'Army starved · Armies', 'tone-loss'],
      [{ kind: 'trade', outcome: 'other', mission: 'guildtrade', loot: null, troops: null }, 'Guild trade', 'tone-trade'],
      [{ kind: 'trade', outcome: 'other', mission: 'trade', loot: null, troops: null }, 'Trade', 'tone-trade'],
    ];
    for (const [over, title, tone] of cases) {
      const { wrapper } = await mountWith(ReportCard, { summary: reportSummary(over), conversationId: 'c-1' });
      expect(wrapper.get('[data-testid="report-card-title"]').text()).toBe(title);
      expect(wrapper.classes()).toContain(tone);
    }
  });

  it('shows no loot line when the kind has none', async () => {
    const { wrapper } = await mountWith(ReportCard, { summary: reportSummary({ kind: 'army', outcome: 'other', mission: 'stuck', loot: null, route: null }), conversationId: 'c-1' });
    expect(wrapper.find('[data-testid="report-card-loot"]').exists()).toBe(false);
  });

  it('opens the shared report window for its conversation and attachment', async () => {
    const { wrapper, router } = await mountWith(ReportCard, { summary: reportSummary({ attachmentId: 'att-9' }), conversationId: 'c-7' });
    await wrapper.get('[data-testid="report-card-open"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/settlement?sharedReport=c-7~att-9');
  });
});

describe('ReportCardGroup', () => {
  const summaries = [
    reportSummary({ attachmentId: 'a1', outcome: 'victory' }),
    reportSummary({ attachmentId: 'a2', outcome: 'defeat', kind: 'field', mission: null }),
    reportSummary({ attachmentId: 'a3', outcome: 'victory' }),
  ];

  it('is collapsed with stacked kind icons, the count and the victories and defeats, and expands to the cards in place', async () => {
    const { wrapper } = await mountWith(ReportCardGroup, { summaries, conversationId: 'c-1' });
    expect(wrapper.text()).toContain('3 reports');
    expect(wrapper.text()).toContain('2 victories, 1 defeat');
    // Only battles and field battles count as victories and defeats; the camp report below is just one of the reports.
    expect(wrapper.findAll('.tile')).toHaveLength(2);
    expect(wrapper.findAll('[data-testid="report-card"]')).toHaveLength(0);
    await wrapper.get('[data-testid="report-group-toggle"]').trigger('click');
    expect(wrapper.get('[data-testid="report-group-toggle"]').attributes('aria-expanded')).toBe('true');
    expect(wrapper.findAll('[data-testid="report-card"]')).toHaveLength(3);
    await wrapper.get('[data-testid="report-group-toggle"]').trigger('click');
    expect(wrapper.findAll('[data-testid="report-card"]')).toHaveLength(0);
  });
});

describe('MessageBubble with reports', () => {
  it('draws one report as a card and several as one collapsed group, with the note below', async () => {
    const one = await mountWith(MessageBubble, { message: chatMessage({ body: 'Look.', attachments: [reportSummary()] }), mine: false });
    expect(one.wrapper.findAll('[data-testid="report-card"]')).toHaveLength(1);
    expect(one.wrapper.find('[data-testid="report-group"]').exists()).toBe(false);
    expect(one.wrapper.get('.body').text()).toBe('Look.');

    const many = await mountWith(MessageBubble, { message: chatMessage({ body: '', attachments: [reportSummary({ attachmentId: 'a' }), reportSummary({ attachmentId: 'b' })] }), mine: true });
    expect(many.wrapper.findAll('[data-testid="report-group"]')).toHaveLength(1);
    expect(many.wrapper.findAll('[data-testid="report-card"]')).toHaveLength(0);
    expect(many.wrapper.find('.body').exists()).toBe(false);
  });
});
