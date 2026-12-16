import { atlasPageCount } from './atlasManifests';
import type { MapLoadState } from './HexMapRenderer';
import { mapLoadFraction, type LoadCount, type MapLoadGroup } from '../../intro/introLoad';

export interface MapLoadTotals {
  terrain: number;
  buildings: number;
}

let totals: MapLoadTotals | null = null;

/** Total atlas pages per tile group, known from the atlas manifests' file names — fixed per build, so counted once. */
export function mapLoadTotals(): MapLoadTotals {
  totals ??= {
    terrain: atlasPageCount('terrain'),
    buildings: atlasPageCount('buildings-level1') + atlasPageCount('buildings-static'),
  };
  return totals;
}

/**
 * The per-group page counts of a canvas' tile-art load state, over the whole map's totals (terrain and buildings; the
 * animations are reported separately). A phase that has moved on counts as fully loaded. The one mapping the landing
 * intro's timeline and the loading screens read, so they show the same number.
 */
export function mapLoadCounts(
  state: MapLoadState | undefined,
  totals: MapLoadTotals = mapLoadTotals(),
): Record<'terrain' | 'buildings', LoadCount> {
  const full = (group: keyof MapLoadTotals): LoadCount => ({ loaded: totals[group], total: totals[group] });
  const none = (group: keyof MapLoadTotals): LoadCount => ({ loaded: 0, total: totals[group] });
  if (!state) return { terrain: none('terrain'), buildings: none('buildings') };
  if (state.phase === 'terrain') {
    return { terrain: state.pages ?? none('terrain'), buildings: none('buildings') };
  }
  if (state.phase === 'buildings') {
    return { terrain: full('terrain'), buildings: state.pages ?? none('buildings') };
  }
  return { terrain: full('terrain'), buildings: full('buildings') };
}

/** How far the whole map has loaded, 0..1 — the same number as the intro's "loading N %" (see `mapLoadFraction`). */
export function mapLoadStateFraction(state: MapLoadState | undefined, totals: MapLoadTotals = mapLoadTotals()): number {
  const counts: Record<MapLoadGroup, LoadCount | null> = { ...mapLoadCounts(state, totals), animations: null };
  return mapLoadFraction(counts, state?.phase === 'ready');
}
