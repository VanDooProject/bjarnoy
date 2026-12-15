import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import type { MapLoadState } from '../lib/map/HexMapRenderer';
import { mapLoadStateFraction } from '../lib/map/mapLoadProgress';

interface MapLoadOverlaySources {
  /** The view's own load step ("Loading your settlement…"), if its load flow is running. */
  loadStep: MaybeRefOrGetter<string | null | undefined>;
  /** The view waits for the fog mask (each view keeps its own condition). */
  revealing: MaybeRefOrGetter<boolean>;
  /** Whether the view renders a map canvas at all. */
  canvasShown: MaybeRefOrGetter<boolean>;
  /** The canvas' tile-art loading state, when it is mounted. */
  loadState: MaybeRefOrGetter<MapLoadState | undefined>;
}

/**
 * The one loading screen of a map view (MapView, LandingView): its load step, then "Lifting the fog…", then the map
 * art ("Loading map…") while the canvas draws its terrain — one MapStatusOverlay whose label changes, so the hex keeps
 * pulsing. `progress` is the same number the landing intro shows ("loading N %"), for every step; undefined when no
 * step is up. After the terrain is drawn, MapLoadingIndicator's top bar continues the same fraction.
 */
export function useMapLoadOverlay({ loadStep, revealing, canvasShown, loadState }: MapLoadOverlaySources): {
  step: ComputedRef<string | null>;
  progress: ComputedRef<number | undefined>;
} {
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
  const step = computed(
    () =>
      toValue(loadStep) ||
      (toValue(revealing) ? t('hud.mapStatus.revealingMap') : null) ||
      (toValue(canvasShown) && toValue(loadState)?.phase === 'terrain' ? t('hud.mapLoading.terrain') : null),
  );
  const progress = computed(() => (step.value ? mapLoadStateFraction(toValue(loadState)) : undefined));
  return { step, progress };
}
