import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';

/**
 * zip 6a: founding (and the guided build-2-more-buildings onboarding that follows it) only ever happens on the landing
 * page — the world map never founds a settlement. So `/settlement` (world mode included) requires an already-founded
 * settlement, and `/` itself is done being the founding surface once onboarding is complete.
 */
export function resolveFoundingGuard(
  to: RouteLocationNormalized,
  player: { hasFoundedSettlement: boolean; onboardingComplete: boolean },
): true | RouteLocationRaw {
  if (to.name === 'landing' && player.hasFoundedSettlement && player.onboardingComplete) {
    return { name: 'settlement', query: to.query, hash: to.hash };
  }
  if (to.name === 'settlement' && !player.hasFoundedSettlement) {
    return { name: 'landing', query: to.query, hash: to.hash };
  }
  return true;
}
