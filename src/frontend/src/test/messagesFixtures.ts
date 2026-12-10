import type { ConversationItemResponse, ConversationMessageResponse, ReportAttachmentSummary, UserBriefResponse } from '../api/types';

export function userBrief(id: string, over: Partial<UserBriefResponse> = {}): UserBriefResponse {
  return { id, userName: `user-${id}`, displayName: null, ...over };
}

/** A direct chat with player `id` (named `user-<id>`) unless `over` makes it a guild chat or a group. */
export function conversationItem(id: string, unread = 0, over: Partial<ConversationItemResponse> = {}): ConversationItemResponse {
  const kind = over.kind ?? 'direct';
  return {
    id,
    kind,
    name: kind === 'group' ? `group-${id}` : null,
    guild: kind === 'guild' ? { id: `g-${id}`, name: `Guild ${id}`, tag: 'IRN' } : null,
    otherUser: kind === 'direct' ? userBrief(id) : null,
    membersPreview: kind === 'direct' ? [] : [userBrief('p1'), userBrief('p2')],
    memberCount: kind === 'direct' ? 2 : 3,
    lastMessage: { id: `m-${id}`, senderUserId: id, senderName: `user-${id}`, bodyPreview: `hi from ${id}`, attachmentCount: 0, sentAt: '2026-01-16T12:00:00Z' },
    unreadCount: unread,
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

export function chatMessage(over: Partial<ConversationMessageResponse> = {}): ConversationMessageResponse {
  return {
    id: 'msg-1',
    conversationId: 'c-1',
    senderUserId: 'other-1',
    senderUserName: 'floki',
    senderDisplayName: null,
    body: 'hey there',
    sentAt: '2026-01-16T12:00:00Z',
    attachments: [],
    readAt: null,
    readReceiptVisible: false,
    ...over,
  };
}

export function reportSummary(over: Partial<ReportAttachmentSummary> = {}): ReportAttachmentSummary {
  return {
    attachmentId: 'att-1',
    kind: 'battle',
    reportId: 'rep-1',
    worldId: 'w-1',
    occurredAt: '2026-01-16T12:31:00Z',
    outcome: 'victory',
    mission: 'raid',
    route: { from: 'Ravnsborg', to: 'Skarvnes' },
    troops: [{ type: 'axemen', sent: 60, lost: 4 }],
    loot: { wood: 420, stone: 0, food: 180, iron: 0 },
    ...over,
  };
}
