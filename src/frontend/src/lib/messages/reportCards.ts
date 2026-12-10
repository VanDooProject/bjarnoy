import type { ReportAttachmentSummary, ShareReportRequest } from '../../api/types';
import type { InboxItem, InboxKind } from '../units/inbox';

/** How a shared report's card is tinted: the sharer won, lost, or it is neither (a tie, an army report, a trade). */
export type ReportCardTone = 'win' | 'loss' | 'neutral';

export function reportCardTone(summary: Pick<ReportAttachmentSummary, 'outcome'>): ReportCardTone {
  return summary.outcome === 'victory' ? 'win' : summary.outcome === 'defeat' ? 'loss' : 'neutral';
}

export interface ReportGroupCounts {
  victories: number;
  defeats: number;
}

/** The victories and defeats among shared reports (the collapsed group's "2 victories, 1 defeat"). Other outcomes are not counted. */
export function reportGroupCounts(summaries: readonly Pick<ReportAttachmentSummary, 'outcome'>[]): ReportGroupCounts {
  return {
    victories: summaries.filter((s) => s.outcome === 'victory').length,
    defeats: summaries.filter((s) => s.outcome === 'defeat').length,
  };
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
