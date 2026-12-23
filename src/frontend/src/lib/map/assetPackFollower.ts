// Keeps the map on the asset pack that is wanted now (assetPack.ts): follows the world's schedule, the player's setting and the
// clock. One timer is armed for the next instant of the schedule; nothing polls. Free of Pixi: the switch itself is imported
// when one is needed, so Pixi stays out of the entry chunk.
import { watch } from 'vue';
import { serverNow } from '../time/serverClock';
import {
  activeAssetPack,
  assetPackPreference,
  nextAssetPackChange,
  wantedAssetPack,
  worldAssetPack,
  type AssetPack,
} from './assetPack';

/** The longest delay `setTimeout` takes; a longer one fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

async function switchTo(pack: AssetPack): Promise<void> {
  try {
    const { switchAssetPack } = await import('./assetPackSwitch');
    await switchAssetPack(pack);
  } catch (err) {
    console.warn('The asset pack failed to load; the map keeps the art it has', err);
  }
}

/** Starts following; returns the function that stops it. */
export function followAssetPack(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // What was last asked for: the active pack lags behind it while a switch loads.
  let asked = activeAssetPack();

  function follow(): void {
    clearTimeout(timer);
    const schedule = worldAssetPack();
    const setting = assetPackPreference.setting;
    const now = serverNow();
    const next = nextAssetPackChange(schedule, setting, now);
    if (next !== null) timer = setTimeout(follow, Math.min(next - now, MAX_TIMER_MS));
    const wanted = wantedAssetPack(schedule, setting, now);
    if (wanted === asked) return;
    asked = wanted;
    void switchTo(wanted);
  }

  const stop = watch([worldAssetPack, () => assetPackPreference.setting], follow, { immediate: true });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
