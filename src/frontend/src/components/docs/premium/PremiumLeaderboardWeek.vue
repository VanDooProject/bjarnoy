<script setup lang="ts">
// The week stepper of a weekly leaderboard (LeaderboardWeekControl) on a store set of its own (DocsDemoStores): a free account
// has no closed weeks to step through, a premium one the last few.
import type { Pinia } from 'pinia';
import { useAuthStore } from '../../../stores/auth';
import { useLeaderboardStore } from '../../../stores/leaderboard';
import { demoClosedWeekStarts } from '../../../lib/docs/premiumDocs';
import type { UserResponse } from '../../../api/types';
import LeaderboardWeekControl from '../../leaderboard/LeaderboardWeekControl.vue';
import DocsDemoStores from '../DocsDemoStores.vue';

const props = defineProps<{ premium: boolean }>();

function seed(pinia: Pinia) {
  useAuthStore(pinia).user = { permissions: {}, adminWorldIds: {}, isPremium: props.premium } as unknown as UserResponse;
  const leaderboard = useLeaderboardStore(pinia);
  if (!props.premium) return;
  // The server lists oldest first; the board shows the second newest of the closed weeks, so both arrows are live.
  const starts = demoClosedWeekStarts(Date.now()).reverse();
  leaderboard.weeklyWindows = starts.map((periodStart) => ({ periodStart, periodEnd: periodStart }));
  leaderboard.selectedPeriodStart = starts[starts.length - 2];
  leaderboard.isFinal = true;
}
</script>

<template>
  <DocsDemoStores :seed="seed"><LeaderboardWeekControl /></DocsDemoStores>
</template>
