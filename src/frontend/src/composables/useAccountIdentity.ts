// The signed-in player's name and the initials in the avatar circle (the HudNav trigger and the account menu's header block):
// one rule for both. The initials come from that name (the game's own "BJ" while there is none).
import { computed, type ComputedRef } from 'vue';
import { useAuthStore } from '../stores/auth';
import { usePlayerStore } from '../stores/player';
import { initialsOf } from '../lib/initials';

export function useAccountIdentity(): { name: ComputedRef<string>; initials: ComputedRef<string> } {
  const auth = useAuthStore();
  const player = usePlayerStore();
  const name = computed(() => player.nickname || auth.user?.displayName || auth.user?.userName || '');
  const initials = computed(() => initialsOf(name.value) || 'BJ');
  return { name, initials };
}
