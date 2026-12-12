// The players the player may start a group with, from the server (`GET /conversations/group-candidates`: members of their guild
// and of guilds with an active peace treaty with it, the same rule the server enforces when the group is created).
import { ref } from 'vue';
import { api, ApiError } from '../api/client';
import type { GroupCandidateResponse } from '../api/types';

export function useGroupCandidates() {
  const candidates = ref<GroupCandidateResponse[]>([]);
  const loading = ref(true);
  /** 'noGuild': the player is in no guild (403); 'failed': anything else. */
  const problem = ref<'noGuild' | 'failed' | null>(null);

  async function load() {
    loading.value = true;
    problem.value = null;
    try {
      candidates.value = await api.getGroupCandidates();
    } catch (err) {
      candidates.value = [];
      problem.value = err instanceof ApiError && err.status === 403 ? 'noGuild' : 'failed';
    } finally {
      loading.value = false;
    }
  }
  void load();

  return { candidates, loading, problem, reload: load };
}
