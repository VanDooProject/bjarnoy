import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { HEAVY_MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage, WorldMapPage } from './pages';
import { RingMenuComponent } from './pages/RingMenuComponent';
import { layoutOverflow } from './support/geometry';
import { hexCenterScreen } from './support/renderer';
import { loginTestUser } from './support/session';

/**
 * Issue: mobile army dispatch. Phones (<=768px) get no ArmyPanel — a 260px
 * status card is too much of a small screen — so dispatching/tracking
 * armies has to work entirely through the ring's "Send army here"/"Attack"
 * bubble, the new `MobileDispatchSheet`, and QueueDrawer's Armies
 * section instead. Store state is seeded via `__demoWorld` the same way
 * army-overlay.spec.ts and queue-drawer.spec.ts do — demo mode has no
 * backend to dispatch against, so nothing overwrites what a test puts in.
 */

const PHONE = { width: 390, height: 844 };

/**
 * The draft/selection fields these tests read, as a plain JSON copy. Returning
 * the Pinia store itself makes Playwright serialize its whole reactive graph,
 * which fails ("object reference chain is too long") once the model holds
 * enough tiles.
 */
function demoWorld(page: Page): Promise<{ dispatchDraft: any; sendPicker: any; selectedArmyId: string | null }> {
  return page.evaluate(() => {
    const world = window.__demoWorld();
    return JSON.parse(
      JSON.stringify({
        dispatchDraft: world.dispatchDraft ?? null,
        sendPicker: world.sendPicker ?? null,
        selectedArmyId: world.selectedArmyId ?? null,
      }),
    );
  });
}

/** A standing army of the open realm on its centre hex: a second source besides the garrison, so the picker stays a choice. */
async function seedStandingArmy(page: Page) {
  await page.evaluate(() => {
    const world = window.__demoWorld() as { model: any; selectedSettlementId: string; armies: unknown[] };
    const home = world.model.getSettlement(world.selectedSettlementId);
    const at = { q: home.q, r: home.r };
    const arrived = new Date(Date.now() - 60_000).toISOString();
    world.armies = [
      {
        id: 'standing-1',
        settlementId: world.selectedSettlementId,
        mission: 'move',
        targetSettlementId: null,
        atHome: false,
        supporting: false,
        position: at,
        provisions: 1_000_000,
        totalSpeed: 2,
        totalUpkeepPerHour: 1,
        visionRadius: 2,
        stacks: [{ unit: 'spearman', count: 5 }],
        movement: { path: [at, at], isReturning: false, departedAt: arrived, arrivesAt: arrived },
      },
    ];
  });
}

async function seedGarrison(page: Page) {
  await page.evaluate(() => {
    const world = window.__demoWorld();
    world.hud.garrison = [{ unit: 'spearman', count: 10 }];
    // The one garrison spot the demo has: the longhouse on the settlement's centre hex.
    const home = world.model.getSettlement(world.selectedSettlementId);
    world.hud.garrisonSpots = [
      { kind: 'longhouse', q: home?.q ?? 0, r: home?.r ?? 0, stacks: [{ unit: 'spearman', count: 10 }], guests: [], holdsLand: true, holdsShips: false },
    ];
  });
}


