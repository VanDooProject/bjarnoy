import { expect, test } from './fixtures';
import { HEAVY_MAP_SPEC_TIMEOUT_MS, MAP_SPEC_TIMEOUT_MS } from './budgets';
import { SettlementPage } from './pages';

test.describe('settlement view interactions', { tag: '@g2' }, () => {
  test('hovering a hex renders a highlight that follows the cursor', async ({ page }) => {
    // SettlementPage.found() alone (page load + a real PixiJS/texture mount) can
    // already run close to the global 45s budget under software-rendered
    // headless Chromium, before this test's own interaction — see the
    // panning test's comment below for the same reasoning.
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const box = await settlement.canvasBox();
    const { x: cx, y: cy } = await settlement.canvasCentre();
    // The settlement camera always centres on the longhouse, so hexes at
    // these offsets are reliably on screen regardless of where in the
    // (randomly seeded) world the settlement actually landed — but the
    // zoom picked for a level-1 realm (zoomForFogMargin) is small enough
    // that a much larger offset here used to land right on (or past) the
    // explored ring's edge, which the hex-offset grid's stagger can push
    // either side of depending on the settlement's own axial parity. These
    // offsets are well inside the guaranteed border+explored radius.
    const clip = { x: cx - 130, y: cy - 230, width: 260, height: 220 };

    const tooltip = settlement.tooltip;

    // top-left corner of the canvas is well outside the level-1 border-2
    // realm — a reliable "nothing hovered" baseline (unexplored hexes
    // aren't drawn at all, hover included)
    await page.mouse.move(box.x + 5, box.y + 5);
    await expect(tooltip).toBeHidden();
    const idle = await page.screenshot({ clip });

    // A fixed waitForTimeout here raced the renderer's own frame cadence
    // (CI's software-rendered Chromium doesn't paint on a predictable
    // schedule) — the tooltip mounting is the actual signal the hover took
    // effect, so wait on that instead of guessing how long a frame takes.
    await page.mouse.move(cx, cy - 60, { steps: 6 });
    await expect(tooltip).toBeVisible();
    const hoverA = await page.screenshot({ clip });
    expect(Buffer.compare(idle, hoverA)).not.toBe(0);

    // Position (not text) is what reliably distinguishes the two hovers:
    // two different hexes can share the same terrain label ("Grassland" /
    // "Unclaimed"), but the tooltip is anchored to the hovered hex's own
    // screen coordinates, so a real hex change always moves it.
    const hoverALeft = await tooltip.evaluate((el) => (el as HTMLElement).style.left);
    await page.mouse.move(cx - 45, cy - 15, { steps: 6 });
    await expect(tooltip).not.toHaveCSS('left', hoverALeft);
    const hoverB = await page.screenshot({ clip });
    expect(Buffer.compare(hoverA, hoverB)).not.toBe(0);
  });

  test('the hover follows the camera when the map moves under a still mouse', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    // The building markers off, so the hover is the plain hex under the mouse.
    await settlement.hud.switchTo('off');
    const { x: cx, y: cy } = await settlement.canvasCentre();
    const hovered = () => page.evaluate(() => window.__settlementRenderer().hoveredHexKey);
    await page.mouse.move(cx, cy + 20, { steps: 6 });
    await expect.poll(hovered).not.toBeNull();
    const before = await hovered();

    // The arrow keys pan the map; the mouse does not move.
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(600);
    await page.keyboard.up('ArrowRight');
    // A released key still finishes the rest of its press step, so the camera can keep moving after the keyup:
    // read the hover only once the pan has come to rest, not on its first change.
    await expect.poll(() => page.evaluate(() => window.__settlementRenderer().keyPanning)).toBe(false);
    await expect.poll(hovered).not.toBe(before);
    const afterPan = await hovered();

    // The same hex a mouse move there works out.
    await page.mouse.move(cx + 1, cy + 20);
    await page.mouse.move(cx, cy + 20);
    await expect.poll(hovered).toBe(afterPan);
  });

  test('the onboarding quest tray shows the first quest in the settlement view', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);

    await expect(settlement.questTray).toBeVisible();
    await expect(settlement.questTray).toContainText('Build 3 resource producers');
    await expect(settlement.questTray.getByTestId('quest-progress')).toHaveText('0 of 9');
  });

  test('clicking an empty hex inside the realm places a building', async ({ page }) => {
    // Same reasoning as the hover/panning tests above: SettlementPage.found()
    // plus driving a real click through the render runs close to (and on
    // CI, over) the global 45s budget.
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);

    // A guessed pixel offset from the canvas centre only happens to land on
    // a real hex at one particular zoom/camera framing — zoomForFogMargin
    // picks a much tighter zoom than that for a level-1 realm, so a fixed
    // offset tuned by eyeballing one run is exactly the kind of thing that
    // silently stops landing on a hex when the framing shifts. Instead, ask
    // the model for a real empty hex inside the realm, then ask the
    // renderer's own camera math (__settlementRenderer's hexCenterScreen,
    // set up by SettlementView for exactly this) for that hex's exact
    // screen position — which is what SettlementPage.findHex does.
    //
    // Grass specifically: it takes the Reindeer Herder, which has no
    // longhouse-level gate at all, so a fresh level-1 realm can always
    // actually place it — sand/forest/mountain's own options (Tower,
    // Lumberjack, nothing at all on a mountain) are gated or empty and would
    // make this generic "does the click-to-build flow work" smoke test flaky
    // on whichever terrain the scan happened to hit first.
    const target = await settlement.findHex({ terrain: 'grass' });

    // The model, via the __demoWorld debug hook, is the deterministic
    // "did the build land" signal — a fixed sleep before checking it either
    // wastes time once it's actually placed or, on a loaded CI runner,
    // checks before the async model update has happened.
    const before = await settlement.countBuildings();

    // Issue #16: a hex click no longer opens BuildingModal directly — it
    // opens a RingMenu of contextual actions. Navigation is click-only
    // (clicking "Build" opens the categories, clicking a category opens its
    // buildings; hover only previews a building's card), and the final
    // building choice is a click on the bubble itself.
    await settlement.clickHex(target);

    await settlement.ring.openBuildCategories();

    // Grass's first category is Resource, which opens with the Reindeer Herder.
    //
    // The 2a ring caps itself at two lanes, so drilling *replaces* the root
    // actions with the categories rather than orbiting outside them —
    // `.child` is the outer lane, `.back` the reserved back slot, and what is
    // left is the categories.
    await expect(settlement.ring.categoryBubbles.first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send army here', exact: true })).toHaveCount(0);
    await settlement.ring.openFirstCategory();

    const buildingBubble = settlement.ring.child('Reindeer Herder').first();
    await expect(buildingBubble).toBeVisible();
    await buildingBubble.click();

    await expect.poll(() => settlement.countBuildings(), { timeout: 5_000 }).toBeGreaterThan(before);
  });

  test('placing a lumberjack on a forest hex is a real, terrain-gated building', async ({ page }) => {
    // Same reasoning as the other tests here: SettlementPage.found() plus driving
    // a real click through the render runs close to the global 45s budget.
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);

    // Lumberjack/Quarry only recently gained frontend support (they were
    // previously silently dropped by WorldModel.applyServerSnapshot's
    // RENDERABLE_TYPES whitelist, and had no entry in Tile['buildingType']
    // at all) — this test is the regression guard for that, so it
    // deliberately targets a Forest hex rather than accepting whatever the
    // first buildable hex happens to be (the other placement test's job).
    const target = await settlement.findHex({ terrain: 'forest' });

    expect(await settlement.buildingTypeAt(target.hex)).toBeUndefined();

    await settlement.clickHex(target);

    await settlement.ring.openBuildCategories();

    // Forest only offers what BuildingCatalogue.cs's AllowedTerrain actually
    // permits there — Lumberjack (Resource), since shrines are Grass-only —
    // rather than grass's four-category spread; see SettlementView's
    // categoriesFor (the catalogue's ringCategory). A category with a single building has no
    // second step: the Lumberjack stands on the Build lane in place of its Resource category.
    const lumberjackBubble = settlement.ring.category('Lumberjack').first();
    await expect(lumberjackBubble).toBeVisible();
    await settlement.ring.click(lumberjackBubble);

    await expect.poll(() => settlement.buildingTypeAt(target.hex), { timeout: 5_000 }).toBe('lumberjack');
  });

  test('a shore (sand) hex only offers categories BuildingCatalogue.cs actually allows there', async ({ page }) => {
    // Regression guard: sand used to fall into the same flat "other" bucket
    // as forest/mountain and offer Farm/Lumberjack/Quarry — none of which
    // the backend's AllowedTerrain would ever accept on sand (Farm is
    // Grass-only, Lumberjack Forest-only, Quarry Mountain-only and now
    // closed to new placement altogether). Sand takes only the Tower and the
    // walls: every other building, the military ones included, is Grass-only.
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);

    // Sand only lies on the shore, and a start position keeps two hexes from the sea: a tower (unlocked at longhouse 3,
    // BuildingCatalogue.cs UnlockLevels) pushes the realm onto the beach.
    await settlement.setSettlementLevel(3);
    const reach = await settlement.standTowerTowardCoast();
    const target = await settlement.findHex({ terrain: 'sand', reach });

    await settlement.clickHex(target);

    await settlement.ring.openBuildCategories();

    await expect(settlement.ring.categoryBubbles.first()).toBeVisible();
    const categoryLabels = await settlement.ring.categoryBubbles.allTextContents();
    // Only the Tower and the wall (Defence: grass, forest and sand take a palisade and a gate).
    expect(new Set(categoryLabels)).toEqual(new Set(['Defence']));

    for (const label of categoryLabels) {
      await settlement.ring.openCategory(label);
      await expect(settlement.ring.childBubbles.first()).toBeVisible();
      const buildingLabels = await settlement.ring.childBubbles.allTextContents();
      for (const forbidden of ['Reindeer Herder', 'Farm', 'Pumpkin Farm', 'Lumberjack', 'Quarry', 'Hut', 'Magic Tower']) {
        expect(buildingLabels).not.toContain(forbidden);
      }
      if (label === 'Defence') expect(new Set(buildingLabels.map((l) => l.replace(/\u00AD/g, '')))).toEqual(new Set(['Watchtower', 'Palisade', 'Palisade Gate']));
    }
  });

  test('the hex tooltip hides while hovering a HUD panel on top of the canvas', async ({ page }) => {
    // Issue #100: the canvas is `position: absolute; inset: 0`, covering the
    // whole viewport, so a bounding-rect test in updateHover always passes
    // even when the cursor is actually over an absolutely-positioned HUD
    // overlay like ArmyPanel's `.status-card` (bottom-right corner, z-index
    // above the canvas but below the tooltip) — the tooltip used to keep
    // rendering (and painting over the panel) while the player worked inside
    // it. This is the regression guard for the real hit-test fix
    // (`document.elementFromPoint` in updateHover).
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { x: cx, y: cy } = await settlement.canvasCentre();
    const tooltip = settlement.tooltip;

    // Establish the tooltip actually shows for a plain hex hover first, so
    // the panel check below is a real "it hides" signal rather than the
    // tooltip just never having appeared.
    await page.mouse.move(cx, cy - 60, { steps: 6 });
    await expect(tooltip).toBeVisible();

    // Move onto ArmyPanel's status card, which sits on top of the canvas in
    // the bottom-right corner — the tile "under" it (per the old rect test)
    // would still resolve to a real hex, so this is exactly the panel the
    // bug report calls out.
    await expect(settlement.statusCard).toBeVisible();
    const panelBox = (await settlement.statusCard.boundingBox())!;
    await page.mouse.move(panelBox.x + panelBox.width / 2, panelBox.y + 20, { steps: 6 });
    await expect(tooltip).toBeHidden();

    // Moving back onto the map re-shows it — this isn't a one-way "hover
    // broke" state, the hit test just tracks the real element under the
    // cursor each move.
    await page.mouse.move(cx, cy - 60, { steps: 6 });
    await expect(tooltip).toBeVisible();
  });

  test('panning the settlement view does not error', async ({ page }) => {
    // This test's own footprint is small (a 10-step drag plus two full
    // canvas screenshots), but SettlementPage.found() plus a real drag through
    // the live PixiJS scene has been observed taking 70-90s under
    // software-rendered headless Chromium — most of it genuine page-load
    // and rendering cost (confirmed by profiling: an isolated 10-step
    // mouse-move loop on a blank page takes ~300ms, so it isn't CDP/network
    // overhead). The global 45s default is deliberately tight to catch
    // regressions fast elsewhere; this test and the hover one above are two
    // of the tests that both found a settlement AND drive real interaction
    // through it, so they get more room rather than the whole suite's
    // budget loosened to cover them.
    //
    // This one specifically failed to finish inside 90s on two consecutive
    // real CI runs (once as a bare mouse.move timeout, once as "Element is
    // not attached to the DOM" after a WebGL "GPU stall" warning) despite
    // completing locally in 72-78s both times — CI's run-to-run variance
    // is evidently wider than 90s leaves room for. 120s rather than
    // shrugging this off as a repeat flake.
    test.setTimeout(HEAVY_MAP_SPEC_TIMEOUT_MS);
    const settlement = await SettlementPage.found(page);
    const { x: cx, y: cy } = await settlement.canvasCentre();

    const before = await settlement.screenshot();

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(cx - i * 25, cy - i * 8);
      await page.waitForTimeout(20);
    }
    await page.mouse.up();

    const after = await settlement.screenshot();
    expect(Buffer.compare(before, after)).not.toBe(0);
  });

  // The top HUD bar is an opaque strip over the map: a click anywhere on it
  // that misses a nav link by a few pixels used to fall straight through to
  // the canvas (TopBar.vue's `.hud-bar` was `pointer-events: none`) and
  // select/open whatever hex sat under the bar. Sweep the whole bar and
  // require every point to hit the bar itself or something inside it —
  // never the canvas.
  test('clicks anywhere on the top HUD bar stay in the bar and never reach the map', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await SettlementPage.found(page);

    const bar = page.locator('.hud-bar');
    const barBox = (await bar.boundingBox())!;
    const misses = await page.evaluate(({ x, y, width, height }) => {
      const out: string[] = [];
      for (const fy of [0.2, 0.5, 0.8]) {
        for (let px = x + 2; px < x + width - 2; px += 16) {
          const hit = document.elementFromPoint(px, y + height * fy);
          if (!hit?.closest('.hud-bar')) out.push(`${Math.round(px)},${Math.round(y + height * fy)} -> ${hit?.tagName}.${hit?.className}`);
        }
      }
      return out;
    }, barBox);
    expect(misses).toEqual([]);
  });
});
