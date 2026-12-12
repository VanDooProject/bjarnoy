// Issue #46 phase 3 (frontend): the shared report inbox merges two report
// kinds — battle reports (issue #40) and trade reports — into one
// newest-first list with a Kind discriminator, per the design doc's §7
// note that both are delivered to "the same per-player inbox". Kept as
// pure, dependency-free helpers (mirroring lib/units/battleReports.ts)
// rather than folded into stores/reports.ts directly, so the merge/sort/
// unread logic is unit-testable without Pinia.
import type {
  ArmyReportResponse,
  BattleReportResponse,
  CampReportResponse,
  FieldBattleReportResponse,
  TradeReportResponse,
} from '../../api/types';
import { isVictoryFor } from './battleReports';
import { isCampReportVictory } from './campReports';
import { isFieldBattleVictoryFor } from './fieldBattleReports';

// Issue #206 folds field-battle reports into the same inbox as a third kind
// — `report.id`/`.occurredAt` line up with a battle report's own shape, so
// this is a small addition on top of issue #46 phase 3's existing merge
// rather than a parallel structure.
export type InboxItem =
  | { kind: 'battle'; report: BattleReportResponse }
  | { kind: 'field'; report: FieldBattleReportResponse }
  | { kind: 'camp'; report: CampReportResponse }
  | { kind: 'army'; report: ArmyReportResponse }
  | { kind: 'trade'; report: TradeReportResponse };

export const INBOX_KINDS = ['battle', 'field', 'camp', 'army', 'trade'] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export type InboxKindFilter = 'all' | InboxKind;

/** How many of the newest reports the Reports panel (desktop) and sheet (phone) list. */
export const REPORTS_PANEL_ROWS = 5;

/** What an inbox row's icon tile, border and title are tinted by. */
export type InboxTone = 'win' | 'loss' | 'tie' | 'trade';

/** The timestamp each report kind sorts/reads-unread by — `occurredAt` for battle/field, `completedAt` for trade. */
export function inboxTimestamp(item: InboxItem): string {
  return item.kind === 'trade' ? item.report.completedAt : item.report.occurredAt;
}

/** Combines all three report lists into one newest-first inbox. */
export function mergeInbox(
  battleReports: BattleReportResponse[],
  tradeReports: TradeReportResponse[],
  fieldReports: FieldBattleReportResponse[] = [],
  campReports: CampReportResponse[] = [],
  armyReports: ArmyReportResponse[] = [],
): InboxItem[] {
  const items: InboxItem[] = [
    ...battleReports.map((report): InboxItem => ({ kind: 'battle', report })),
    ...fieldReports.map((report): InboxItem => ({ kind: 'field', report })),
    ...campReports.map((report): InboxItem => ({ kind: 'camp', report })),
    ...armyReports.map((report): InboxItem => ({ kind: 'army', report })),
    ...tradeReports.map((report): InboxItem => ({ kind: 'trade', report })),
  ];
  return items.sort((a, b) => new Date(inboxTimestamp(b)).getTime() - new Date(inboxTimestamp(a)).getTime());
}

/** Applies the inbox's Kind filter (All / Battle / Field / Camps / Armies / Trade tabs). */
export function filterInbox(items: InboxItem[], filter: InboxKindFilter): InboxItem[] {
  if (filter === 'all') return items;
  return items.filter((item) => item.kind === filter);
}

// The side comes from the server (`viewerSide`): a player's inbox covers all their settlements, so it cannot be told from one settlement id.
export function sideOf(report: BattleReportResponse): 'attacker' | 'defender' {
  return report.viewerSide ?? 'attacker';
}

export function fieldSideOf(report: FieldBattleReportResponse): 'sidea' | 'sideb' {
  return report.viewerSide ?? 'sidea';
}

export function tradeSideOf(report: TradeReportResponse): 'poster' | 'acceptor' {
  return report.viewerSide ?? 'poster';
}

/** Identifies an inbox item across kinds (report ids are only unique within a kind). */
export function inboxKey(item: InboxItem): string {
  return `${item.kind}:${item.report.id}`;
}

