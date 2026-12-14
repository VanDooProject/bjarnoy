import type { ConversationItemResponse, UserBriefResponse } from '../../api/types';

/** How many of the newest conversations the docked Messages panel lists. */
export const MESSAGES_PANEL_ROWS = 5;

/** A player as every chat surface names them: the display name, else the user name. */
export function userLabel(user: Pick<UserBriefResponse, 'userName' | 'displayName'>): string {
  return user.displayName || user.userName;
}

/** What a conversation is called in every list and thread header: the guild's name, the group's name, the other player's name. */
export function conversationName(conversation: ConversationItemResponse): string {
  switch (conversation.kind) {
    case 'guild':
      return conversation.guild?.name ?? '';
    case 'group':
      return conversation.name ?? '';
    default:
      return conversation.otherUser ? userLabel(conversation.otherUser) : '';
  }
}

/** When the newest activity of a conversation happened: its last message, else its creation. */
export function lastActivityMs(conversation: ConversationItemResponse): number {
  return Date.parse(conversation.lastMessage?.sentAt ?? conversation.createdAt);
}

/** The mixed list's order: newest message first, one list for every kind. */
export function sortConversations(items: readonly ConversationItemResponse[]): ConversationItemResponse[] {
  return [...items].sort((a, b) => lastActivityMs(b) - lastActivityMs(a));
}
