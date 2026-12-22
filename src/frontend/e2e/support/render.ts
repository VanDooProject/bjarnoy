import { expect, type Page } from '@playwright/test';
import { cdpSessionFor } from './cdp';
import { whenFrameRendered } from './renderer';

/**
 * Waits for the map container's own mount-complete signal (`data-map-ready`,
 * set by useHexMapRenderer once HexMapRenderer.mount() resolves) plus one
 * real painted frame past it, instead of a guessed sleep — used by every
 * test that navigates to a view with a HexMapRenderer canvas (landing,
 * settlement, world) before interacting with it.
 */
export async function waitForMapReady(page: Page): Promise<void> {
  await page.locator('.map-container[data-map-ready]').waitFor({ timeout: 15_000 });
  // MapStatusOverlay swallows pointer events while it is up (loading steps,
  // e.g. waiting for the fog mask) — raw page.mouse calls don't auto-wait on
  // actionability, so wait for it to be gone before interacting.
  await page.locator('[data-testid="map-status-overlay"]').waitFor({ state: 'detached', timeout: 15_000 });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))),
  );
}

/**
 * Waits until the map's background building-art load is done (`getLoadState()` reaches `'ready'`).
 *
 * `waitForMapReady` resolves on terrain alone; the building atlases keep streaming in after it, and every page that
 * arrives rebuilds the map and draws it again. On a software-rendered runner each of those draws holds the page's main
 * thread for about a second (the canvas read-back), so a spec that reads the page in short polls while the art is
 * still arriving can see a whole poll window pass without one `page.evaluate` coming back. Specs that measure DOM
 * geometry with tight timeouts wait for this first.
 */
export async function waitForBuildingArt(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__settlementRenderer().getLoadState().phase), {
      message: 'the building art never finished loading',
      timeout: 60_000,
    })
    .toBe('ready');
}

/**
 * Waits until the app is on the settlement route, with or without the camera hash (world mode, `#world...`, does not count).
 *
 * MapView writes the camera into the URL (`/settlement#q=61&r=-2&z=0.22`, see
 * lib/mapCameraHash.ts) a debounce after the view mounts. A bare `'**' + '/settlement'` glob
 * matches the whole URL, hash included, so once that write has happened it never matches
 * again and `waitForURL` hangs to the test timeout: a loaded runner that gets to the wait
 * after the write sees exactly that. The router.push is a same-document navigation, so the
 * `load` wait `waitForURL` adds is already satisfied and not the part that hangs.
 */
export async function waitForSettlementRoute(page: Page): Promise<void> {
  await page.waitForURL(/\/settlement(#q=[^#]*)?$/);
}

/**
 * The map is ready and its building art is in. Until then the "Loading buildings…" bar runs along the map's top
 * edge, also through a see-through dialog over the map, so a screenshot of anything over the map waits for this.
 */
export async function waitForMapLoaded(page: Page): Promise<void> {
  await waitForMapReady(page);
  await waitForBuildingArt(page);
}

/**
 * Waits until no building art and no water mask (`waterMasksPending`: a worker bakes the water mask, another solves the river hexes'
 * flow, the mask atlases decode lazily) is left to land on the map. Call it with the camera at rest.
 *
 * For a spec that asserts the map does **not** draw (`drawnFrames`). All of these draw the map when they land, whatever the spec is
 * doing at that moment, and on two cores the river flow was still out after the first view's art was in. Follow it with
 * `waitForRenderedFrames`: the draw itself comes with the next tick.
 */
export async function waitForMapSettled(page: Page): Promise<void> {
  await waitForBuildingArt(page);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const { buildingArtLoading, waterMasksPending } = window.__settlementRenderer();
          return { buildingArtLoading, waterMasksPending };
        }),
      { message: 'building art or water masks never finished', timeout: 60_000 },
    )
    .toEqual({ buildingArtLoading: false, waterMasksPending: false });
}

