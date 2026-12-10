import type { ReportAttachmentSummary, ShareReportRequest } from '../../api/types';
import type { InboxItem, InboxKind } from '../units/inbox';

export interface ReportGroupCounts {
  victories: number;
  defeats: number;
}

/**
 * The victories and defeats among shared reports (the collapsed group's "2 victories, 1 defeat"). Only battles and field battles
 * count: a camp fight's win or an army's trouble is not one, they only count toward "N reports".
 */
export function reportGroupCounts(summaries: readonly Pick<ReportAttachmentSummary, 'kind' | 'outcome'>[]): ReportGroupCounts {
  const fights = summaries.filter((s) => s.kind === 'battle' || s.kind === 'field');
  return {
    victories: fights.filter((s) => s.outcome === 'victory').length,
    defeats: fights.filter((s) => s.outcome === 'defeat').length,
  };
}

/** Which days a group's reports are from, as local `YYYY-MM-DD`: all today, one other day, or first to last. */
export type ReportGroupDays = { kind: 'today' } | { kind: 'day'; day: string } | { kind: 'range'; first: string; last: string } | { kind: 'none' };

export function reportGroupDays(occurredAt: readonly (string | null)[], today: string, localDay: (date: Date) => string): ReportGroupDays {
  const days = occurredAt.filter((t): t is string => !!t).map((t) => localDay(new Date(t))).sort();
  if (days.length === 0) return { kind: 'none' };
  const first = days[0]!;
  const last = days[days.length - 1]!;
  if (first === last) return first === today ? { kind: 'today' } : { kind: 'day', day: first };
  return { kind: 'range', first, last };
}

/** The distinct report kinds of a group in order of first appearance, for the stacked icons (at most `limit`). */
export function reportGroupKinds(summaries: readonly Pick<ReportAttachmentSummary, 'kind'>[], limit = 3): InboxKind[] {
  const kinds: InboxKind[] = [];
  for (const s of summaries) {
    const kind = s.kind as InboxKind;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return kinds.slice(0, limit);
}

/** What `POST /conversations/{id}/messages` takes for one report of the player's own inbox. */
export function shareRequestOf(item: InboxItem, worldId: string): ShareReportRequest {
  return { worldId, kind: item.kind, reportId: item.report.id };
}

/** The window query value of a shared report: `?sharedReport=<conversationId>~<attachmentId>`. */
export function sharedReportKey(conversationId: string, attachmentId: string): string {
  return `${conversationId}~${attachmentId}`;
}

export function parseSharedReportKey(value: string): { conversationId: string; attachmentId: string } | null {
  const [conversationId, attachmentId, ...rest] = value.split('~');
  return conversationId && attachmentId && rest.length === 0 ? { conversationId, attachmentId } : null;
}
