// The rows of the report inbox: one display model per report (title, summary, date, tone, location, unread) that every list
// of reports draws from — the Reports window, the desktop Reports panel and the phone sheet — so a report reads the same
// everywhere. Plus the split of a list into "unread" and "earlier".
import { computed, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { campName } from '../i18n/catalogueNames';
import { useReportsStore } from '../stores/reports';
import { reportSummaryLine } from '../lib/units/battleReports';
import { reportHeading } from '../lib/units/reportHeading';
import { totalBeastsLost, totalCampLoot, totalUnitsLost } from '../lib/units/campReports';
import { fieldBattleSummaryLine } from '../lib/units/fieldBattleReports';
import {
  type InboxItem,
  type InboxKind,
  type InboxTone,
  fieldSideOf,
  inboxKey,
  headingInputOf,
  inboxLocation,
  inboxTimestamp,
  sideOf,
  tradeSideOf,
} from '../lib/units/inbox';
import { tradeSummaryLine } from '../lib/units/tradeReports';

export { fieldSideOf, sideOf, tradeSideOf };

export interface InboxRowView {
  /** `kind:id`, unique across kinds. */
  key: string;
  id: string;
  kind: InboxKind;
  item: InboxItem;
  tone: InboxTone;
  /** "Outcome · Mission" (just the mission for a trade). */
  title: string;
  summary: string;
  /** Date and time, long form. */
  when: string;
  /** Date, short form, for the narrow panel rows. */
  whenShort: string;
  location: { q: number; r: number } | null;
  unread: boolean;
}

/** Turns an inbox item into its row. Reads the unread state from the reports store, so it is reactive to marking read. */
export function useInboxRowView(): (item: InboxItem) => InboxRowView {
  const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
  const reports = useReportsStore();

  /** The summary line of a row: the one thing about a report that is not its heading. */
  function summaryOf(item: InboxItem): string {
    switch (item.kind) {
      case 'battle':
        return reportSummaryLine(item.report, sideOf(item.report));
      case 'field':
        return fieldBattleSummaryLine(item.report, fieldSideOf(item.report));
      case 'camp': {
        const report = item.report;
        return t('hud.campReport.summary', {
          title: t(`hud.campReport.title.${report.kind}`, { camp: campName(report.camp.family) }),
          lost: totalUnitsLost(report),
          beasts: totalBeastsLost(report),
          loot: totalCampLoot(report.loot),
        });
      }
      case 'army':
        return t(`reports.army.${item.report.kind}`, { hex: t('common.reportLocation.coord', { q: item.report.hex.q, r: item.report.hex.r }) });
      case 'trade':
        return tradeSummaryLine(item.report, tradeSideOf(item.report));
    }
  }

  return (item) => {
    const heading = reportHeading(headingInputOf(item));
    const date = new Date(inboxTimestamp(item));
    return {
      key: inboxKey(item),
      id: item.report.id,
      kind: item.kind,
      item,
      tone: heading.tone,
      title: heading.title,
      summary: summaryOf(item),
      when: d(date, 'long'),
      whenShort: d(date, 'dayTime'),
      location: inboxLocation(item),
      unread: reports.isUnread(item),
    };
  };
}

/**
 * Splits `items` (newest first) into the unread rows and the rest. A row the player just opened stays in the unread group
 * while its key is in `keptOpen`, so it does not jump away under the cursor.
 */
export function useInboxGroups(items: Ref<InboxItem[]>, keptOpen?: Ref<Set<string>>) {
  const rowView = useInboxRowView();
  const rows = computed(() => items.value.map(rowView));
  const unread = computed(() => rows.value.filter((row) => row.unread || keptOpen?.value.has(row.key)));
  const earlier = computed(() => rows.value.filter((row) => !(row.unread || keptOpen?.value.has(row.key))));
  return { unread, earlier };
}
