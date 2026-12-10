import { describe, expect, it } from 'vitest';
import { conversationItem } from '../../test/messagesFixtures';
import { conversationName, lastActivityMs, sortConversations } from './conversation';

describe('conversationName', () => {
  it('is the guild name, the group name or the other player by kind', () => {
    expect(conversationName(conversationItem('g', 0, { kind: 'guild' }))).toBe('Guild g');
    expect(conversationName(conversationItem('x', 0, { kind: 'group', name: 'Skarvnes pact' }))).toBe('Skarvnes pact');
    expect(conversationName(conversationItem('d', 0, { otherUser: { id: 'd', userName: 'halla', displayName: 'Halla Rúnsdóttir' } }))).toBe('Halla Rúnsdóttir');
    expect(conversationName(conversationItem('d', 0, { otherUser: { id: 'd', userName: 'halla', displayName: null } }))).toBe('halla');
  });
});

describe('sortConversations', () => {
  it('orders by the newest message across kinds, falling back to creation for a chat without messages, and leaves the input alone', () => {
    const at = (sentAt: string) => ({ id: 'm', senderUserId: 's', senderName: 's', bodyPreview: 'x', attachmentCount: 0, sentAt });
    const input = [
      conversationItem('old', 0, { lastMessage: at('2026-01-01T00:00:00Z') }),
      conversationItem('guild', 0, { kind: 'guild', lastMessage: at('2026-01-03T00:00:00Z') }),
      conversationItem('empty', 0, { lastMessage: null, createdAt: '2026-01-02T00:00:00Z' }),
    ];
    expect(sortConversations(input).map((c) => c.id)).toEqual(['guild', 'empty', 'old']);
    expect(input.map((c) => c.id)).toEqual(['old', 'guild', 'empty']);
    expect(lastActivityMs(input[2]!)).toBe(Date.parse('2026-01-02T00:00:00Z'));
  });
});
