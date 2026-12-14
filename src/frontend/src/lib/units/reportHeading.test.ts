// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n';
import { outcomeLabel } from './battleReports';
import { fieldBattleOutcomeLabel } from './fieldBattleReports';
import { headingInputOf, type InboxItem } from './inbox';
import { headingInputOfSummary, reportHeading } from './reportHeading';

// A row of the Reports list and the card of the same report shared in a chat must read the same: both come from the report's heading.
function pair(item: InboxItem, summary: { kind: string; outcome: string | null; mission: string | null }) {
  return [reportHeading(headingInputOf(item)), reportHeading(headingInputOfSummary(summary))] as const;
}

describe('report heading', () => {
  it('reads the same for a report in the inbox and its shared card, for every kind', () => {
    i18n.global.locale.value = 'en';
    const cases: [InboxItem, { kind: string; outcome: string | null; mission: string | null }, string][] = [
      [{ kind: 'battle', report: { winner: 'attacker', viewerSide: 'attacker', mission: 'raid' } } as unknown as InboxItem, { kind: 'battle', outcome: 'victory', mission: 'raid' }, 'Victory · Raid'],
      [{ kind: 'battle', report: { winner: 'defender', viewerSide: 'attacker', mission: 'attack' } } as unknown as InboxItem, { kind: 'battle', outcome: 'defeat', mission: 'attack' }, 'Defeat · Attack'],
      [{ kind: 'field', report: { winner: 'tie', viewerSide: 'sidea' } } as unknown as InboxItem, { kind: 'field', outcome: 'tie', mission: null }, 'Tied · Field battle'],
      [{ kind: 'camp', report: { winner: 'army', kind: 'tower' } } as unknown as InboxItem, { kind: 'camp', outcome: 'victory', mission: 'tower' }, 'Won · Tower attack'],
      [{ kind: 'army', report: { kind: 'fleetstuck' } } as unknown as InboxItem, { kind: 'army', outcome: 'other', mission: 'fleetstuck' }, 'Fleet stuck · Armies'],
      [{ kind: 'trade', report: { guildTrade: true } } as unknown as InboxItem, { kind: 'trade', outcome: 'other', mission: 'guildtrade' }, 'Guild trade'],
    ];
    for (const [item, summary, title] of cases) {
      const [row, card] = pair(item, summary);
      expect(row.title).toBe(title);
      expect(card).toEqual(row);
    }
  });

  it('gives ties and trades their own tone', () => {
    expect(reportHeading({ kind: 'field', outcome: 'tie', mission: null }).tone).toBe('tie');
    expect(reportHeading({ kind: 'trade', outcome: null, mission: 'trade' }).tone).toBe('trade');
  });

  it('is the one place the outcome words come from: the cards\' own helpers return the same words', () => {
    i18n.global.locale.value = 'en';
    expect(outcomeLabel({ winner: 'attacker' }, 'attacker')).toBe(reportHeading({ kind: 'battle', outcome: 'win', mission: 'attack' }).outcomeWord);
    expect(outcomeLabel({ winner: 'defender' }, 'attacker')).toBe(reportHeading({ kind: 'battle', outcome: 'loss', mission: 'attack' }).outcomeWord);
    expect(fieldBattleOutcomeLabel({ winner: 'tie' }, 'sidea')).toBe(reportHeading({ kind: 'field', outcome: 'tie', mission: null }).outcomeWord);
    expect(fieldBattleOutcomeLabel({ winner: 'sideb' }, 'sidea')).toBe(reportHeading({ kind: 'field', outcome: 'loss', mission: null }).outcomeWord);
  });
});
