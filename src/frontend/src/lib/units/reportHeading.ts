import { i18n } from '../../i18n';
import { missionLabel } from './battleReports';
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
      outcomeWord = outcome === 'win' ? t('hud.battleReport.victory') : outcome === 'loss' ? t('hud.battleReport.defeat') : null;
      missionWord = missionLabel(mission ?? 'attack');
      break;
    case 'field':
      outcomeWord =
        outcome === 'tie' ? t('hud.fieldBattleReport.tied') : outcome === 'win' ? t('hud.fieldBattleReport.won') : outcome === 'loss' ? t('hud.fieldBattleReport.lost') : null;
      missionWord = t('hud.fieldBattleReport.title');
      break;
    case 'camp':
      outcomeWord = outcome === 'win' ? t('hud.campReport.won') : t('hud.campReport.lost');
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
