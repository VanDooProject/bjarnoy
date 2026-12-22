import type { Page } from '@playwright/test';
import { DOUBLE_TAP_ZOOM_MS } from '../../src/lib/map/doubleTap';

/**
 * One `page.evaluate` per helper, for the common "ask the renderer one thing"
 * case. The renderer's own surface is typed once in `../globals.d.ts`
 * (`SettlementRendererHook`). An evaluate that mixes the renderer with other
 * in-browser logic stays an evaluate at its call site: splitting it into these
 * helpers would turn one round trip into several (see the cost model in
 * `e2e/AGENTS.md`).
 */

type Hex = { q: number; r: number };

/** Screen point of a hex's centre, by the renderer's own camera maths. */
export function hexCenterScreen(page: Page, hex: Hex): Promise<{ x: number; y: number }> {
  return page.evaluate((h) => window.__settlementRenderer().hexCenterScreen(h), hex);
}

/** Resolves once the renderer has actually drawn a frame (two rAFs do not imply a Pixi render). */
export function whenFrameRendered(page: Page): Promise<void> {
  return page.evaluate(() => window.__settlementRenderer().whenFrameRendered());
}

export function lastArmyOverlayFrame(page: Page): Promise<ArmyOverlayFrameSnapshot> {
  return page.evaluate(() => window.__settlementRenderer().lastArmyOverlayFrame());
}

export function cameraZoom(page: Page): Promise<number> {
  return page.evaluate(() => window.__settlementRenderer().cameraZoom);
}

/**
 * Resolves once a double-tap zoom started before this call has played out: the renderer applies the zoom from its render loop
 * (`tickDoubleTapZoom`), and the first tick at least `DOUBLE_TAP_ZOOM_MS` after the second tap applies the rest of it. So this
 * waits that long in the page, then for the renderer's next tick. Not an `expect.poll` on `cameraZoom`: on a software-rendered
 * runner the frames right after a zoom step can block the page for seconds, and the poll's round trips used up its 5 s before
 * one of them read the camera after that last tick (seen in CI as the zoom unchanged, or stopped part way).
 */
export function whenDoubleTapZoomDone(page: Page): Promise<void> {
  return page.evaluate(async (ms) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await window.__settlementRenderer().whenFrameRendered();
  }, DOUBLE_TAP_ZOOM_MS);
}

/**
 * Draws the buildings a helper just put into the model and resolves once the art of those in view is loaded (or failed to load)
 * and on the map. `waitForBuildingArt` (render.ts) covers only the first view's art. A building family's art is
 * fetched when the map first draws it, and on a software-rendered runner the draw that uploads a new page blocks the page for
 * seconds. A spec that opens the ring in that time sees its layer swap (`data-swapping`) outlast the 5 s assertion. The last frame
 * waited for is the one after the upload: a frame counts as rendered before the page is done with it.
 */
export function whenBuildingArtDrawn(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const renderer = window.__settlementRenderer();
    renderer.forceRebuild();
    do await renderer.whenFrameRendered();
    while (renderer.buildingArtLoading);
    await renderer.whenFrameRendered();
    await renderer.whenFrameRendered();
  });
}

/**
 * Resolves once the map's label overlay (the settlement name badge) stands at its final opacity: gone while a ring menu or a phone
 * drawer is open, else fully back. The renderer fades the overlay from its render loop (`easeAlpha`), so `document.getAnimations()`
 * does not know about the fade, and it lasts longer on a slow runner. A see-through window over the map shows it: a badge at 99.8 %
 * behind the training window is a different screenshot. At least one frame is waited for first, since a fade only starts with it.
 * For specs with HUD motion off or reduced: with it on, a badge under the ring also fades on its own, which this does not wait for.
 */
export function whenMapLabelsSettled(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const renderer = window.__settlementRenderer();
    const labels = document.querySelector('[data-testid="map-labels"]')!;
    do await renderer.whenFrameRendered();
    while (!['0', '1'].includes(getComputedStyle(labels).opacity));
  });
}
