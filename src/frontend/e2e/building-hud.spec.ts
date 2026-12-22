import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage } from './pages';

/**
 * docs/design/building-hud.md: every own building has a hex dial marker over it (walls excepted), the marker shows more as the
 * map zooms in, the whole HUD switches off and on (icon button, H) and the choice is kept, markers never take the pointer, and
 * while the HUD is on its dial shows a running upgrade, and a construction dial without a building marker is a dial-only marker. What a marker's rows say is
 * unit-tested (buildingHud.test.ts, BuildingHudLayer.test.ts); this is the wiring to the real map.
 */
// DOM and game state only: water and fog pixels cannot change these results (see `mapLayers` in fixtures.ts).
test.use({ mapLayers: { water: false, fog: false } });

test.describe('building HUD', { tag: '@g2' }, () => {
  test('own buildings and bridges get a marker, walls do not', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    // Building info starts off; these check the markers it shows.
    await hud.switchTo('full');

    const farm = (await settlement.findHex({ terrain: 'grass' })).hex;
    await hud.standBuildingAt(farm, 'farm', 1);
    const wall = (await settlement.findHex({ terrain: 'grass' })).hex;
    await hud.standBuildingAt(wall, 'palisade', 1);
    // Demo mode never lays rivers on its own: `withRiver` puts one under the hex it returns, which the bridge then spans.
    const bridge = (await settlement.findHex({ withRiver: true })).hex;
    await hud.standBuildingAt(bridge, 'bridge', 1);

    const owned = await hud.ownedBuildings();
    expect(owned.map((b) => b.type)).toEqual(expect.arrayContaining(['longhouse', 'farm', 'palisade', 'bridge']));
    const withMarker = owned.filter((b) => b.type !== 'palisade' && b.type !== 'palisadegate');

    await expect(hud.markers).toHaveCount(withMarker.length);
    await expect(hud.marker(farm)).toHaveCount(1);
    await expect(hud.marker(bridge)).toHaveCount(1);
    await expect(hud.marker(wall)).toHaveCount(0);
  });

  test('zooming in grows a marker from the bare ring to its level, the dial, the box, then the full box', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    // Building info starts off; these check the markers it shows.
    await hud.switchTo('full');
    const { hex } = await settlement.centreHex();
    // A farm shows a production row, which only the near box spells out ("/h").
    const farm = (await settlement.findHex({ terrain: 'grass' })).hex;
    await hud.standBuildingAt(farm, 'farm', 1);

    // zs = camera zoom / 0.85 (the default); the tiers start at zs 0.51 (level), 0.69 (countdown), 0.91 (box) and 1.3 (full box).
    await settlement.zoomTo(0.35);
    await expect(hud.marker(hex)).toHaveAttribute('data-tier', 'far');
    await expect(hud.dial(hex)).toBeVisible();
    await expect(hud.dialLabel(hex)).toHaveCount(0);
    await expect(hud.box(hex)).toHaveCount(0);

    // The level's larger number still reads where a countdown would not.
    await settlement.zoomTo(0.5);
    await expect(hud.marker(hex)).toHaveAttribute('data-tier', 'level');
    await expect(hud.dialLabel(hex)).toHaveText('1');
    await expect(hud.box(hex)).toHaveCount(0);

    await settlement.zoomTo(0.68);
    await expect(hud.marker(hex)).toHaveAttribute('data-tier', 'dial');
    await expect(hud.dialLabel(hex)).toHaveText('1');
    await expect(hud.box(hex)).toHaveCount(0);

    await settlement.zoomTo(0.85);
    await expect(hud.marker(farm)).toHaveAttribute('data-tier', 'mid');
    await expect(hud.dialLabel(farm)).toHaveText('1');
    await expect(hud.box(farm)).toBeVisible();
    await expect(hud.box(farm).locator('.hud-rows--mid')).toHaveCount(1);
    await expect(hud.box(farm)).not.toContainText('/h');

    await settlement.zoomTo(1.3);
    await expect(hud.marker(farm)).toHaveAttribute('data-tier', 'near');
    await expect(hud.box(farm).locator('.hud-rows--near')).toHaveCount(1);
    await expect(hud.box(farm)).toContainText('/h');
  });

  test('building info starts off, the toggle button and the H key step full, levels only and off, and the choice is kept across a reload', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    const total = (await hud.ownedBuildings()).length;
    // Off until the player switches it on.
    await expect(hud.markers).toHaveCount(0);
    await expect(hud.toggle).toHaveAttribute('data-mode', 'off');
    await expect(hud.toggle).toHaveAttribute('aria-pressed', 'false');

    await hud.toggle.click();
    await expect(hud.toggle).toHaveAttribute('data-mode', 'full');
    await expect(hud.toggle).toHaveAccessibleName('Building info: levels and details (H)');
    await expect(hud.markers).toHaveCount(total);

    // Levels only: every dial stays.
    await hud.toggle.click();
    await expect(hud.toggle).toHaveAttribute('data-mode', 'levels');
    await expect(hud.toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(hud.markers).toHaveCount(total);

    await page.keyboard.press('h');
    await expect(hud.markers).toHaveCount(0);
    await expect(hud.toggle).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.press('h');
    await expect(hud.markers).toHaveCount(total);
    await expect(hud.toggle).toHaveAttribute('data-mode', 'full');

    await page.keyboard.press('h');
    await expect(hud.toggle).toHaveAttribute('data-mode', 'levels');

    // Demo mode keeps the settlement in memory only, so a reload starts a new one: the preference is what must carry over.
    const reloaded = await SettlementPage.found(page);
    await expect(reloaded.hud.toggle).toHaveAttribute('data-mode', 'levels');
    await expect(reloaded.hud.markers).not.toHaveCount(0);

    await page.keyboard.press('h');
    await expect(reloaded.hud.markers).toHaveCount(0);
    await expect(reloaded.hud.toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('a height change (a phone address bar) moves the markers with the map in the same frame', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    await hud.switchTo('levels');
    const { hex } = await settlement.centreHex();
    await expect(hud.dial(hex)).toBeVisible();

    // An observer created after the map's own runs right after it, in the same frame and before the browser paints: what it reads
    // is what the player sees at the new height.
    await page.evaluate((at) => {
      const container = document.querySelector('.map-container')!;
      const marker = document.querySelector<HTMLElement>(`.hud-marker[data-coord="${at.q},${at.r}"]`)!;
      const height = container.clientHeight;
      (window as unknown as { __resized: Promise<unknown> }).__resized = new Promise((resolve) => {
        new ResizeObserver((_entries, observer) => {
          if (container.clientHeight === height) return;
          observer.disconnect();
          const placed = new DOMMatrix(marker.style.transform);
          resolve({ markerY: placed.f, mapY: window.__settlementRenderer!()!.dialScreenPoint(at).y, change: container.clientHeight - height });
        }).observe(container);
      });
    }, hex);
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width, height: height - 64 });
    const resized = await page.evaluate(() => (window as unknown as { __resized: Promise<{ markerY: number; mapY: number; change: number }> }).__resized);
    expect(resized.change).toBe(-64);
    // Markers are placed to a tenth of a pixel.
    expect(Math.abs(resized.markerY - resized.mapY)).toBeLessThan(0.1);
  });

  test("a marker never takes the pointer: its dial means its own building's hex, its box the hex under it", async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    // Building info starts off; these check the markers it shows.
    await hud.switchTo('full');
    const { hex } = await settlement.centreHex();
    await settlement.zoomTo(1.3);
    await expect(hud.marker(hex)).toHaveAttribute('data-tier', 'near');

    // The point on the screen where the marker's dial is drawn: half a tile above the longhouse, i.e. over the hex beside it.
    const dialBox = await hud.dial(hex).boundingBox();
    expect(dialBox).not.toBeNull();
    const at = { x: dialBox!.x + dialBox!.width / 2, y: dialBox!.y + dialBox!.height / 2 };
    // The pointer goes through the marker to the map: the browser hands the event to the canvas, not to the dial.
    expect(await hud.elementTagAt(at)).toBe('CANVAS');

    // Count every tile tooltip that mounts from here on: none may, not even for a frame before the marker's hover lands.
    await expect(settlement.tooltip).toHaveCount(0);
    await page.evaluate(() => {
      const w = window as unknown as { __tooltipMounts: number };
      w.__tooltipMounts = 0;
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.matches('.hex-tooltip')) w.__tooltipMounts++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    // One jump, so the mouse crosses no other hex on the way.
    await page.mouse.move(at.x, at.y);
    // The marker is hovered (it grows): the tile tooltip does not show while it is (it would be a second box beside the HUD's).
    await expect(hud.marker(hex)).toHaveAttribute('style', /scale\((1\.9|2\.)/);
    await expect(settlement.tooltip).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __tooltipMounts: number }).__tooltipMounts)).toBe(0);
    // Nor on the longhouse's own hex, below its dial: the marker shows the details there too.
    const box0 = await settlement.canvasBox();
    await page.mouse.move(box0.x + 5, box0.y + 5);
    await expect(settlement.tooltip).toHaveCount(0);
    // Wait until the marker no longer counts as hovered (it shrinks back), so the jump below starts from a plain map.
    await expect(hud.marker(hex)).toHaveAttribute('style', /scale\(1\.5/);
    const own = await page.evaluate((h) => window.__settlementRenderer().hexCenterScreen(h), hex);
    await page.mouse.move(box0.x + own.x, box0.y + own.y + 12);
    await expect.poll(() => page.evaluate(() => window.__settlementRenderer().hoveredHexKey)).toBe(`${hex.q},${hex.r}`);
    await expect(settlement.tooltip).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __tooltipMounts: number }).__tooltipMounts)).toBe(0);
    await page.mouse.move(at.x, at.y);
    // The map's hovered hex (its outline) is the longhouse's, not the one under the dial.
    const hovered = () => page.evaluate(() => window.__settlementRenderer().hoveredHexKey);
    await expect.poll(hovered).toBe(`${hex.q},${hex.r}`);

    // The box is drawn over the hexes right of the longhouse and takes no pointer: hovering it is the hex under it, the box
    // turns see-through and the longhouse's marker no longer counts as hovered; a click opens the ring of the hex under it.
    const box = await hud.box(hex).boundingBox();
    expect(box).not.toBeNull();
    const onBox = { x: box!.x + box!.width * 0.5, y: box!.y + box!.height / 2 };
    await page.mouse.move(onBox.x, onBox.y, { steps: 4 });
    await expect.poll(hovered).not.toBe(`${hex.q},${hex.r}`);
    await expect(hud.box(hex)).toHaveClass(/hud-marker__box--see-through/);
    const under = (await hovered())!;
    await page.mouse.click(onBox.x, onBox.y);
    await settlement.ring.waitForOpen();
    await expect(page.locator('.hub-sub')).toContainText(under.replace(',', ', '));
  });

  test('while building info is on, the marker dial shows a running upgrade; off, the same dial is a dial-only marker', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    // Building info starts off; these check the markers it shows.
    await hud.switchTo('full');
    const farm = (await settlement.findHex({ terrain: 'grass' })).hex;
    const key = `${farm.q},${farm.r}`;
    await hud.standBuildingAt(farm, 'farm', 1);
    // The number inside the dial shows from the dial tier on (the default framing of a young realm is the far one).
    await settlement.zoomTo(0.85);
    await expect(hud.dialLabel(farm)).toHaveText('1');
    await expect(hud.dialOnlyMarkers).toHaveCount(0);

    await hud.startUpgrade(farm, 'farm', 2);
    // The marker's dial counts down (m:ss, about 8:20 left) instead of showing the level; no dial-only marker doubles it.
    await expect(hud.dialLabel(farm)).toHaveText(/^\d+:\d\d$/);
    expect(await hud.dialOnlyKeys()).not.toContain(key);

    await hud.switchTo('off');
    await expect(hud.markers).toHaveCount(0);
    await expect(hud.dialOnly(farm)).toHaveCount(1);
    await expect(hud.dialOnlyDial(farm).locator('text')).toHaveText(/^\d+:\d\d$/);

    await hud.switchTo('full');
    await expect(hud.dialLabel(farm)).toHaveText(/^\d+:\d\d$/);
    await expect(hud.dialOnly(farm)).toHaveCount(0);
  });

  test('a new build has no building marker, only a dial-only marker with its countdown, whatever the building info switch says', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { hud } = settlement;
    // Building info starts off; these check the markers it shows.
    await hud.switchTo('full');
    const site = (await settlement.findHex({ terrain: 'grass' })).hex;
    await settlement.zoomTo(0.85);
    await hud.startUpgrade(site, 'farm', 1);

    await expect(hud.marker(site)).toHaveCount(0);
    await expect(hud.dialOnly(site)).toHaveCount(1);
    await expect(hud.dialOnlyDial(site).locator('text')).toHaveText(/^\d+:\d\d$/);

    await hud.switchTo('off');
    await expect(hud.markers).toHaveCount(0);
    await expect(hud.dialOnly(site)).toHaveCount(1);
  });
});
