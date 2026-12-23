import type { Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { AdminTablePage } from './pages';

/**
 * The users table on /admin/users put `display: flex` on its renown and extra-queue-slots `<td>`s. A flex `<td>` is no
 * table cell any more: the browser wrapped both into one anonymous cell under "Renown", so each row showed two inputs
 * there and every later column slid one header to the left ("Extra queue slots" showed the settlement count). jsdom
 * does no layout, so only a real browser sees it: every body cell has to start where its header starts.
 */

const WORLD = { id: 'world-1', name: 'Midgard' };

function adminUser(id: string, userName: string, extraQueueSlots: number, settlementCount: number) {
  return {
    id,
    userName,
    displayName: null,
    role: 'player',
    status: 'active',
    statusReason: null,
    statusChangedAt: null,
    settlementCount,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    isPremium: false,
    twoFactorEnabled: false,
    extraQueueSlots,
  };
}

test('admin users table keeps every cell under its own header', { tag: '@g2' }, async ({ page, adminAuth }) => {
  await adminAuth.login();
  await page.addInitScript((worldId) => localStorage.setItem('bjarnoy.admin.selectedWorldId', worldId), WORLD.id);
  await page.route('**/api/v1/admin/worlds', (route: Route) =>
    route.fulfill({
      json: [
        {
          id: WORLD.id,
          name: WORLD.name,
          status: 'active',
          maxPlayers: 500,
          playerCount: 2,
          speedFactor: 1,
          startsAt: null,
          joinsClosed: false,
          endbossAt: null,
          endbossTriggeredAt: null,
          runState: 'running',
          runStateSince: '2026-01-01T00:00:00Z',
          createdAt: '2026-01-01T00:00:00Z',
          mountainStyle: 'singleTile',
          assetPack: 'default',
          assetPackFrom: null,
          assetPackUntil: null,
          generation: { generationVersion: 1 },
        },
      ],
    }),
  );
  await page.route(`**/api/v1/admin/worlds/${WORLD.id}/renown`, (route: Route) =>
    route.fulfill({ json: [{ userId: 'player-1', renown: 1001298303 }] }),
  );
  await page.route('**/api/v1/admin/users?*', (route: Route) =>
    route.fulfill({
      json: {
        items: [adminUser('player-1', 'astrid', 7, 3), adminUser('player-2', 'bjorn', 1, 1)],
        totalCount: 2,
        page: 1,
        pageSize: 25,
      },
    }),
  );

  await page.goto('/admin/users');
  const table = new AdminTablePage(page);
  await expect(table.rows).toHaveCount(2);
  await expect(table.headerCells.nth(5)).toHaveText(`Renown in ${WORLD.name}`);

  const headerLefts = await table.headerCells.evaluateAll((cells) =>
    cells.map((cell) => Math.round(cell.getBoundingClientRect().left)),
  );
  for (const row of await table.rows.all()) {
    const cellLefts = await row
      .locator('> td')
      .evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().left)));
    expect(cellLefts).toEqual(headerLefts);
  }

  // One renown field per row, and the extra queue slots column holds its own field, not the settlement count.
  const astrid = table.row('astrid');
  await expect(astrid.locator('input.renown-input')).toHaveCount(1);
  await expect(astrid.locator('input.renown-input')).toHaveValue('1001298303');
  await expect(astrid.locator('> td').nth(6).locator('input.extra-queue-slots-input')).toHaveValue('7');
  await expect(astrid.locator('> td').nth(7)).toHaveText('3');

  // The ten-digit renown fits its field.
  const fits = await astrid
    .locator('input.renown-input')
    .evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth);
  expect(fits).toBe(true);
});
