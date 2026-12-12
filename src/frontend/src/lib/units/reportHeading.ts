import { i18n } from '../../i18n';
import { battleOutcomeWord, campOutcomeWord, fieldOutcomeWord, missionWord as battleMissionWord } from './outcomeWords';
import { toneOf, type InboxTone, type ReportHeadingInput } from './inbox';

/**
 * What a report is called, in one place: "Victory · Raid", "Won · Hunt", "Tied · Field battle", "Stuck · Armies", "Guild trade".
 * The Reports lists (composables/useInboxRows.ts) and the cards of reports shared in a chat (components/messages/ReportCard.vue)
 * both read it, so a report is worded the same wherever it shows up.
 */
export interface ReportHeading {
  /** "Victory", "Won", "Stuck"; null where the kind has none (a trade). */
  outcomeWord: string | null;
  /** "Raid", "Hunt", "Field battle", "Armies", "Guild trade". */
  missionWord: string;
  /** "Victory · Raid", or just the mission word without an outcome. */
  title: string;
  tone: InboxTone;
}

const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {}) as string;

export function reportHeading(input: ReportHeadingInput): ReportHeading {
  const { kind, outcome, mission } = input;
  let outcomeWord: string | null = null;
  let missionWord: string;
  switch (kind) {
    case 'battle':
      outcomeWord = outcome === 'win' || outcome === 'loss' ? battleOutcomeWord(outcome === 'win') : null;
      missionWord = battleMissionWord(mission ?? 'attack');
      break;
    case 'field':
      outcomeWord = outcome === null ? null : fieldOutcomeWord(outcome);
      missionWord = t('hud.fieldBattleReport.title');
      break;
    case 'camp':
      outcomeWord = campOutcomeWord(outcome === 'win');
      missionWord = t(`hud.campReport.kind.${mission ?? 'hunt'}`);
      break;
    case 'army':
      outcomeWord = t(`reports.army.kind.${mission ?? 'stuck'}`);
      missionWord = t('reports.tabs.army');
      break;
    case 'trade':
      missionWord = mission === 'guildtrade' ? t('reports.trade.guildTrade') : t('reports.trade.trade');
      break;
  }
  const title = outcomeWord === null ? missionWord : t('reports.row.title', { outcome: outcomeWord, mission: missionWord });
  return { outcomeWord, missionWord, title, tone: toneOf(input) };
}

/** The heading input of a shared report's card summary (the server's `ReportAttachmentSummary`). */
export function headingInputOfSummary(summary: { kind: string; outcome: string | null; mission: string | null }): ReportHeadingInput {
  return {
    kind: summary.kind as ReportHeadingInput['kind'],
    outcome: summary.outcome === 'victory' ? 'win' : summary.outcome === 'defeat' ? 'loss' : summary.outcome === 'tie' ? 'tie' : null,
    mission: summary.mission,
  };
}