/**
 * Waits until the settlement renderer (`window.__settlementRenderer`) has run
 * `frames` more frames of its render loop than when this was called.
 *
 * For a spec that changes something and then looks at the canvas: the loop is
 * paced on a device whose frames are expensive (framePacing.ts) and can drop
 * to about a frame a second on a busy software-rendered runner, so a fixed
 * `waitForTimeout` can end before the change was drawn at all, and a
 * `requestAnimationFrame` wait counts browser frames the paced loop skips.
 * Two frames by default.
 *
 * Waits for the building art first (`waitForBuildingArt`): the art pages that stream in after `waitForMapReady` rebuild
 * the map, so frames counted before the art is in can belong to those rebuilds rather than to the spec's change.
 *
 * The frames are awaited in the page (`whenFrameRendered`, once per frame), not read in an `expect.poll`. Right after
 * the art's final rebuild a frame can hold the page for seconds on a software-rendered runner, and the paced loop is
 * still at its slowest then (framePacing.ts), so a 5 s poll could end with no new frame at all (water-shader.spec.ts
 * on CI, twice: one frame, then none). The wait is in frames; the test's own timeout bounds it.
 */
export async function waitForRenderedFrames(page: Page, frames = 2): Promise<void> {
  await waitForBuildingArt(page);
  await page.evaluate(async (count) => {
    const renderer = window.__settlementRenderer();
    for (let i = 0; i < count; i++) await renderer.whenFrameRendered();
  }, frames);
}

/**
 * A raw frame of the map canvas, for `Buffer.compare` against a later one.
 *
 * Same idea (and the same root cause) as `rectsOf` above: on a software-
 * rendered runner this app's frames take hundreds of milliseconds, and any
 * Playwright API that waits out animation frames pays that price several
 * times over. `locator.screenshot()` is the worst of them — before it
 * captures anything it scrolls the element into view and waits for its box
 * to hold still across consecutive rAFs, so its cost is *frame-rate bound*
 * rather than proportional to the pixels involved. Measured against this
 * view (world map, fog off), at 3 fps under CPU throttling and at the ~4 fps
 * GitHub's 2-vCPU runner manages:
 *
 *   locator.screenshot() .............. 8.2s throttled / 5.07s on CI
 *   page.screenshot({ clip }) ......... 2.9s throttled
 *   Page.captureScreenshot (this) ..... 0.7s throttled
 *
 * 5.07s is what made `world-map-interactions.spec.ts`'s hover test fail on
 * CI: its `expect.poll` has a 5s budget, and a single screenshot ate all of
 * it before the predicate could return even once — a timeout that said
 * nothing about the highlight it was polling for, which the same run's
 * diagnostics showed rendering perfectly well. Going through CDP directly
 * skips the waiting (there is nothing to wait for: the canvas is a
 * fixed, viewport-filling element that never moves) and captures exactly
 * the same pixels.
 *
 * It does wait for one thing: the next frame the map renderer draws (see the
 * comment in the body), which is what makes a shot taken right after an
 * input or a state change show that change.
 */
export async function captureCanvas(
  page: Page,
  box: { x: number; y: number; width: number; height: number },
): Promise<Buffer> {
  // Wait for the renderer to draw a frame that started after this call. The
  // render loop is paced (framePacing.ts) and runs at a frame a second or
  // less on a busy software-rendered runner, while CDP captures whatever the
  // canvas last drew: a shot taken right after a pan or a model change can
  // still show the frame from before it, so a before/after compare came out
  // identical although the camera had moved.
  await whenFrameRendered(page);
  const { data } = await (await cdpSessionFor(page)).send('Page.captureScreenshot', {
    format: 'png',
    clip: { ...box, scale: 1 },
  });
  return Buffer.from(data, 'base64');
}

/** Starts recording main-thread long tasks (durations in ms) from now on; read the worst one with `longestTask`. */
export async function observeLongTasks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as { __longTasks: number[] };
    win.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) win.__longTasks.push(entry.duration);
    }).observe({ type: 'longtask' });
  });
}

/** The longest main-thread task (ms) since `observeLongTasks`, 0 when none was long. */
export function longestTask(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(0, ...(window as unknown as { __longTasks: number[] }).__longTasks));
}
