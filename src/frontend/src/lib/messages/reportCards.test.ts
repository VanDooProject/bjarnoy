import { describe, expect, it } from 'vitest';
import { localDay } from '../../composables/useToday';
import { parseSharedReportKey, reportGroupCounts, reportGroupDays, reportGroupKinds, shareRequestOf, sharedReportKey } from './reportCards';
import type { InboxItem } from '../units/inbox';

describe('report cards', () => {
  it('counts the victories and defeats of battles and field battles only; other kinds are just reports in the group', () => {
    expect(
      reportGroupCounts([
        { kind: 'battle', outcome: 'victory' },
        { kind: 'field', outcome: 'defeat' },
        { kind: 'battle', outcome: 'victory' },
        { kind: 'field', outcome: 'tie' },
        { kind: 'camp', outcome: 'victory' },
        { kind: 'camp', outcome: 'defeat' },
        { kind: 'army', outcome: 'other' },
        { kind: 'trade', outcome: 'other' },
      ]),
    ).toEqual({ victories: 2, defeats: 1 });
  });

  it('dates a group as today, one day, or first to last day', () => {
    const at = (day: string) => new Date(`${day}T12:00:00`).toISOString();
    expect(reportGroupDays([at('2026-03-05'), at('2026-03-05')], '2026-03-05', localDay)).toEqual({ kind: 'today' });
    expect(reportGroupDays([at('2026-03-04'), at('2026-03-04')], '2026-03-05', localDay)).toEqual({ kind: 'day', day: '2026-03-04' });
    expect(reportGroupDays([at('2026-03-05'), at('2026-03-02'), null], '2026-03-05', localDay)).toEqual({ kind: 'range', first: '2026-03-02', last: '2026-03-05' });
    expect(reportGroupDays([null], '2026-03-05', localDay)).toEqual({ kind: 'none' });
  });

  it('stacks each kind once, in order of first appearance, at most three', () => {
    expect(reportGroupKinds([{ kind: 'battle' }, { kind: 'battle' }, { kind: 'camp' }])).toEqual(['battle', 'camp']);
    expect(reportGroupKinds([{ kind: 'battle' }, { kind: 'camp' }, { kind: 'field' }, { kind: 'army' }])).toEqual(['battle', 'camp', 'field']);
  });

  it('builds the share request from an inbox item and the world', () => {
    const item = { kind: 'camp', report: { id: 'r-1' } } as unknown as InboxItem;
    expect(shareRequestOf(item, 'w-1')).toEqual({ worldId: 'w-1', kind: 'camp', reportId: 'r-1' });
  });

  it('round-trips the shared report window key and refuses malformed ones', () => {
    expect(parseSharedReportKey(sharedReportKey('c-1', 'a-1'))).toEqual({ conversationId: 'c-1', attachmentId: 'a-1' });
    expect(parseSharedReportKey('c-1')).toBeNull();
    expect(parseSharedReportKey('a~b~c')).toBeNull();
    expect(parseSharedReportKey('~b')).toBeNull();
  });
});
