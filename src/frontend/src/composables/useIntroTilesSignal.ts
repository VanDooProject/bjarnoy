import { watch, type Ref } from 'vue';
import { mapLoadCounts } from '../lib/map/mapLoadProgress';
import { reportIntroLoad } from '../intro/introLoad';
import { markIntroTilesLoaded } from '../intro/introSignal';
import type { MapLoadState } from '../lib/map/HexMapRenderer';

interface IntroTilesSignalSources {
  /** The view's load flow finished (success or error). */
  settled: Readonly<Ref<boolean>>;
  /** The load error shown to the player, if any. */
  error: Readonly<Ref<unknown>>;
  /** Whether the view renders a map canvas at all. */
  canvasShown: Readonly<Ref<boolean>>;
  /** The canvas' tile-art loading state (terrain + building atlases), when it is mounted. */
  loadState: Readonly<Ref<MapLoadState | undefined>>;
  /** Page count of the building-animation atlas, once it starts loading. */
  animLoad: Readonly<Ref<{ loaded: number; total: number } | null | undefined>>;
}

/**
 * Tells the landing intro the map tiles are in, so it can run its exit. That is the case once the view's load
 * settled and either it failed, no canvas will render (join blocked, no plot available: the intro would hold
 * forever), or the canvas finished loading its tile atlases. Shared by LandingView and MapView.
 */
export function useIntroTilesSignal({
  settled,
  error,
  canvasShown,
  loadState,
  animLoad,
}: IntroTilesSignalSources): void {
  // Feeds the intro timeline's per-group page counts, from the same mapping the loading screens use. The totals are
  // known from the atlas manifests' file names, so they are reported up front (an unset state counts 0 of the total):
  // the timeline's denominator is the whole map from the start. A phase that has moved on counts as fully loaded.
  watch(
    () => loadState.value,
    (state) => {
      const counts = mapLoadCounts(state);
      reportIntroLoad('terrain', counts.terrain);
      reportIntroLoad('buildings', counts.buildings);
    },
    { immediate: true },
  );
  watch(
    () => animLoad.value,
    (pages) => {
      if (pages) reportIntroLoad('animations', pages);
    },
    { immediate: true },
  );

  watch(
    () => settled.value && (!!error.value || !canvasShown.value || loadState.value?.phase === 'ready'),
    (tilesLoaded) => {
      if (tilesLoaded) markIntroTilesLoaded();
    },
    { immediate: true },
  );
}
