// The players the player may start a group with: the members of their guild and of every guild with an active peace treaty with
// it (the server enforces the same rule on POST /conversations/groups and answers 400 naming the others). The guild chat gives
// the own guild's members with names; allied guilds list user ids only, so those are looked up through the profiles.
import { computed, ref, watch } from 'vue';
import { api } from '../api/client';
import type { UserBriefResponse } from '../api/types';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';

export function useGroupCandidates() {
  const auth = useAuthStore();
  const messages = useMessagesStore();
  const candidates = ref<UserBriefResponse[]>([]);
  const fetching = ref(false);
  const failed = ref(false);

  // The guild chat is in the conversation list, which may still be loading when the screen opens (a direct link): the candidates
  // follow the list instead of reading it once.
  const guildChat = computed(() => messages.items.find((c) => c.kind === 'guild' && c.guild) ?? null);
  const loading = computed(() => fetching.value || (!messages.loaded && !messages.failed));

  async function load() {
    const chat = guildChat.value;
    if (!chat?.guild) {
      candidates.value = [];
      return;
    }
    fetching.value = true;
    failed.value = false;
    try {
      const guildId = chat.guild.id;
      const [detail, treaties] = await Promise.all([api.getConversation(chat.id), api.listGuildTreaties(guildId)]);
      const known = new Map<string, UserBriefResponse>();
      for (const member of detail.members ?? []) known.set(member.id, member);
      const allied = treaties.filter((t) => t.status === 'active').map((t) => (t.proposerGuildId === guildId ? t.targetGuildId : t.proposerGuildId));
      const guilds = await Promise.all(allied.map((id) => api.getGuild(id)));
      const unknownIds = [...new Set(guilds.flatMap((g) => g.members.map((m) => m.userId)))].filter((id) => !known.has(id));
      const profiles = await Promise.all(unknownIds.map((id) => api.getProfile(id)));
      for (const p of profiles) known.set(p.id, { id: p.id, userName: p.userName, displayName: p.displayName });
      known.delete(auth.user?.id ?? '');
      candidates.value = [...known.values()].sort((a, b) => (a.displayName || a.userName).localeCompare(b.displayName || b.userName));
    } catch {
      failed.value = true;
    } finally {
      fetching.value = false;
    }
  }

  if (!messages.loaded) void messages.load();
  watch(() => guildChat.value?.id, () => void load(), { immediate: true });

  return { candidates, loading, failed, reload: load };
}
