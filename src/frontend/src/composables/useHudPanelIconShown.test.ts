// @vitest-environment jsdom
//
// The Reports and Messages icons of the panel column: always there (Messages only for a signed-in player), their panels only
// with something to list, and the Messages count is the unread messages.
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import type { ConversationResponse } from '../api/types';
import { useHudPanelContent, useHudPanelCounts, useHudPanelIconShown } from './useHudPanelContent';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';
import { createTestI18n } from '../test/i18n';
import enHud from '../i18n/locales/en/hud.json';
import enQuests from '../i18n/locales/en/quests.json';
import enCatalogue from '../i18n/locales/en/catalogue.json';

// The vitest config otherwise defaults DEMO_MODE to true.
const config = vi.hoisted(() => ({ demo: false }));
vi.mock('../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config')>();
  return {
    ...actual,
    get DEMO_MODE() {
      return config.demo;
    },
  };
});

function setup() {
  let result!: { content: ReturnType<typeof useHudPanelContent>; icons: ReturnType<typeof useHudPanelIconShown>; counts: ReturnType<typeof useHudPanelCounts> };
  mount(
    defineComponent({
      setup() {
        result = { content: useHudPanelContent(), icons: useHudPanelIconShown(), counts: useHudPanelCounts() };
        return () => h('div');
      },
    }),
    { global: { plugins: [createTestI18n({ hud: enHud, quests: enQuests, catalogue: enCatalogue })] } },
  );
  return result;
}

function conversation(id: string, unread: number): ConversationResponse {
  return {
    otherUserId: id,
    otherUserName: id,
    otherDisplayName: null,
    unreadCount: unread,
    lastMessage: { id: `m-${id}`, senderUserId: id, recipientUserId: 'me', body: 'hi', sentAt: '2026-01-01T00:00:00Z', readAt: null, readReceiptVisible: false },
  };
}

describe('Reports and Messages icons', () => {
  beforeEach(() => {
    localStorage.clear();
    config.demo = false;
    setActivePinia(createPinia());
  });

  it('keeps the Reports icon always, even with nothing to list', () => {
    const { icons, content } = setup();
    expect(icons.reports.value).toBe(true);
    expect(content.reports.value).toBe(false);
  });

  it('has the Messages icon only for a signed-in player', () => {
    const { icons } = setup();
    expect(icons.messages.value).toBe(false);
    useAuthStore().user = { id: 'u', userName: 'r', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    expect(icons.messages.value).toBe(true);
  });

  it('has no Messages icon in the demo, even when signed in', () => {
    config.demo = true;
    const { icons } = setup();
    useAuthStore().user = { id: 'u', userName: 'r', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    expect(icons.messages.value).toBe(false);
  });

  it('shows the Messages panel only with conversations, and counts the unread messages', () => {
    const { content, counts } = setup();
    expect(content.messages.value).toBe(false);
    useMessagesStore().items = [conversation('a', 2), conversation('b', 0), conversation('c', 1)];
    expect(content.messages.value).toBe(true);
    expect(counts.messages.value).toBe(3);
  });
});
