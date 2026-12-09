// The signed-in player's name and the initials in the avatar circle (the HudNav trigger and the account menu's header block):
// one rule for both. The initials come from that name (the game's own "BJ" while there is none).
import { computed, type ComputedRef } from 'vue';
import { useAuthStore } from '../stores/auth';
import { usePlayerStore } from '../stores/player';

export function useAccountIdentity(): { name: ComputedRef<string>; initials: ComputedRef<string> } {
  const auth = useAuthStore();
  const player = usePlayerStore();
  const name = computed(() => player.nickname || auth.user?.displayName || auth.user?.userName || '');
  const initials = computed(() => {
    if (!name.value) return 'BJ';
    return name.value
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('');
  });
  return { name, initials };
}
