// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it } from 'vitest';
import MessagesChip from './MessagesChip.vue';
import { __resetPhoneLayersForTest, usePhoneLayer } from '../../composables/usePhoneLayer';
import { useMessagesStore } from '../../stores/messages';
import { createTestI18n } from '../../test/i18n';
import enMessages from '../../i18n/locales/en/messages.json';
import enHud from '../../i18n/locales/en/hud.json';

async function mountChip() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });
  await router.push('/settlement');
  const wrapper = mount(MessagesChip, { global: { plugins: [router, createTestI18n({ messages: enMessages, hud: enHud })] } });
  return { wrapper, router };
}

const conversation = (id: string, unread: number) =>
  ({ otherUserId: id, otherUserName: id, otherDisplayName: null, unreadCount: unread, lastMessage: { id: 'm', body: 'hi', sentAt: '2026-01-01T00:00:00Z' } }) as never;

describe('MessagesChip', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    __resetPhoneLayersForTest();
  });

  it('shows the unread count in its badge and label, and opens the Messages window on a tap', async () => {
    useMessagesStore().items = [conversation('a', 2), conversation('b', 1)];
    const { wrapper, router } = await mountChip();
    expect(wrapper.get('[data-testid="messages-chip"]').find('[data-testid="messages-chip-badge"]').text()).toBe('3');
    expect(wrapper.get('[data-testid="messages-chip"]').attributes('aria-label')).toBe('Messages (3)');
    await wrapper.get('[data-testid="messages-chip"]').trigger('click');
    await new Promise((resolve) => setTimeout(resolve));
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages');
  });

  it('has no badge and a plain label with nothing unread', async () => {
    const { wrapper } = await mountChip();
    expect(wrapper.find('[data-testid="messages-chip-badge"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="messages-chip"]').attributes('aria-label')).toBe('Messages');
  });

  it('hides under a phone layer', async () => {
    window.matchMedia = (() => ({ matches: true, media: '', addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const { wrapper } = await mountChip();
    const layer = mount({ setup() { usePhoneLayer(true); return () => null; } });
    await nextTick();
    expect((wrapper.get('[data-testid="messages-chip"]').element as HTMLElement).style.visibility).toBe('hidden');
    layer.unmount();
  });
});
