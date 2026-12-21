// Which of the two vendored atlas sets this page session uses: `atlas/` (1x, the default) or `atlas@2x/` (the same pages packed
// from renders at twice the resolution, `meta.scale` "2"), chosen by the "Sharp map art" setting (sharpArtPreference.ts). Read
// once at import and fixed from then on: loaded pages, manifests and the atlas index are cached by path, so switching sets means a
// reload. Vite globs must be string literals, so every atlas glob is written out twice and passed through `pickAtlasSet`.
import { sharpArtPreference } from '../perf/sharpArtPreference';

export const ATLAS_SET_SCALE: 1 | 2 = sharpArtPreference.enabled ? 2 : 1;

export function pickAtlasSet<T>(oneX: T, twoX: T): T {
  return ATLAS_SET_SCALE === 2 ? twoX : oneX;
}