test.describe('mobile army dispatch', { tag: '@g3' }, () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test('ArmyPanel is not mounted at phone width, in either mode', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);
    await expect(page.locator('.army-panel')).toHaveCount(0);

    await WorldMapPage.enter(page);
    await expect(page.locator('.army-panel')).toHaveCount(0);
  });

  test('tapping an own hex offers "Send army here"; composing plots a route, adds a unit, removes a pin by tap, then cancels', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    await seedGarrison(page);
    const ring = new RingMenuComponent(page);

    const first = await settlement.findHex();
    await settlement.clickHex(first);
    await expect(ring.action('Send army here')).toBeVisible();

    await ring.action('Send army here').click();
    // The ring opens the source picker; the garrison is the only source that can go, so it hands over to the dispatch form on its own.

    const sheet = page.locator('.dispatch-sheet');
    await expect(sheet).toBeVisible();
    // Opens expanded — units still need picking (issue's decision 3: no
    // default selection).
    await expect(sheet.locator('.dispatch-sheet-expanded')).toBeVisible();
    await expect.poll(async () => (await demoWorld(page)).dispatchDraft?.route).toEqual([first.hex]);

    const start = sheet.locator('.primary');
    await expect(start).toBeDisabled();

    // Pick a unit via the stepper's "+".
    await sheet.locator('.unit-stepper-row', { hasText: 'Spearman' }).locator('.stepper-btn').nth(1).click();
    await expect.poll(async () => (await demoWorld(page)).dispatchDraft?.unitCounts.spearman).toBe(1);
    await expect(start).toBeDisabled(); // still demo mode — see the next test's own note

    // Tap a second, distinct hex: the route grows and the ring stays
    // suppressed while composing (the dispatch draft claims the click).
    const second = await page.evaluate((from) => {
      const at = { q: from.q + 2, r: from.r + 1 };
      return { hex: at, screen: window.__settlementRenderer().hexCenterScreen(at) };
    }, first.hex);
    await settlement.clickHex(second);
    await expect.poll(async () => (await demoWorld(page)).dispatchDraft?.route).toEqual([first.hex, second.hex]);
    await expect(ring.bubbles).toHaveCount(0);

    // Tap (not drag) the first pin to remove it. The map slid when the ring opened (it makes room for the full
    // circle), so the pin is where the renderer says it is now, not where `first` found it.
    await settlement.clickHex(
      await hexCenterScreen(page, first.hex),
    );
    await expect.poll(async () => (await demoWorld(page)).dispatchDraft?.route).toEqual([second.hex]);

    // Demo mode always shows the note and keeps Start disabled, even with a
    // unit selected and a destination plotted.
    await expect(sheet).toContainText('Dispatching armies requires the live backend');
    await expect(start).toBeDisabled();

    // Cancel, then confirm the next tap opens the ring again rather than
    // silently re-adding a waypoint to a draft that no longer exists.
    await sheet.locator('.sheet-cancel').click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(async () => (await demoWorld(page)).dispatchDraft).toBeNull();

    await settlement.clickHex(first);
    await expect(ring.action('Send army here')).toBeVisible();
  });

  test('with the send picker open, a tap on the map moves its target there instead of opening the ring', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    await seedGarrison(page);
    await seedStandingArmy(page);
    const ring = new RingMenuComponent(page);

    const first = await settlement.findHex();
    await settlement.clickHex(first);
    await ring.action('Send army here').click();
    await expect(page.locator('.send-picker')).toBeVisible();
    await expect.poll(async () => (await demoWorld(page)).sendPicker?.coord).toEqual(first.hex);

    // A land hex near the first one that sits on screen above the picker sheet (it covers the lower half on a phone), with no
    // army marker over it: in the picker a tap on a marker picks that army instead of reaching the hex.
    const second = await page.evaluate((from) => {
      const renderer = window.__settlementRenderer();
      const markers = renderer as unknown as { armiesAt(screen: { x: number; y: number }, scope: 'all'): string[] };
      const world = window.__demoWorld() as { model: { getTile(q: number, r: number): { terrain: string } } };
      for (const [dq, dr] of [[1, -2], [2, -2], [-1, -1], [2, -3], [0, -2], [1, -1], [-1, -2], [0, -3], [-2, -1], [-2, 0]]) {
        const at = { q: from.q + dq!, r: from.r + dr! };
        if (['sea', 'lake'].includes(world.model.getTile(at.q, at.r).terrain)) continue;
        const screen = renderer.hexCenterScreen(at);
        if (
          screen.x > 40 && screen.x < window.innerWidth - 40 && screen.y > 80 && screen.y < window.innerHeight * 0.45
          && markers.armiesAt(screen, 'all').length === 0
        ) {
          return { hex: at, screen };
        }
      }
      return null;
    }, first.hex);
    expect(second).not.toBeNull();
    await settlement.clickHex(second!);

    await expect.poll(async () => (await demoWorld(page)).sendPicker?.coord).toEqual(second!.hex);
    expect((await demoWorld(page)).sendPicker?.mission).toBe('move');
    await expect(ring.bubbles).toHaveCount(0);
    await expect(page.locator('.send-picker')).toBeVisible();
  });

  test('tapping a rival-owned tile starts an Attack draft targeting it', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    await seedGarrison(page);
    const ring = new RingMenuComponent(page);

    const rival = await page.evaluate(() => {
      const world = window.__demoWorld();
      const home = world.model.getSettlement(world.selectedSettlementId);
      const at = { q: home.q + 6, r: home.r - 3 };
      world.model.registerSettlement({
        id: 'rival-1',
        ownerId: 'rival-1',
        ownerName: 'Ragna',
        name: 'Skarhavn',
        q: at.q,
        r: at.r,
        level: 2,
        resources: {},
        rates: {},
        foundedAt: Date.now(),
      });
      world.model.claimTerritory('rival-1');
      return { at, screen: window.__settlementRenderer().hexCenterScreen(at) };
    });

    const box = await settlement.canvasBox();
    await page.mouse.click(box.x + rival.screen.x, box.y + rival.screen.y);
    await expect(ring.action('Attack')).toBeVisible();

    await ring.action('Attack').click();
    // The ring opens the source picker; the garrison is the only source that can go, so it hands over to the dispatch form on its own.

    await expect(page.locator('.dispatch-sheet')).toBeVisible();
    const draft = await demoWorld(page).then((w) => w.dispatchDraft);
    expect(draft.mission).toBe('attack');
    expect(draft.targetSettlementId).toBe('rival-1');
  });

  test('world mode: a tap opens the ring and stays in world mode', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    const settlement = await SettlementPage.found(page);
    const ring = new RingMenuComponent(page);
    const centre = await settlement.canvasCentre();

    await WorldMapPage.enter(page);
    await page.mouse.click(centre.x, centre.y);

    await expect(page).toHaveURL(/\/settlement#world(&.*)?$/);
    // Only the army action: Build/Upgrade/Info open settlement-only modals.
    await expect(ring.action('Send army here')).toBeVisible();
    await expect(ring.bubbles).toHaveCount(1);
  });

  test('the sheet sits fully on screen above a bottom-docked HUD bar', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    await page.addInitScript(() => window.localStorage.setItem('bjarnoy.hudBarPosition', 'bottom'));
    const settlement = await SettlementPage.found(page);
    await seedGarrison(page);
    const ring = new RingMenuComponent(page);

    const hex = await settlement.findHex();
    await settlement.clickHex(hex);
    await ring.action('Send army here').click();
    // The ring opens the source picker; the garrison is the only source that can go, so it hands over to the dispatch form on its own.

    const sheet = page.locator('.dispatch-sheet');
    await expect(sheet).toBeVisible();

    const bar = page.locator('.hud-bar');
    const barBox = (await bar.boundingBox())!;
    const sheetBox = (await sheet.boundingBox())!;
    expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(barBox.y + 1);

    const overflow = await layoutOverflow(page);
    expect(overflow.pageScrollsSideways).toBe(false);
    expect(overflow.offscreen).toEqual([]);
  });

  test('the sheet is opaque: the map and its labels (the realm badge) never read through it', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    await seedGarrison(page);
    const ring = new RingMenuComponent(page);

    await settlement.clickHex(await settlement.findHex());
    await ring.action('Send army here').click();

    // The dispatch sheet is a PhoneSheet like the Reports sheet; the demo has no reports to open that one with.
    const sheet = page.locator('.dispatch-sheet');
    await expect(sheet).toBeVisible();
    // A see-through colour computes to rgba(...); an opaque one to rgb(...).
    expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  });

  test('QueueDrawer lists a seeded army with its ETA; a row tap selects it and opens its detail; Show on map closes the drawer and centres the camera', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    await SettlementPage.found(page);

    const seeded = await page.evaluate(() => {
      const world = window.__demoWorld();
      const home = world.model.getSettlement(world.selectedSettlementId);
      const at = { q: home.q + 5, r: home.r - 2 };
      world.armies = [
        {
          id: 'army-1',
          settlementId: world.selectedSettlementId,
          mission: 'move',
          targetSettlementId: null,
          atHome: false,
          supporting: false,
          position: at,
          provisions: 10,
          totalSpeed: 4,
          totalUpkeepPerHour: 2,
          stacks: [{ unit: 'spearman', count: 10 }],
          movement: {
            // Almost arrived (59 of 60 minutes travelled) — so the
            // interpolated position (routeProgressAt) is the far hex, not
            // the settlement it departed from, and the row still shows a
            // real countdown rather than "Arriving".
            departedAt: new Date(Date.now() - 3_540_000).toISOString(),
            path: [{ q: home.q, r: home.r }, at],
            cumulativeHours: [0, 1],
            edgeHours: [0, 0.5],
            arrivesAt: new Date(Date.now() + 60_000).toISOString(),
            returnPath: [],
            returnCumulativeHours: [],
            returnEdgeHours: [],
            turnAroundAt: new Date(Date.now() + 60_000).toISOString(),
            returnArrivesAt: new Date(Date.now() + 7_200_000).toISOString(),
            isReturning: false,
          },
        },
      ];
      world.hud.tick += 1;
      return { at };
    });

    const before = await hexCenterScreen(page, seeded.at);
    const canvasBox = (await page.locator('canvas').boundingBox())!;
    const canvasCentre = { x: canvasBox.width / 2, y: canvasBox.height / 2 };
    expect(Math.hypot(before.x - canvasCentre.x, before.y - canvasCentre.y)).toBeGreaterThan(80);

    await page.locator('.queue-drawer-handle').click();
    const armyRow = page.getByTestId('army-row-head').filter({ has: page.locator('[title="Spearman"]') });
    await expect(armyRow).toBeVisible();
    await expect(armyRow.getByTestId('army-row-time')).not.toHaveText('—');

    await armyRow.click();

    await expect.poll(async () => (await demoWorld(page)).selectedArmyId).toBe('army-1');
    await expect(page.locator('#queue-drawer-body')).toHaveAttribute('aria-hidden', 'false');
    // The detail replaces the list; back returns to it.
    await expect(page.getByTestId('army-detail')).toBeVisible();
    await expect(armyRow).toHaveCount(0);
    await page.getByTestId('army-detail-back').click();
    await expect(armyRow).toBeVisible();
    await armyRow.click();

    await page.getByTestId('army-show-on-map').click();

    await expect(page.locator('#queue-drawer-body')).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => (await demoWorld(page)).selectedArmyId).toBe('army-1');
    await expect
      .poll(async () => {
        const after = await hexCenterScreen(page, seeded.at);
        return Math.hypot(after.x - canvasCentre.x, after.y - canvasCentre.y);
      })
      .toBeLessThan(40);
    // Checked once the camera has settled: nothing of the taps reached the map underneath.
    await expect(new RingMenuComponent(page).bubbles).toHaveCount(0);
  });
});
