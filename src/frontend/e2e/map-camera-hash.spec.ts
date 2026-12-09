import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { clickHudMenuEntry, foundSettlement } from './helpers';
import { waitForMapReady, waitForSettlementRoute } from './support/render';

type CameraView = { coord: { q: number; r: number }; zoom: number };
const cameraView = (page: import('@playwright/test').Page) =>
  page.evaluate(
    () => window.__settlementRenderer().cameraView,
  );

// The settlement view keeps its camera in the URL hash. Demo mode keeps its world in memory, so a
// reload would land on the landing page; leaving the map and opening its link again mounts a
// fresh MapView that reads the same hash a reload would.
test('panning writes the camera into the URL hash and a fresh map view restores it', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);

  const box = (await page.locator('.map-container canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 220, cy - 120, { steps: 8 });
  await page.mouse.up();

  // The hash trails the camera by a debounce: wait until it names where the camera ended up.
  const hashOf = (v: CameraView) => `#q=${v.coord.q}&r=${v.coord.r}&z=${v.zoom.toFixed(2)}`;
  await expect
    .poll(async () => new URL(page.url()).hash === hashOf(await cameraView(page)))
    .toBe(true);
  expect(page.url()).toMatch(/\/settlement#q=-?\d+&r=-?\d+&z=\d+\.\d{2}$/);
  const saved = await cameraView(page);
  const hash = new URL(page.url()).hash;

  await page.locator('.hud-nav > a.link', { hasText: 'Docs' }).click();
  await page.waitForURL('**/docs');
  // Leaving through the router rewrites the history entry's URL without the hash, so open the link
  // the way the router sees a followed one: a history entry for it, then popstate.
  await page.evaluate((h) => {
    history.pushState(history.state, '', `/settlement${h}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, hash);
  await page.waitForURL('**/settlement#q=*');
  await waitForMapReady(page);

  await expect.poll(() => cameraView(page).then((v) => v.coord)).toEqual(saved.coord);
  expect((await cameraView(page)).zoom).toBeCloseTo(saved.zoom, 1);
});

// Regression: MapView's watcher on the displayed route's hash read `route.hash` off the ref `useDisplayedRoute()` returns, which is
// undefined, so a camera anchor arriving while the map was already mounted (a report's "show on map" link behind a modal) never moved it.
test('a camera hash that arrives while the map is mounted moves the camera', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);
  const before = await cameraView(page);
  const target = { q: before.coord.q + 4, r: before.coord.r - 3 };

  await page.evaluate(
    ({ q, r, z }) => {
      window.location.hash = `q=${q}&r=${r}&z=${z}`;
    },
    { ...target, z: before.zoom },
  );

  await expect.poll(() => cameraView(page).then((v) => v.coord)).toEqual(target);
});

// Regression: opening a modal stashed the router's own path as the page behind it, whose hash is that of the last navigation, not
// the camera the map wrote since (history.replaceState, past the router). A reload of the modal then put the map back elsewhere.
// Reading the live hash back must also leave the camera where it is, not snap it to the hex centre the hash names.
// It starts from a camera hash the router itself navigated to (what a reload of `/settlement#q=..` gives): closing the modal pops
// back to that entry, whose hash names where the camera was then, and must not move the map back there.
test('a modal opened over the map keeps the live camera behind it and leaves the camera in place', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);
  const start = await cameraView(page);
  // A history entry vue-router adopts as its own, hash included (as on a reload): a popstate without state has it record the URL.
  await page.evaluate(
    ({ q, r, z }) => {
      history.pushState(null, '', `/settlement#q=${q}&r=${r}&z=${z}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    },
    { q: start.coord.q, r: start.coord.r, z: start.zoom.toFixed(2) },
  );
  await expect.poll(() => page.evaluate(() => (history.state as { current?: string } | null)?.current)).toMatch(/^\/settlement#q=/);
  const rawCamera = () =>
    page.evaluate(() => {
      const { x, y, zoom } = (window.__settlementRenderer() as unknown as { camera: { x: number; y: number; zoom: number } }).camera;
      return { x, y, zoom };
    });

  const box = (await page.locator('.map-container canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 230, cy - 110, { steps: 8 });
  await page.mouse.up();
  const hashOf = (v: CameraView) => `#q=${v.coord.q}&r=${v.coord.r}&z=${v.zoom.toFixed(2)}`;
  await expect
    .poll(async () => new URL(page.url()).hash === hashOf(await cameraView(page)))
    .toBe(true);
  const hash = new URL(page.url()).hash;
  const camera = await rawCamera();

  await clickHudMenuEntry(page, 'Reports');
  await page.waitForURL('**/reports');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => (history.state as { backgroundView?: unknown }).backgroundView)).toBe(`/settlement${hash}`);
  expect(await rawCamera()).toEqual(camera);

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe(hash);
  expect(await rawCamera()).toEqual(camera);
});

// Opening the modal before the debounced hash write has caught up with a pan must not move the camera back to the older hash.
test('a modal opened right after a pan leaves the camera where the pan ended', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);
  const rawCamera = () =>
    page.evaluate(() => {
      const { x, y, zoom } = (window.__settlementRenderer() as unknown as { camera: { x: number; y: number; zoom: number } }).camera;
      return { x, y, zoom };
    });
  const box = (await page.locator('.map-container canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 230, cy - 110, { steps: 8 });
  await page.mouse.up();
  const camera = await rawCamera();

  await clickHudMenuEntry(page, 'Reports');
  await page.waitForURL('**/reports');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await rawCamera()).toEqual(camera);

  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await rawCamera()).toEqual(camera);
});

test('an invalid camera hash is ignored', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);
  const before = await cameraView(page);
  await page.evaluate(() => {
    window.location.hash = 'q=abc&r=1&z=2';
  });
  await page.waitForTimeout(500);
  expect(await cameraView(page)).toEqual(before);
});

// The wait every founding flow ends on must still resolve when it starts after the camera hash was
// written (a loaded runner): a glob without the hash never matches that URL.
test('waiting for the settlement route still resolves once the camera hash is in the URL', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await foundSettlement(page);
  await expect.poll(() => new URL(page.url()).hash).toMatch(/^#q=-?\d+&r=-?\d+&z=\d+\.\d{2}$/);
  await waitForSettlementRoute(page);
});
