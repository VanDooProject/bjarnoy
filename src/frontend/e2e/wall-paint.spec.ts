import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage, type HexCoord } from './pages';
import { hexCenterScreen } from './support/renderer';

/**
 * Wall painting (premium, docs/design/quick-build.md): with the Palisade as the building last built, Ctrl+drag (or Shift+drag after a Shift+click pick) across hexes lays a
 * line of ghosts, letting go asks to confirm, Confirm builds every green hex and Esc builds nothing. A free account's Ctrl+drag pans the
 * map like a plain drag. The line model and the view's decisions are unit-tested (wallPaintLine.test.ts, MapView.quickBuild.test.ts);
 * this is the wiring through the real renderer, pointer, ring and dialog.
 */
// DOM and game state only: water and fog pixels cannot change these results (see `mapLayers` in fixtures.ts).
test.use({ mapLayers: { water: false, fog: false } });

const RICH = 99_999;

interface Layout {
  /** Two straight runs of three free hexes, and one lone free hex: none of them touches another. */
  runs: [HexCoord[], HexCoord[]];
  lone: HexCoord;
}

async function foundAs(page: Page, adminAuth: { loginAsPlayer: (name: string, opts?: { isPremium?: boolean }) => Promise<void> }, premium: boolean) {
  await adminAuth.loginAsPlayer(premium ? 'wall-premium' : 'wall-free', { isPremium: premium });
  const settlement = await SettlementPage.found(page);
  // The Palisade unlocks at Longhouse 7 and needs a level-5 tower (BuildingCatalogue.cs).
  await settlement.setSettlementLevel(8);
  await settlement.standBuildings([{ type: 'tower', level: 5 }]);
  await settlement.fund(RICH);
  // The demo reports two construction slots and no waiting queue, which would stop a line after two hexes (the queue's room).
  await page.evaluate(() => {
    const world = window.__demoWorld() as { hud: { construction: Record<string, number> } };
    world.hud.construction = { ...world.hud.construction, slots: 10 };
  });
  return settlement;
}

/** Free plain hexes of the realm for the runs and the lone hex, found through the model. */
function findLayout(page: Page): Promise<Layout> {
  return page.evaluate((): Layout => {
    const world = window.__demoWorld() as { model: any; selectedSettlementId: string };
    const model = world.model;
    const settlement = model.getSettlement(world.selectedSettlementId);
    const radius = model.borderRadius(settlement);
    const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
    const free = (c: { q: number; r: number }) => {
      const tile = model.getTile(c.q, c.r);
      return (
        tile.ownerId === world.selectedSettlementId &&
        !tile.buildingType &&
        ['grass', 'forest', 'sand'].includes(tile.terrain) &&
        !model.getRiverTile(c.q, c.r) &&
        !tile.camp &&
        !tile.giant
      );
    };
    const distance = (a: { q: number; r: number }, b: { q: number; r: number }) =>
      Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r));
    const taken: { q: number; r: number }[] = [];
    const apart = (group: { q: number; r: number }[]) => group.every((c) => taken.every((t) => distance(c, t) >= 2));
    const runs: { q: number; r: number }[][] = [];
    let lone: { q: number; r: number } | null = null;
    for (let dq = -radius; dq <= radius; dq++) {
      for (let dr = -radius; dr <= radius; dr++) {
        const start = { q: settlement.q + dq, r: settlement.r + dr };
        if (runs.length < 2) {
          for (let d = 0; d < 6; d++) {
            const run = [0, 1, 2].map((k) => ({ q: start.q + dirs[d]![0]! * k, r: start.r + dirs[d]![1]! * k }));
            if (run.every(free) && apart(run)) {
              runs.push(run);
              taken.push(...run);
              break;
            }
          }
        } else if (!lone && free(start) && apart([start])) {
          lone = start;
        }
      }
    }
    if (runs.length < 2 || !lone) throw new Error('no two free runs of three hexes and a lone hex inside the realm - pick a different demo seed');
    return { runs: [runs[0]!, runs[1]!], lone };
  });
}

/** Builds a Palisade on `hex` through the ring, the way a player does: it is then the building last built. */
async function buildPalisadeViaRing(settlement: SettlementPage, page: Page, hex: HexCoord) {
  await settlement.clickHex(await hexCenterScreen(page, hex));
  await settlement.ring.openBuildCategories();
  await settlement.ring.openCategory('Defence');
  await settlement.ring.click(settlement.ring.child('Palisade').first());
  await expect.poll(() => settlement.buildingTypeAt(hex)).toBe('palisade');
}

/** Ctrl+drag over `hexes` with the real mouse; with `release` false the button stays down. */
async function ctrlDrag(settlement: SettlementPage, page: Page, hexes: HexCoord[], { release = true } = {}) {
  const box = await settlement.canvasBox();
  const points = await Promise.all(hexes.map((h) => hexCenterScreen(page, h)));
  await page.keyboard.down('Control');
  await page.mouse.move(box.x + points[0]!.x, box.y + points[0]!.y);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(box.x + p.x, box.y + p.y, { steps: 6 });
  if (release) {
    await page.mouse.up();
    await page.keyboard.up('Control');
  }
}

test.describe('wall painting for a premium account', () => {
  test('Ctrl+drag over three hexes and Confirm builds the three walls; a second drag and Esc builds nothing', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    const layout = await findLayout(page);
    await buildPalisadeViaRing(settlement, page, layout.lone);
    const dialog = page.getByTestId('wall-paint-confirm');

    await ctrlDrag(settlement, page, layout.runs[0]);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('wall-paint-title')).toHaveText('Build 3 wall hexes');
    // Nothing is ordered before the answer.
    for (const hex of layout.runs[0]) expect(await settlement.buildingTypeAt(hex)).toBeUndefined();
    const before = await settlement.countBuildings();

    await page.getByTestId('wall-paint-confirm-button').click();
    for (const hex of layout.runs[0]) await expect.poll(() => settlement.buildingTypeAt(hex)).toBe('palisade');
    expect(await settlement.countBuildings()).toBe(before + 3);
    await expect(dialog).toBeHidden();

    const afterFirst = await settlement.countBuildings();
    await ctrlDrag(settlement, page, layout.runs[1]);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    for (const hex of layout.runs[1]) expect(await settlement.buildingTypeAt(hex)).toBeUndefined();
    expect(await settlement.countBuildings()).toBe(afterFirst);
  });

  test('Cancel builds nothing either', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, true);
    const layout = await findLayout(page);
    await buildPalisadeViaRing(settlement, page, layout.lone);
    const before = await settlement.countBuildings();

    await ctrlDrag(settlement, page, layout.runs[0]);
    await page.getByTestId('wall-paint-cancel-button').click();

    await expect(page.getByTestId('wall-paint-confirm')).toBeHidden();
    expect(await settlement.countBuildings()).toBe(before);
  });
});

test.describe('wall painting for a free account', () => {
  test('Ctrl+drag pans the map like a plain drag: no dialog, nothing built', async ({ page, adminAuth }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await foundAs(page, adminAuth, false);
    const layout = await findLayout(page);
    await buildPalisadeViaRing(settlement, page, layout.lone);
    const before = await settlement.countBuildings();
    const centre = await hexCenterScreen(page, layout.runs[0][0]!);

    await ctrlDrag(settlement, page, layout.runs[0]);

    await expect(page.getByTestId('wall-paint-confirm')).toHaveCount(0);
    expect(await settlement.countBuildings()).toBe(before);
    // The drag moved the camera: the hex is not where it was.
    expect(await hexCenterScreen(page, layout.runs[0][0]!)).not.toEqual(centre);
  });
});
