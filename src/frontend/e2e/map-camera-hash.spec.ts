import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { clickHudMenuEntry } from './helpers';
import { SettlementPage } from './pages';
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
  await SettlementPage.found(page);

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

// A camera anchor arriving while the map is already mounted (a followed link, back/forward) moves the camera.
test('a camera hash that arrives while the map is mounted moves the camera', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await SettlementPage.found(page);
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

const rawCamera = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const { x, y, zoom } = (window.__settlementRenderer() as unknown as { camera: { x: number; y: number; zoom: number } }).camera;
    return { x, y, zoom };
  });
const hashOf = (v: CameraView) => `#q=${v.coord.q}&r=${v.coord.r}&z=${v.zoom.toFixed(2)}`;
async function panMap(page: import('@playwright/test').Page, dx: number, dy: number) {
  const box = (await page.locator('.map-container canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps: 8 });
  await page.mouse.up();
}

// A modal window is a query key on the map's own URL: it holds the camera hash next to it, and neither opening nor closing it
// moves the camera.
test('a window opened over the map keeps the live camera in the URL and leaves the camera in place', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await SettlementPage.found(page);
  await panMap(page, -230, -110);
  await expect
    .poll(async () => new URL(page.url()).hash === hashOf(await cameraView(page)))
    .toBe(true);
  const hash = new URL(page.url()).hash;
  const camera = await rawCamera(page);

  await clickHudMenuEntry(page, 'Guild');
  await page.waitForURL('**/settlement?guild#q=*');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(new URL(page.url()).hash).toBe(hash);
  expect(hash).toBe(hashOf(await cameraView(page)));
  expect(await rawCamera(page)).toEqual(camera);

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const closed = new URL(page.url());
  expect(closed.pathname + closed.search).toBe('/settlement');
  expect(closed.hash).toBe(hash);
  expect(await rawCamera(page)).toEqual(camera);
});

// Opening the window before the debounced hash write has caught up with a pan must not move the camera back to the older hash,
// and the write that follows lands on the window's URL.
test('a window opened right after a pan leaves the camera where the pan ended', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await SettlementPage.found(page);
  await panMap(page, -230, -110);
  const camera = await rawCamera(page);

  await clickHudMenuEntry(page, 'Guild');
  await page.waitForURL('**/settlement?guild*');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await rawCamera(page)).toEqual(camera);
  await expect
    .poll(async () => new URL(page.url()).hash === hashOf(await cameraView(page)))
    .toBe(true);

  // Closing goes back to the entry from before the window, which still holds the hash from before the pan.
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await rawCamera(page)).toEqual(camera);
  await expect
    .poll(async () => new URL(page.url()).hash === hashOf(await cameraView(page)))
    .toBe(true);
});

// A followed link to a window over a map position (`/settlement?report=<id>#q=..&r=..&z=..`) shows the window over the map at that
// camera. Opened like the first test does: a history entry for it, then popstate.
test('a link with a window key and a camera hash shows the window over the map at that camera', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await SettlementPage.found(page);
  const before = await cameraView(page);
  const target = { q: before.coord.q + 4, r: before.coord.r - 3 };
  const hash = `#q=${target.q}&r=${target.r}&z=${before.zoom.toFixed(2)}`;

  await page.evaluate((h) => {
    history.pushState(history.state, '', `/settlement?report=missing-report${h}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, hash);

  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => cameraView(page).then((v) => v.coord)).toEqual(target);
  expect(new URL(page.url()).search).toBe('?report=missing-report');
});

test('an invalid camera hash is ignored', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await SettlementPage.found(page);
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
  await SettlementPage.found(page);
  await expect.poll(() => new URL(page.url()).hash).toMatch(/^#q=-?\d+&r=-?\d+&z=\d+\.\d{2}$/);
  await waitForSettlementRoute(page);
});
