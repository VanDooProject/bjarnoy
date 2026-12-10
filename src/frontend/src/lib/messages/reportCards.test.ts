import { describe, expect, it } from 'vitest';
import { parseSharedReportKey, reportCardTone, reportGroupCounts, reportGroupKinds, shareRequestOf, sharedReportKey } from './reportCards';
import type { InboxItem } from '../units/inbox';

describe('report cards', () => {
  it('tints by outcome', () => {
    expect(reportCardTone({ outcome: 'victory' })).toBe('win');
    expect(reportCardTone({ outcome: 'defeat' })).toBe('loss');
    expect(reportCardTone({ outcome: 'other' })).toBe('neutral');
    expect(reportCardTone({ outcome: null })).toBe('neutral');
  });

  it('counts victories and defeats of a group and leaves other outcomes out', () => {
    expect(reportGroupCounts([{ outcome: 'victory' }, { outcome: 'defeat' }, { outcome: 'victory' }, { outcome: 'other' }])).toEqual({ victories: 2, defeats: 1 });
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
