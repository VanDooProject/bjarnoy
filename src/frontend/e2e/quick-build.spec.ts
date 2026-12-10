import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage } from './pages';

/**
 * Quick build (premium, docs/design/quick-build.md): Shift+click opens the ring on its build categories, Ctrl+click builds the last
 * building on the hovered hex without a ring, and holding a building's bubble turns the build mode on (a click then builds it).
 * A free account gets none of it: Ctrl+click opens the ring. Decision logic is unit-tested (MapView.quickBuild.test.ts); this is
 * the wiring through the real renderer, pointer and ring.
 */
// DOM and game state only: water and fog pixels cannot change these results (see `mapLayers` in fixtures.ts).
test.use({ mapLayers: { water: false, fog: false } });

const RICH = 99_999;

async function foundAs(page: Page, adminAuth: { loginAsPlayer: (name: string, opts?: { isPremium?: boolean }) => Promise<void> }, premium: boolean) {
  await adminAuth.loginAsPlayer(premium ? 'build-premium' : 'build-free', { isPremium: premium });
  const settlement = await SettlementPage.found(page);
  await settlement.fund(RICH);
  return settlement;
}

/** Builds a Storehouse on `target` through the ring, the way a player does. */
async function buildStorehouseViaRing(settlement: SettlementPage, target: Awaited<ReturnType<SettlementPage['findHex']>>) {
  await settlement.clickHex(target);
  await settlement.ring.openBuildCategories();
  await settlement.ring.openCategory('Logistics');
  await settlement.ring.child('Storehouse').first().click();
  await expect.poll(() => settlement.buildingTypeAt(target.hex)).toBe('storagehouse');
}

test.describe('quick build for a premium account', { tag: '@g2' }, () => {
  test('Shift+click on an empty hex opens the ring on the build categories, and Back leads to the root', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    const target = await settlement.findHex({ terrain: 'grass' });

    await page.keyboard.down('Shift');
    await settlement.clickHex(target);
    await page.keyboard.up('Shift');
    await settlement.ring.waitForOpen();

    // The categories are the first ring: no root Build bubble, a category in its place.
    await expect(settlement.ring.category('Logistics')).toBeVisible();
    await expect(settlement.ring.action('Build')).toHaveCount(0);

    await page.locator('.ring-bubble.back').click();
    await settlement.ring.settledLayer();
    await expect(settlement.ring.action('Build').first()).toBeVisible();
    await expect(settlement.ring.category('Logistics')).toHaveCount(0);
  });

  test('a plain click opens the ring on its root', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    await settlement.clickHex(await settlement.findHex({ terrain: 'grass' }));
    await settlement.ring.waitForOpen();
    await expect(settlement.ring.action('Build').first()).toBeVisible();
  });

  test('Ctrl+click builds the building last built on another hex, with no ring', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    const first = await settlement.findHex({ terrain: 'grass' });
    await buildStorehouseViaRing(settlement, first);
    await expect(settlement.ring.bubbles).toHaveCount(0);
    const second = await settlement.findHex({ terrain: 'grass' });
    expect(second.hex).not.toEqual(first.hex);
    const before = await settlement.countBuildings();

    await page.keyboard.down('Control');
    await settlement.clickHex(second);
    await page.keyboard.up('Control');

    await expect.poll(() => settlement.buildingTypeAt(second.hex)).toBe('storagehouse');
    expect(await settlement.countBuildings()).toBe(before + 1);
    await expect(settlement.ring.bubbles).toHaveCount(0);
  });

  test('Ctrl+click on a hex the building cannot go on builds nothing and says why', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    await buildStorehouseViaRing(settlement, await settlement.findHex({ terrain: 'grass' }));
    const centre = await settlement.centreHex();
    const before = await settlement.countBuildings();

    await page.keyboard.down('Control');
    await settlement.clickHex(centre);
    await page.keyboard.up('Control');

    await expect(page.getByTestId('build-refusal')).toHaveText("Can't be built here");
    expect(await settlement.countBuildings()).toBe(before);
    await expect(settlement.ring.bubbles).toHaveCount(0);
  });

  test('holding a building bubble turns the build mode on; a click builds it, Esc turns the mode off', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    const first = await settlement.findHex({ terrain: 'grass' });
    const chip = page.getByTestId('quick-mode-chip');
    const before = await settlement.countBuildings();

    await settlement.clickHex(first);
    await settlement.ring.openBuildCategories();
    await settlement.ring.openCategory('Logistics');
    const storehouse = settlement.ring.child('Storehouse').first();
    await settlement.ring.hover(storehouse);
    await page.mouse.down();
    await expect(chip).toBeVisible();
    await page.mouse.up();

    // The hold only switched the mode on: the ring is gone and nothing was built.
    await expect(settlement.ring.backdrop).toHaveCount(0);
    await expect(chip).toContainText('Build mode: Storehouse');
    expect(await settlement.countBuildings()).toBe(before);

    const second = await settlement.findHex({ terrain: 'grass' });
    await settlement.clickHex(second);
    await expect.poll(() => settlement.buildingTypeAt(second.hex)).toBe('storagehouse');
    await expect(chip).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(chip).toBeHidden();
  });
});

test.describe('quick build for a free account', { tag: '@g2' }, () => {
  test('Ctrl+click opens the ring like a plain click and builds nothing', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, false);
    await buildStorehouseViaRing(settlement, await settlement.findHex({ terrain: 'grass' }));
    const second = await settlement.findHex({ terrain: 'grass' });
    const before = await settlement.countBuildings();

    await page.keyboard.down('Control');
    await settlement.clickHex(second);
    await page.keyboard.up('Control');

    await settlement.ring.waitForOpen();
    await expect(settlement.ring.action('Build').first()).toBeVisible();
    expect(await settlement.countBuildings()).toBe(before);
  });
});