/** Unread = the server has no read time for the viewer's side yet and the player did not just open it here (`localRead`, the optimistic overlay). */
export function isInboxItemUnread(item: InboxItem, localRead: Readonly<Record<string, true>>): boolean {
  return !item.report.read && !localRead[inboxKey(item)];
}

/** How many of `items` are unread — the HUD badge count. */
export function inboxUnreadCount(items: InboxItem[], localRead: Readonly<Record<string, true>>): number {
  return items.filter((item) => isInboxItemUnread(item, localRead)).length;
}

/** Unread count per report kind — the kind tabs' corner badges. */
export function inboxUnreadByKind(items: InboxItem[], localRead: Readonly<Record<string, true>>): Record<InboxKind, number> {
  const counts: Record<InboxKind, number> = { battle: 0, field: 0, camp: 0, army: 0, trade: 0 };
  for (const item of items) if (isInboxItemUnread(item, localRead)) counts[item.kind] += 1;
  return counts;
}

/**
 * What decides how a report reads, from the viewer's side: its kind, how it went and its mission. The Reports lists and the
 * cards of reports shared in a chat both derive their words and their tone from this (lib/units/reportHeading.ts).
 */
export interface ReportHeadingInput {
  kind: InboxKind;
  /** The viewer's side of the fight; null for kinds that have none (army, trade) or a battle the viewer was no side of. */
  outcome: 'win' | 'loss' | 'tie' | null;
  /** battle: `attack`/`raid`; camp: `hunt`/`ambush`/`tower`; army: `stuck`/`starved`/`fleetstuck`; trade: `trade`/`guildtrade`; field: unused. */
  mission: string | null;
}

/** The heading input of a report in the player's own inbox (the report's own response, seen from the viewer's side). */
export function headingInputOf(item: InboxItem): ReportHeadingInput {
  switch (item.kind) {
    case 'battle':
      return { kind: 'battle', outcome: isVictoryFor(item.report, sideOf(item.report)) ? 'win' : 'loss', mission: item.report.mission };
    case 'field': {
      if (item.report.winner === 'tie') return { kind: 'field', outcome: 'tie', mission: null };
      return { kind: 'field', outcome: isFieldBattleVictoryFor(item.report, fieldSideOf(item.report)) ? 'win' : 'loss', mission: null };
    }
    case 'camp':
      return { kind: 'camp', outcome: isCampReportVictory(item.report) ? 'win' : 'loss', mission: item.report.kind };
    case 'army':
      return { kind: 'army', outcome: null, mission: item.report.kind };
    case 'trade':
      return { kind: 'trade', outcome: null, mission: item.report.guildTrade ? 'guildtrade' : 'trade' };
  }
}

/** The tone of a report: won, lost, a draw / stuck army, or a trade. The one rule, for rows and shared cards alike. */
export function toneOf({ kind, outcome, mission }: ReportHeadingInput): InboxTone {
  switch (kind) {
    case 'battle':
    case 'field':
      return outcome ?? 'tie';
    case 'camp':
      return outcome === 'win' ? 'win' : 'loss';
    case 'army':
      return mission === 'stuck' || mission === 'fleetstuck' ? 'tie' : 'loss';
    case 'trade':
      return 'trade';
  }
}

/** The tone of an item from the viewer's side. */
export function inboxTone(item: InboxItem): InboxTone {
  return toneOf(headingInputOf(item));
}

/** The hex an item happened at, for its "show on map" link; none for trades. */
export function inboxLocation(item: InboxItem): { q: number; r: number } | null {
  switch (item.kind) {
    case 'battle': {
      const target = item.report.siege?.targetCoord ?? item.report.fireSiege?.targetCoord ?? null;
      return target ? { q: target.q, r: target.r } : null;
    }
    case 'field':
      return { q: item.report.hex.q, r: item.report.hex.r };
    case 'camp':
      return { q: item.report.camp.q, r: item.report.camp.r };
    case 'army':
      return { q: item.report.hex.q, r: item.report.hex.r };
    case 'trade':
      return null;
  }
}
