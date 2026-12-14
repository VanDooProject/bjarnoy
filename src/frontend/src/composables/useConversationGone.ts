// Calls `onGone` when the conversation is not the player's any more: a group left on another device, or here. The one mechanism
// the docked panel (back to its list) and the Messages window (back to the list pane) share, driven by stores/messages.ts.
import { toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useMessagesStore } from '../stores/messages';

export function useConversationGone(conversationId: MaybeRefOrGetter<string | null>, onGone: () => void) {
  const messages = useMessagesStore();
  watch(
    () => messages.goneIds.includes(toValue(conversationId) ?? ''),
    (gone) => {
      if (gone) onGone();
    },
    { immediate: true },
  );
}
