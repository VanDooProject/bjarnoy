import { expect, test } from './fixtures';
import { HEAVY_MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage } from './pages';
import { lastArmyOverlayFrame } from './support/renderer';

/**
 * Army markers are hoverable and clickable: the mouse over a foreign marker shows its card (its relation, the way it heads and its exact
 * units, nothing about mission or target), a click opens the army ring (Send army here, Tile) instead of the tile's, and "Tile" turns it
 * into the ring of the hex under the click. Demo mode has no armies and no backend, so one foreign army is seeded through the store
 * (`__demoWorld`), the way army-overlay.spec.ts seeds its armies; the marker is then found where the renderer really drew it.
 */
test.describe('army markers on the settlement map', { tag: '@g3' }, () => {
  test('hovering a foreign marker shows its units, a click opens the army ring, Tile opens the hex ring', async ({ page }) => {
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const box = await settlement.canvasBox();

    await page.evaluate(() => {
      const world = window.__demoWorld();
      const home = world.model.getSettlement(world.selectedSettlementId);
      const from = { q: home.q + 2, r: home.r };
      const to = { q: home.q + 3, r: home.r };
      const now = Date.now();
      world.foreignArmies = [
        {
          id: 'rival-1',
          settlementId: null,
          relation: 'rival',
          isFleet: false,
          position: from,
          movement: {
            departedAt: new Date(now - 3_600_000).toISOString(),
            path: [from, to],
            cumulativeHours: [0, 20],
            edgeHours: [0, 20],
            arrivesAt: new Date(now + 19 * 3_600_000).toISOString(),
          },
          stacks: [
            { unit: 'spearman', count: 30 },
            { unit: 'axeman', count: 20 },
          ],
        },
      ];
    });
    await expect.poll(async () => (await lastArmyOverlayFrame(page)).armies.some((a) => a.id === 'rival-1'), { timeout: 5_000 }).toBe(true);
    const marker = (await lastArmyOverlayFrame(page)).armies.find((a) => a.id === 'rival-1')!;
    // A land army's flag stands on its point, so its body is drawn above it.
    const point = { x: box.x + marker.x, y: box.y + marker.y - 14 };

    await page.mouse.move(point.x - 40, point.y - 30);
    await page.mouse.move(point.x, point.y, { steps: 6 });
    const card = page.getByTestId('army-hover-card');
    await expect(card).toContainText('Rival army');
    await expect(card).toContainText('Marching');
    await expect(card).toContainText('50 men');
    await expect(card).toContainText('Mission and target unknown');

    await page.mouse.click(point.x, point.y);
    const ring = page.getByTestId('army-ring');
    await expect(ring).toBeVisible();
    await expect(ring.getByRole('button', { name: 'Send army here' })).toBeVisible();
    await expect(ring.getByRole('button', { name: 'Tile' })).toBeVisible();
    await expect(page.getByTestId('army-info-card')).toContainText('50 men');

    await ring.getByRole('button', { name: 'Tile' }).click();
    await expect(page.getByTestId('army-ring')).toHaveCount(0);
    await expect(page.locator('.ring-hub')).toBeVisible();
  });
});
