import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { chatMessage, conversationItem } from '../../src/test/messagesFixtures';
import { waitForMapLoaded } from '../support/render';

/** The other player of the mocked direct chat. */
export const MESSAGES_PEER = { id: 'user-2', userName: 'astrid', displayName: 'Astrid Ironhand' };

/** The id of the mocked direct chat with `MESSAGES_PEER` (`?messages=<id>` opens it). */
export const MESSAGES_CONVERSATION_ID = 'direct-astrid';

/** One message of the mocked conversation; `mine` is sent by the logged-in player (`AdminAuthFixture.loginAsPlayer`, id `user-1`). */
export interface MockMessage {
  id: string;
  mine: boolean;
  body: string;
  sentAt: string;
  readAt?: string | null;
}

const SELF = { id: 'user-1', userName: 'e2e-player', displayName: 'e2e-player' };

function messageJson(m: MockMessage) {
  const sender = m.mine ? SELF : MESSAGES_PEER;
  return chatMessage({
    id: m.id,
    conversationId: MESSAGES_CONVERSATION_ID,
    senderUserId: sender.id,
    senderUserName: sender.userName,
    senderDisplayName: sender.displayName,
    body: m.body,
    sentAt: m.sentAt,
    readAt: m.readAt ?? null,
    readReceiptVisible: m.mine,
  });
}

/**
 * The Messages window (`?messages`, `?messages=<conversationId>`) over the current page. Demo mode has no backend, so
 * `mockApi` answers the `/api/v1/conversations` endpoints the window calls; the player has to be logged in first
 * (`adminAuth.loginAsPlayer`). Nothing is founded, so the window opens over the landing page.
 */
export class MessagesPage {
  readonly page: Page;
  readonly dialog: Locator;
  readonly conversations: Locator;
  readonly bubbles: Locator;

  constructor(page: Page) {
    this.page = page;
    this.dialog = page.getByTestId('messages-modal');
    this.conversations = this.dialog.getByTestId('conversation-row');
    this.bubbles = this.dialog.getByTestId('conversation-thread').getByTestId('message-bubble');
  }

  /**
   * Answers the list (one direct chat with `MESSAGES_PEER`), the unread count, that conversation, its messages and the
   * mark-read call. `thread` is oldest first; the API returns newest first, which the view reverses again.
   */
  async mockApi(data: { unread: number; thread: MockMessage[] }): Promise<void> {
    const peer = MESSAGES_PEER;
    const thread = data.thread.map(messageJson);
    const last = thread[thread.length - 1]!;
    const conversation = conversationItem(MESSAGES_CONVERSATION_ID, data.unread, {
      otherUser: { id: peer.id, userName: peer.userName, displayName: peer.displayName },
      lastMessage: {
        id: last.id,
        senderUserId: last.senderUserId,
        senderName: last.senderDisplayName ?? last.senderUserName,
        bodyPreview: last.body,
        attachmentCount: 0,
        sentAt: last.sentAt,
      },
    });
    await this.page.route('**/api/v1/conversations**', (route: Route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1/conversations', '');
      if (path === '') return route.fulfill({ json: { items: [conversation], page: 1, pageSize: 20 } });
      if (path === '/unread-count') return route.fulfill({ json: { unread: data.unread } });
      if (path === `/${MESSAGES_CONVERSATION_ID}`) return route.fulfill({ json: conversation });
      if (path === `/${MESSAGES_CONVERSATION_ID}/messages`) {
        return route.fulfill({ json: { items: [...thread].reverse(), totalCount: thread.length, page: 1, pageSize: 50 } });
      }
      if (path === `/${MESSAGES_CONVERSATION_ID}/read`) return route.fulfill({ json: { markedRead: 0 } });
      return route.fulfill({ status: 404, json: { title: 'Not mocked', status: 404 } });
    });
  }

  /** Opens the Messages window on its list and waits for the conversations and the map behind it. */
  async openList(): Promise<void> {
    await this.page.goto('/?messages');
    await expect(this.conversations.first()).toBeVisible();
    await waitForMapLoaded(this.page);
  }

  /** Opens the Messages window on the conversation with the mocked peer and waits for its thread and the map behind it. */
  async openConversation(): Promise<void> {
    await this.page.goto(`/?messages=${MESSAGES_CONVERSATION_ID}`);
    await expect(this.bubbles.first()).toBeVisible();
    await waitForMapLoaded(this.page);
  }
}
