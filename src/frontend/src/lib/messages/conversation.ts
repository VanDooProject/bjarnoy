import type { ConversationResponse } from '../../api/types';

/** How many of the newest conversations the docked Messages panel lists. */
export const MESSAGES_PANEL_ROWS = 5;

/** What a conversation is called in every list: the other player's display name, else their user name. */
export function conversationName(conversation: ConversationResponse): string {
  return conversation.otherDisplayName || conversation.otherUserName;
}
