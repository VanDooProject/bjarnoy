// Mobile-only HUD bar: collapsed pills cycle stock/rate/max, the collapsed
// bar pulls down into a drawer (Android-notification-shade style), and a
// stored top/bottom docking preference is honoured. Desktop gets none of
// this — see the final test.
//
// Mobile HUD bar rework, phase 2 (owner's annotated screenshot): the
// chevron and the avatar/account-menu leave every phone bar entirely (a
// thin drag handle, `.hud-grip`, replaces the chevron — Profile/Log out move
// into the drawer's own account section); the anonymous ReturningPlayerMenu
// trigger only moves into the drawer on a bar that also carries
// ResourceBar (in-game), since that's the one case it would push pills
// off — everywhere else (docs-style pages) it stays inline, just shrunk to
// a single compact line. Pills themselves must never be half-cut: the old
// horizontal scroller is gone, and each pill's fill-track can never be wider
// than the numbers text above it.
//
// Mobile HUD bar rework, phase 3 (owner's decision): the row must never wrap
// onto a second line either — a wrapped population pill at 320px with the
// drawer open was flagged as bad, not fixed by giving it more room. With no
// second line to fall back to, the row instead switches every pill to short
// "k"/"M" notation together (`lib/hud/compactNumber.ts`) once full notation
// genuinely doesn't fit, and pills spread evenly across the bar's full width
// (centred within their own equal-width slot) instead of packing to the
// left.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MAP_SPEC_TIMEOUT_MS } from './budgets';
import { openHudDrawer } from './support/hud';
import { loginTestUser } from './support/session';
import { SettlementPage } from './pages';

// DOM and game state only: water pixels cannot change these results (see `mapLayers` in fixtures.ts).
test.use({ mapLayers: { water: false } });

/**
 * ResourceBar.vue mounts hidden `.resource-bar` clones alongside the real
 * one purely to measure whether a row would fit (`data-measure` on their
 * roots: the collapsed phone row, and on desktop the full desktop row) — off-screen (`position: fixed`, far outside the viewport) and
 * `aria-hidden`/`inert`, but still real DOM sharing the same classes, so
 * every locator below that means "the pills the player actually sees" has
 * to exclude it explicitly or it silently doubles counts and pulls
 * bounding-box assertions off into space.
 */
const REAL_BAR = '.resource-bar:not([data-measure])';

/**
 * Every `.resource-bar .resource` box must lie fully inside `.hud-bar`
 * horizontally (never half-cut), and the pill row itself must not scroll or
 * wrap — a single row, always. Shared by the collapsed and drawer-open
 * (expanded) checks below, at every phone width this spec cares about.
 */
async function expectPillsNotClipped(page: Page): Promise<void> {
  const bar = await page.locator('.hud-bar').boundingBox();
  const row = page.locator(REAL_BAR);
  const overflow = await row.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  const pills = page.locator(`${REAL_BAR} .resource`);
  const count = await pills.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const pillBox = await pills.nth(i).boundingBox();
    expect(pillBox).not.toBeNull();
    expect(pillBox!.x).toBeGreaterThanOrEqual(bar!.x - 1);
    expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(bar!.x + bar!.width + 1);
  }
}

/**
 * A mouse drag from (x, fromY) to (x, toY) in `steps` moves `msPerStep`
 * apart, then released where it ended, with explicit event timestamps
 * (CDP `Input.dispatchMouseEvent`). useHudDrawer reads release speed from
 * the events' own `timeStamp`s, so a `page.mouse` drag's speed is whatever
 * pace the runner happens to deliver its moves at: anything from ~7ms to
 * hundreds of ms apart. A short drag then counts as a flick on a fast run
 * and not on a slow one. Fixed timestamps make the speed part of the test.
 */
async function timedMouseDrag(page: Page, x: number, fromY: number, toY: number, steps: number, msPerStep: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const t0 = Date.now() / 1000;
  const at = (ms: number) => t0 + ms / 1000;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: fromY, timestamp: at(0) });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: fromY, button: 'left', buttons: 1, clickCount: 1, timestamp: at(0) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y: fromY + ((toY - fromY) * i) / steps,
      button: 'left',
      buttons: 1,
      timestamp: at(i * msPerStep),
    });
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: toY, button: 'left', buttons: 0, clickCount: 1, timestamp: at(steps * msPerStep) });
  await cdp.detach();
}

/** Each pill's `.fill-track` must never be wider than its own `.numbers`/`.numbers-compact` text above it. */
async function expectFillTracksMatchNumbers(page: Page): Promise<void> {
  const pills = page.locator(`${REAL_BAR} .resource`);
  const count = await pills.count();
  expect(count).toBeGreaterThan(0);
  // Both widths are read in one evaluate (same frame) and polled: two separate
  // boundingBox() calls can straddle a relayout — the bar switching notation
  // after a viewport resize (ResourceBar's async updateFit), or a value
  // ticking — and compare a track from one layout with text from the next.
  await expect
    .poll(() =>
      pills.evaluateAll((els) =>
        Math.max(
          ...els.map(
            (el) =>
              el.querySelector('.fill-track')!.getBoundingClientRect().width -
              el.querySelector('.numbers, .numbers-compact')!.getBoundingClientRect().width,
          ),
        ),
      ),
    )
    .toBeLessThanOrEqual(1);
}

/** Owner's decision, phase 3: the row must never wrap — every pill's own top edge must land on the same line. */
async function expectSingleRow(page: Page): Promise<void> {
  const pills = page.locator(`${REAL_BAR} .resource`);
  const count = await pills.count();
  expect(count).toBeGreaterThan(1);
  const tops = await Promise.all(
    Array.from({ length: count }, (_, i) => pills.nth(i).boundingBox().then((box) => box!.y)),
  );
  const first = tops[0];
  for (const top of tops) expect(top).toBeCloseTo(first, 0);
}

/**
 * Owner: pills evenly distributed across the bar's full width — the same
 * visible gap before the first pill, between every pair, and after the last
 * (the row is `justify-content: space-evenly`), and never so small that the
 * pills read as stuck together (the row switches to short notation, and as
 * a last resort a smaller font, before that happens).
 */
async function expectPillsEvenlySpaced(page: Page): Promise<void> {
  const gaps = await page.locator(REAL_BAR).evaluate((row) => {
    const r = row.getBoundingClientRect();
    const pills = Array.from(row.children).map((el) => el.getBoundingClientRect());
    const out = [pills[0].left - r.left];
    for (let i = 1; i < pills.length; i++) out.push(pills[i].left - pills[i - 1].right);
    out.push(r.right - pills[pills.length - 1].right);
    return out;
  });
  expect(gaps.length).toBeGreaterThan(2);
  // Evenly spread *across the screen*, not just within the row: the row's
  // own box can end short of the bar (a leftover empty element beside it
  // once pushed the pills left of centre while their in-row gaps still
  // looked perfectly even), so also require the first pill's distance from
  // the screen's left edge to match the last pill's from the right edge.
  const screen = await page.locator(REAL_BAR).evaluate((row) => {
    const pills = Array.from(row.children).map((el) => el.getBoundingClientRect());
    return { left: pills[0].left, right: window.innerWidth - pills[pills.length - 1].right };
  });
  expect(Math.abs(screen.left - screen.right), `screen edges L=${Math.round(screen.left)} R=${Math.round(screen.right)}`).toBeLessThanOrEqual(2);
  const min = Math.min(...gaps);
  const max = Math.max(...gaps);
  expect(max - min, `gaps ${gaps.map(Math.round).join(',')}`).toBeLessThanOrEqual(2);
  expect(min, `gaps ${gaps.map(Math.round).join(',')}`).toBeGreaterThanOrEqual(6);
}

test.describe('mobile HUD bar', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('tapping any collapsed pill cycles ALL pills together, fill bar always visible', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    // Fake the clock once the settlement is up, so ResourceBar.vue's own
    // 6s auto-revert timer (`AUTO_REVERT_MS`, see `cycle()`) can never
    // silently fire between two of this test's own taps/assertions on a
    // slow run and flip a later assertion's stage out from under it — this
    // test asserts the *tap-driven* cycle, not the timer, which gets its
    // own dedicated test below. Real time still flows normally through
    // login/navigation/founding; only pauses after `pauseAt` below. Pausing
    // at a Node-side `Date.now()` (rather than reading the page's own) plus
    // a generous 60s buffer avoids a "cannot fast-forward to the past"
    // race: the fake clock keeps pace with real elapsed time while running,
    // so a timestamp captured moments earlier can already be behind it by
    // the time `pauseAt` actually resolves, especially under CI/sandbox
    // load. A 60s jump is free here — no timer is pending yet (nothing has
    // been tapped), so nothing fires during it.
    await page.clock.install();
    await loginTestUser(page);
    await SettlementPage.found(page);
    await page.clock.pauseAt(Date.now() + 60_000);

    const pills = page.locator(`${REAL_BAR} .resource--compact`);
    await expect(pills.first()).toBeVisible();

    const wood = pills.nth(0);
    const stone = pills.nth(1);

    await expect(wood.locator('.value-compact')).not.toContainText('/h');
    await expect(wood.locator('.fill-track')).toBeVisible();

    await wood.click();
    await expect(wood.locator('.value-compact')).toContainText('/h');
    // Tapping wood switched stone too — they move together, in sync.
    await expect(stone.locator('.value-compact')).toContainText('/h');
    await expect(wood.locator('.fill-track')).toBeVisible();

    // A tap on a *different* pill still advances the one shared stage — the
    // cap stage now reads the same "/{n}" the expanded view's cap line
    // shows (owner's call), not a "max ..." label.
    await stone.click();
    await expect(wood.locator('.value-compact')).toContainText('/');
    await expect(stone.locator('.value-compact')).toContainText('/');
    await expect(wood.locator('.value-compact')).not.toContainText('/h');
    await expect(wood.locator('.fill-track')).toBeVisible();

    await wood.click();
    await expect(wood.locator('.value-compact')).not.toContainText('/h');
    await expect(wood.locator('.value-compact')).not.toContainText('/');
  });

  test('collapsed pills return to stock after 6s without a tap', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    // Same fake-clock approach as the cycling test above (see its comment
    // for why `pauseAt` uses a Node-side timestamp): real time through
    // founding, then paused so the 6s auto-revert timer only ever advances
    // under this test's own explicit control, never wall-clock speed.
    await page.clock.install();
    await loginTestUser(page);
    await SettlementPage.found(page);
    await page.clock.pauseAt(Date.now() + 60_000);

    const wood = page.locator(`${REAL_BAR} .resource--compact`).nth(0);
    await expect(wood.locator('.value-compact')).not.toContainText('/h');

    await wood.click();
    await expect(wood.locator('.value-compact')).toContainText('/h');

    // A tap within the 6s window keeps the shared stage — at 5s elapsed
    // (still short of AUTO_REVERT_MS) it must still read the rate.
    await page.clock.fastForward(5000);
    await expect(wood.locator('.value-compact')).toContainText('/h');

    // Past the full 6s without another tap, the shared stage reverts to
    // stock on its own (ResourceBar.vue's `cycle()`/`revertTimer`).
    await page.clock.fastForward(1500);
    await expect(wood.locator('.value-compact')).not.toContainText('/h');
    await expect(wood.locator('.value-compact')).not.toContainText('/');
  });

  test('dragging the collapsed bar down opens the pull-down drawer, dragging up closes it', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    const bar = page.locator('.hud-bar');
    const box = (await bar.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 220, { steps: 10 });
    await page.mouse.up();

    // Assert on the drawer's own actual height, not its content's mere
    // presence in the DOM — a child inside `overflow: hidden` still reports
    // a non-zero bounding box to Playwright's visibility check even while
    // the parent has clipped it down to 0, which would make this pass
    // whether or not the drag actually opened anything.
    await expect(async () => {
      const openBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(openBox.height).toBeGreaterThan(100);
    }).toPass();
    // The close drag below is laid out from the open drawer's own box, so
    // that box has to be the drawer's resting open height, not a frame of
    // its open animation (TopBar.vue's `height 180ms ease`, which
    // `reducedMotion` doesn't touch: it's an inline transition). The check
    // above can't tell the two apart — the drawer is already ~220px tall
    // the instant the drag releases, before it animates the rest of the
    // way. Measured mid-animation (say 220 of 472px), the close drag only
    // covers that much, releases with the drawer still past the 30% open
    // threshold, and whether it closes then rests on the last of its 10
    // steps alone happening to arrive fast enough to count as a flick —
    // which a busy renderer's frame-delayed pointermove doesn't. That's
    // the CI flake (drawer stuck at 472px). Wait for the transition itself
    // to finish instead.
    await expect.poll(() => page.locator('.hud-drawer').evaluate((el) => el.getAnimations().length)).toBe(0);
    await expect(page.locator('.hud-drawer .drawer-links')).toBeVisible();
    // ResourceBar's pills switch to their expanded (desktop-style stacked)
    // rendering while the drawer is open, instead of the collapsed
    // single-line cycle — that stacked content happens to still fit inside
    // the same 64px bar with room to spare, so the bar's own height is not
    // guaranteed to grow (TopBar.vue's dynamic height measurement is a
    // safety net for if it ever doesn't, not something to assert on here).
    // Finding E-g: a plain `expandedBarBox.height >= box.height` here would
    // be vacuously true (the bar can only grow, never shrink, once the
    // drawer opens) and catch nothing — assert on the actual expanded
    // markup/class instead.
    const expandedBarBox = (await page.locator('.hud-bar').boundingBox())!;
    await expect(page.locator(`${REAL_BAR}.expanded`)).toBeVisible();
    await expect(page.locator('.resource--compact')).toHaveCount(0); // expanded, not the single-line cycle
    await expect(page.locator('.hud-bar .resource .rate').first()).toBeVisible();

    // Closing drags from within the now-open drawer itself, not from the
    // collapsed bar's own position — the bar (and its grip) stays pinned to
    // the screen's physical top edge even while open, so there is no room
    // above it to keep dragging "up" from there (exactly like a real
    // fingertip can't move past the top bezel). The open drawer has real
    // travel space below the bar instead.
    const openBox = (await page.locator('.hud-drawer').boundingBox())!;
    const closeX = openBox.x + openBox.width / 2;
    const closeStartY = openBox.y + openBox.height - 20;
    await page.mouse.move(closeX, closeStartY);
    await page.mouse.down();
    await page.mouse.move(closeX, expandedBarBox.y + expandedBarBox.height + 4, { steps: 10 }); // up to just under the (expanded) bar
    await page.mouse.up();

    // Closed height is a hairline border, not necessarily an exact "0px" —
    // what matters is the drawer container itself has collapsed back down
    // (its content is clipped by `overflow: hidden`, see TopBar.vue).
    await expect(async () => {
      const closedBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(closedBox.height).toBeLessThanOrEqual(2);
    }).toPass();
    // The bar itself shrinks back down and the single-line cycle returns.
    await expect(async () => {
      const collapsedBarBox = (await page.locator('.hud-bar').boundingBox())!;
      expect(collapsedBarBox.height).toBeCloseTo(box.height, 0);
    }).toPass();
    await expect(page.locator(`${REAL_BAR} .resource--compact`).first()).toBeVisible();
  });

  test('releasing short of the open threshold snaps the drawer back closed', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    const box = (await page.locator('.hud-bar').boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // 20px, well short of the ~30% threshold, at 0.1px/ms: far below the
    // 0.5px/ms flick speed (useHudDrawer's FLICK_VELOCITY_PX_MS), so only
    // the distance decides.
    await timedMouseDrag(page, x, y, y + 20, 5, 40);

    await expect(async () => {
      const closedBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(closedBox.height).toBeLessThanOrEqual(2);
    }).toPass();
  });

  test('a fast flick of the same short distance opens the drawer', async ({ page }) => {
    // The counterpart of the test above: the same 20px, but at 1px/ms, past
    // the flick speed. Speed, not distance, is what differs, so the test
    // above passing means a slow short drag snaps back, not that flicks
    // never register.
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    const box = (await page.locator('.hud-bar').boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await timedMouseDrag(page, x, y, y + 20, 5, 4);

    await expect(async () => {
      const openBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(openBox.height).toBeGreaterThan(100);
    }).toPass();
  });

  test('a stored bottom docking preference lands the bar at the bottom edge', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.addInitScript(() => window.localStorage.setItem('bjarnoy.hudBarPosition', 'bottom'));
    await loginTestUser(page);
    await SettlementPage.found(page);

    const bar = page.locator('.hud-bar');
    await expect(bar).toHaveClass(/hud-bar--bottom/);

    const barBox = (await bar.boundingBox())!;
    expect(barBox.y).toBeGreaterThan(700); // near the bottom of an 844px-tall viewport

    // ArmyPanel isn't mounted on phones any more; the bottom-anchored
    // panel that must clear a bottom-docked bar is now MobileDispatchSheet —
    // see mobile-army-dispatch.spec.ts's "sits fully on screen above a
    // bottom-docked HUD bar".
    await expect(page.locator('.army-panel')).toHaveCount(0);
  });

  // Owner's annotated screenshot: the chevron and the avatar/account trigger
  // must not be in the in-game phone bar at all, and no pill may sit
  // half-cut at the bar's edge — see this file's own top-of-file comment.
  test('the in-game phone bar is resource pills only: no avatar, no account trigger, no locale switcher, a clear grip handle', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    // All three stay mounted (HudNav.vue/LocaleSwitcher.vue hide them with a
    // plain CSS media query, not a `v-if`) — a DOM-presence check like
    // `toHaveCount(0)` would pass for the wrong reason here, so assert on
    // actual visibility instead (same reasoning as the existing "no page
    // shows the language switcher outside the drawer" test below).
    await expect(page.locator('.hud-bar .account-menu')).toBeHidden();
    await expect(page.locator('.hud-bar .returning-player-menu')).toBeHidden();
    await expect(page.locator('.hud-bar .locale-switcher')).toBeHidden();

    const grip = page.locator('.hud-grip');
    await expect(grip).toBeVisible();
    const gripBox = (await grip.boundingBox())!;
    const pills = page.locator(`${REAL_BAR} .resource`);
    const count = await pills.count();
    for (let i = 0; i < count; i++) {
      const pillBox = (await pills.nth(i).boundingBox())!;
      const overlaps = !(
        gripBox.x + gripBox.width <= pillBox.x
        || pillBox.x + pillBox.width <= gripBox.x
        || gripBox.y + gripBox.height <= pillBox.y
        || pillBox.y + pillBox.height <= gripBox.y
      );
      expect(overlaps, `grip must not overlap pill ${i}`).toBe(false);
    }

    await grip.click();
    await expect(async () => {
      const openBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(openBox.height).toBeGreaterThan(100);
    }).toPass();
  });

  test('collapsed pills fit fully inside the bar with no clipping or scrolling, and fill-tracks never overhang their numbers', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    await expectPillsNotClipped(page);
    await expectFillTracksMatchNumbers(page);
    await expectSingleRow(page);
    await expectPillsEvenlySpaced(page);

    // Same checks again once the drawer is open, where ResourceBar switches
    // every pill to its expanded (stacked value/rate/fill) rendering.
    await page.locator('.hud-grip').click();
    await expect(page.locator(`${REAL_BAR}.expanded`)).toBeVisible();
    await expectPillsNotClipped(page);
    await expectFillTracksMatchNumbers(page);
    await expectSingleRow(page);
    await expectPillsEvenlySpaced(page);
  });

  // Owner: short notation only *when needed*. At the suite's default 390px
  // width the default demo numbers fit in full with an even gap in every
  // stage and in the drawer-open row, so nothing may be abbreviated there
  // (a regression that always abbreviates would fail here); short notation
  // itself is exercised below with seeded large numbers at 320px.
  test('at 390px the default numbers stay in full notation in every stage', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    // Same fake-clock approach as the cycling test above (see its comment):
    // this test taps rate -> cap and asserts the cap stage, so ResourceBar's
    // 6s auto-revert must not be able to fire between the two taps on a slow
    // run (reproduced under parallel load: the second tap landed on a
    // reverted stock stage and read "+60/h" instead of "/3,000").
    await page.clock.install();
    await loginTestUser(page);
    await SettlementPage.found(page);
    await page.clock.pauseAt(Date.now() + 60_000);

    const row = page.locator(REAL_BAR);
    const wood = page.locator(`${REAL_BAR} .resource--compact`).nth(0);
    await expect(row).not.toContainText(/\d(k|M)\b/);
    await wood.click(); // rate
    await expect(wood.locator('.value-compact')).toContainText('/h');
    await expect(row).not.toContainText(/\d(k|M)\b/);
    await wood.click(); // cap
    await expect(wood.locator('.value-compact')).toContainText('/3,000');
    await expectPillsEvenlySpaced(page);

    await page.locator('.hud-grip').click();
    await expect(page.locator(`${REAL_BAR}.expanded`)).toBeVisible();
    await expect(page.locator(`${REAL_BAR} .resource`).first().locator('.cap')).toContainText('/3,000');
    await expectPillsEvenlySpaced(page);
  });

  // Regression: with resources reserved for the build queue, the "(N reserved)" hints pushed the row past both screen edges.
  test('reserved amounts never push the pills off the bar, and the open menu does not show them', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await SettlementPage.found(page);
    await page.evaluate(() => {
      window.__demoWorld().hud.reserved = { wood: 60, stone: 50, food: 0, iron: 20 };
    });
    // The dim slice of the fill bar is what still marks them.
    await expect(page.locator(`${REAL_BAR} .fill-reserved`)).toHaveCount(3);
    await expect(page.locator(`${REAL_BAR} .reserved-hint`)).toHaveCount(0);
    await expectPillsNotClipped(page);

    await openHudDrawer(page);
    await expect(page.locator(`${REAL_BAR}.expanded .fill-reserved`)).toHaveCount(3);
    await expect(page.locator(`${REAL_BAR} .reserved-hint`)).toHaveCount(0);
    await expectPillsNotClipped(page);
  });

  test('open menu: pills keep off the screen edge, every row and divider starts on the 16px gutter', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.route('**/api/v1/worlds/joinable', (route) => route.fulfill({
      json: [{
        id: 'world-other', name: 'Vinland', playerCount: 3, maxPlayers: 500, joinable: true, joinableReason: 'none',
        startsAt: null, speedFactor: 1, createdAt: '2026-01-01T00:00:00Z', status: 'active',
      }],
    }));
    await page.route('**/api/v1/worlds/world-other/membership', (route) => route.fulfill({
      json: { worldId: 'world-other', settlementId: null, settlementName: null },
    }));
    await loginTestUser(page);
    await SettlementPage.found(page);
    await openHudDrawer(page);

    const row = (await page.locator(REAL_BAR).boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(12);

    const contentLefts = () => page.locator('.hud-drawer').evaluate((drawer) => {
      const contentLeft = (el: Element) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
      return [...drawer.querySelectorAll('.head, .hud-menu-row, .link, .hud-menu-divider, .drawer-locale, .worlds .row')].map(contentLeft);
    });
    const main = await contentLefts();
    expect(main.length).toBeGreaterThan(8);
    expect([...new Set(main)]).toEqual([16]);

    await page.getByTestId('account-switch-world').click();
    await expect(page.locator('.hud-drawer .worlds .row')).toHaveCount(1);
    expect([...new Set(await contentLefts())]).toEqual([16]);
  });

  test('open menu with the bar docked at the bottom: pills keep off the bottom screen edge', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.addInitScript(() => window.localStorage.setItem('bjarnoy.hudBarPosition', 'bottom'));
    await SettlementPage.found(page);
    await openHudDrawer(page);

    const row = (await page.locator(REAL_BAR).boundingBox())!;
    expect(page.viewportSize()!.height - (row.y + row.height)).toBeGreaterThanOrEqual(12);
  });

  test('drawer account section: logged in shows Profile + Log out, Profile navigates', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    await page.locator('.hud-grip').click();
    const profile = page.locator('[data-testid="drawer-account-profile"]');
    const logout = page.locator('[data-testid="drawer-account-logout"]');
    await expect(profile).toBeVisible();
    await expect(logout).toBeVisible();

    await profile.click();
    await expect(page).toHaveURL(/\/settlement\?profile(#.*)?$/);
  });

  // Regression: the drawer's resting height used to come from the content
  // element's `contentRect` (padding excluded), so it opened ~24px + the
  // bottom inset short and its last row ("Log out") was cut off until scrolled.
  test('opened drawer shows its last row fully, without scrolling', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    await page.locator('.hud-grip').click();
    const drawer = page.locator('.hud-drawer');
    const logout = page.locator('[data-testid="drawer-account-logout"]');
    await expect(logout).toBeVisible();
    await expect.poll(() => drawer.evaluate((el) => el.getAnimations().length)).toBe(0);

    const drawerBox = (await drawer.boundingBox())!;
    const logoutBox = (await logout.boundingBox())!;
    expect(logoutBox.y + logoutBox.height).toBeLessThanOrEqual(drawerBox.y + drawerBox.height);

    const { scrollHeight, clientHeight, scrollTop } = await page
      .locator('.hud-drawer-scroll')
      .evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: el.scrollTop }));
    expect(scrollTop).toBe(0);
    expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
  });

  // The anonymous trigger has no room in the bar itself: it floats as a chip
  // below it, and steps aside while the drawer is
  // open. Its entries (log in, world list) live only on that chip, not in
  // the drawer too.
  test('anonymous: the trigger floats below the bar, and the drawer does not repeat its entries', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await SettlementPage.found(page); // anonymous — no loginTestUser

    const trigger = page.getByTestId('returning-player-trigger');
    await expect(trigger).toBeVisible();
    const [triggerBox, barBox] = [await trigger.boundingBox(), await page.locator('header.hud-bar').boundingBox()];
    expect(triggerBox!.y, 'the trigger sits in the bar').toBeGreaterThanOrEqual(barBox!.y + barBox!.height);
    await page.locator('.hud-grip').click();
    await expect(trigger).toBeHidden();
    await expect(page.locator('.hud-drawer .drawer-links .link').first()).toBeVisible();
    await expect(page.locator('.hud-drawer [data-testid^="drawer-account-"]')).toHaveCount(0);

    await page.locator('.hud-grip').click();
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByTestId('returning-player-login')).toBeVisible();
  });
});

// [BUG] `SettlementPage.found`'s landfall click
// (`OnboardingComponent.claimLandfall`, which asks the renderer for the preview plot's own screen
// coordinate rather than guessing one) times out waiting for
// `__demoWorld().selectedSettlementId` at a 320px-wide viewport — it
// reproduces identically on `main`/this branch's own pre-existing code, with
// none of this PR's HUD-bar changes applied, so it's a real, separate bug in
// the founding flow at that width, not something this spec should paper
// over or fix inline. Founding at the suite's usual 390px width (where it
// works) and resizing down afterward is not a workaround for that bug —
// these tests' own job is only to check the HUD bar's own pill layout at a
// narrow width, not to re-prove founding works at every width, and this way
// the bar still genuinely renders/measures at that width, same as if
// founding itself had happened there.
for (const width of [375, 320]) {
  test.describe(`mobile HUD bar at a narrower phone width (${width}px)`, () => {
    test('collapsed and drawer-open pills still fit fully inside the bar, in a single row, evenly spaced, with no clipping, scrolling, or fill-track overhang', async ({ page }) => {
      test.setTimeout(MAP_SPEC_TIMEOUT_MS);
      await loginTestUser(page);
      await SettlementPage.found(page);
      await page.setViewportSize({ width, height: 568 });

      await expectPillsNotClipped(page);
      await expectFillTracksMatchNumbers(page);
      await expectSingleRow(page);
      await expectPillsEvenlySpaced(page);

      await page.locator('.hud-grip').click();
      await expect(page.locator(`${REAL_BAR}.expanded`)).toBeVisible();
      await expectPillsNotClipped(page);
      await expectFillTracksMatchNumbers(page);
      await expectSingleRow(page);
      await expectPillsEvenlySpaced(page);
    });
  });
}

test.describe('mobile HUD bar short notation', () => {
  test('seeding very large resources forces short "k"/"M" notation at 320px, and the row still fits on one line', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.clock.install();
    await loginTestUser(page);
    const settlement = await SettlementPage.found(page);
    await settlement.setStorageCaps({ wood: 36_000_000, stone: 20_000_000, food: 40_000_000, iron: 10_000_000 });
    await settlement.setResources({ wood: 12_345_678, stone: 9_800_000, food: 15_200_000, iron: 4_300_000 });
    await page.setViewportSize({ width: 320, height: 568 });

    const pills = page.locator(`${REAL_BAR} .resource--compact`);
    // Stock stage (default) — a full "12,345,678" would never fit a 320px
    // pill, so this alone pins that the switch actually happened.
    await expect(pills.first().locator('.value-compact')).toContainText(/[kM]/);
    await expectPillsNotClipped(page);
    await expectFillTracksMatchNumbers(page);
    await expectSingleRow(page);

    // Paused only now, after the seeded values have reached the HUD, so the
    // two taps below can't straddle ResourceBar's 6s auto-revert — same
    // reason as the cycling test's fake clock above.
    await page.clock.pauseAt(Date.now() + 60_000);
    await pills.first().click(); // rate
    await pills.first().click(); // cap
    await expect(pills.first().locator('.value-compact')).toContainText(/\/[\d.,]+[kM]/);

    await page.locator('.hud-grip').click();
    await expect(page.locator(`${REAL_BAR}.expanded`)).toBeVisible();
    const expandedWood = page.locator(`${REAL_BAR} .resource`).first();
    await expect(expandedWood.locator('.value')).toContainText(/[kM]/);
    await expect(expandedWood.locator('.cap')).toContainText(/\/[\d.,]+[kM]/);
    await expectPillsNotClipped(page);
    await expectFillTracksMatchNumbers(page);
    await expectSingleRow(page);
  });
});

test('desktop renders no compact pills and no drag grip; the account menu stays inline in HudNav', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await loginTestUser(page);
  await SettlementPage.found(page);

  await expect(page.locator('.resource--compact')).toHaveCount(0);
  await expect(page.locator('.hud-grip')).toHaveCount(0);
  await expect(page.locator('.hud-bar')).not.toHaveClass(/hud-bar--bottom/);
  // Owner's annotated screenshot only asked for these gone on a phone —
  // desktop keeps the avatar inline in HudNav exactly as before.
  await expect(page.locator('.hud-nav .account-menu')).toBeVisible();
});

// Group E (a): desktop — a dropdown anywhere inside the bar must be
// genuinely hit-testable, not merely present in the DOM under a clipped
// scroller (finding #1's own regression), and HudNav must still hug the
// bar's right edge on desktop (finding #2's own regression).
test.describe('desktop dropdowns and nav alignment', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('ReturningPlayerMenu opens and its panel is actually hit-testable at its own centre', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/#no-intro');
    await page.locator('[data-testid="returning-player-trigger"]').click();

    const menu = page.locator('[data-testid="returning-player-menu"]');
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    // Finding #1: `.hud-bar-scroll`'s `overflow-x: auto` used to clip this
    // panel to the scroller's own ~30px height — it would still report a
    // non-zero bounding box (a clipped element's box is unaffected), so the
    // real regression check is whether the point at its own centre actually
    // hit-tests inside it, not merely that Playwright can compute a box for
    // it.
    const hitInsideMenu = await page.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-testid="returning-player-menu"]'),
      centre,
    );
    expect(hitInsideMenu).toBe(true);
  });

  test('HudNav sits flush against the bar\'s right edge, not packed against the middle', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    // A docked page (docs hub) is the simplest way to get a bare
    // TopBar+HudNav on screen with nothing else contending for the row.
    await page.goto('/docs');

    const bar = page.locator('.hud-bar');
    const nav = page.locator('.hud-nav');
    await expect(nav).toBeVisible();
    const barBox = (await bar.boundingBox())!;
    const navBox = (await nav.boundingBox())!;

    // `.hud-bar` has 20px of horizontal padding (see its own `padding: 0
    // 20px`) — finding #2's regression packed HudNav against the *left*
    // side of the trailing flex box instead of the bar's own right edge, so
    // this would have failed by hundreds of pixels, not a rounding error.
    const rightGap = barBox.x + barBox.width - (navBox.x + navBox.width);
    expect(rightGap).toBeLessThanOrEqual(21);
  });
});

// Group E (b)/(c)/(d): the drawer now exists wherever HudNav does (finding
// #8), not just on the in-game map, and must behave correctly there too.
test.describe('mobile HUD drawer on non-map pages', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('on /docs: the grip opens the drawer, its nav links are visible, and tapping one navigates', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/docs');

    // Finding #10: a docs page names itself via `title` and must never get
    // the in-game settlement bubble ("Docs · Lv 1 · 0 hexes").
    await expect(page.locator('.settlement-bubble')).toHaveCount(0);

    const grip = page.locator('.hud-grip');
    await expect(grip).toBeVisible();
    await grip.tap();

    const drawerLinks = page.locator('.hud-drawer .drawer-links .link');
    await expect(drawerLinks.first()).toBeVisible();

    // Finding #8: MobileHudDrawer gained the Home/Landing link that was
    // previously missing entirely — tapping it must actually navigate.
    await page.getByRole('link', { name: 'Landing' }).tap();
    await expect(page).toHaveURL('/');
  });

  // Owner's clarification: a bar with no ResourceBar (every docs-style page)
  // keeps the anonymous ReturningPlayerMenu trigger inline instead of moving
  // it into the drawer — only an in-game bar (ResourceBar present) does
  // that, since only there would the trigger push pills off. The avatar
  // still leaves every phone bar regardless of ResourceBar.
  test('on /docs: the returning-player trigger stays in the bar (compact), and the title still has room', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/docs');

    const trigger = page.locator('.hud-bar [data-testid="returning-player-trigger"]');
    await expect(trigger).toBeVisible();
    await expect(page.locator('.hud-bar .account-menu')).toHaveCount(0);

    // Not crushed to a single-letter ellipsis: with the avatar/chevron gone
    // and the trigger shrunk to one compact line, "Docs" fits with room to
    // spare — its own scrollWidth must not exceed what's actually rendered.
    const title = page.locator('.mobile-title-text');
    await expect(title).toHaveText('Docs');
    const overflow = await title.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  // A longer title (vs. "Docs") makes the "not crushed" regression concrete:
  // /showcase's "Bjarnoy" is exactly the kind of title that used to get
  // ellipsis-cut down to "B…" once the avatar + chevron ate the row's width.
  test('on /showcase: a longer title still renders in full next to the compact trigger', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/showcase');

    await expect(page.locator('.hud-bar [data-testid="returning-player-trigger"]')).toBeVisible();
    const title = page.locator('.mobile-title-text');
    await expect(title).toHaveText('Bjarnoy');
    const overflow = await title.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  // On a phone the language switcher never sits in a bar — the locale
  // already follows the browser, and the bar has no room for it. Every
  // mount outside the HUD drawer hides itself at phone width.
  test('no page shows the language switcher outside the drawer', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    for (const path of ['/#no-intro', '/login', '/register', '/worlds', '/?reports', '/impressum', '/docs', '/docs/tech-tree']) {
      await page.goto(path);
      // The page has rendered (its HUD bar, a standalone page's own switcher,
      // or the bar-less pre-founding map view's floating links), so this can't
      // pass just because nothing is there yet. HUD pages keep the switcher in
      // their dropdown menu, which is closed here.
      await expect(
        page.locator('.hud-bar, .locale-switcher:not(.in-drawer), [data-testid="map-how-to-play"]').first(),
        path,
      ).toBeAttached();
      await expect(page.locator('.locale-switcher:not(.in-drawer):visible'), path).toHaveCount(0);
    }
  });

  test('the drawer carries the language switcher, and it switches the locale', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/docs');
    await page.locator('.hud-grip').tap();

    const switcher = page.locator('.hud-drawer .locale-switcher');
    await expect(switcher).toBeVisible();
    await switcher.getByRole('button', { name: 'DE' }).tap();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  });

  test('the pre-founding landing page gets no grip at all', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await page.goto('/#no-intro');
    await expect(page.locator('.hud-grip')).toHaveCount(0);
    await expect(page.locator('.hud-drawer')).toHaveCount(0);
  });

  test('after a mouse-drag opens the drawer, the very first tap on a link inside navigates', async ({ page }) => {
    test.setTimeout(MAP_SPEC_TIMEOUT_MS);
    await loginTestUser(page);
    await SettlementPage.found(page);

    // Findings #5/#6: a drag's own follow-up synthetic click used to be
    // left unsuppressed on the bar (only the open drawer swallowed it), and
    // touch drags in particular left `suppressNextClick` stuck true with
    // nothing to ever clear it, either of which could eat this first tap.
    const bar = page.locator('.hud-bar');
    const box = (await bar.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 220, { steps: 10 });
    await page.mouse.up();

    await expect(async () => {
      const openBox = (await page.locator('.hud-drawer').boundingBox())!;
      expect(openBox.height).toBeGreaterThan(100);
    }).toPass();

    await page.getByRole('link', { name: /Guild/ }).first().click();
    await expect(page).toHaveURL(/\?guild/);
  });
});

// Group E (e): DemoModeBadge and the settlement bubble must never overlap —
// finding #13's own regression ("Docs · Lv 1 · 0 hexes"-style badge sitting
// on top of "Lv 1 · 17 hexes").
test('demo badge never overlaps the settlement bubble on a phone settlement view', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await page.setViewportSize({ width: 390, height: 844 });
  await loginTestUser(page);
  await SettlementPage.found(page);

  const badge = page.locator('.demo-badge');
  const bubble = page.locator('.settlement-bubble');
  await expect(badge).toBeVisible();
  await expect(bubble).toBeVisible();

  const badgeBox = (await badge.boundingBox())!;
  const bubbleBox = (await bubble.boundingBox())!;
  const overlaps = !(
    badgeBox.x + badgeBox.width <= bubbleBox.x
    || bubbleBox.x + bubbleBox.width <= badgeBox.x
    || badgeBox.y + badgeBox.height <= bubbleBox.y
    || bubbleBox.y + bubbleBox.height <= badgeBox.y
  );
  expect(overlaps).toBe(false);
});

// A bottom-docked bar used to sit on top of the landing page's onboarding
// completion banner on a real phone-height screen (390x664, iPhone 13), so
// "Enter your settlement" couldn't be tapped and onboarding couldn't finish
// — the landing overlays only ever cleared a *top* bar. The founded landing's
// phone bar now floats as top chips regardless of that preference (TopBar's
// `floating`), so the bar can't sit at the bottom there at all any more; this
// keeps guarding that the CTA stays uncovered and tappable with it set.
test('bottom docking never covers the onboarding completion banner', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await page.setViewportSize({ width: 390, height: 664 });
  await page.addInitScript(() => window.localStorage.setItem('bjarnoy.hudBarPosition', 'bottom'));
  await loginTestUser(page);
  const settlement = await SettlementPage.openLanding(page);
  await settlement.onboarding.claimLandfall();
  await settlement.onboarding.placeGuidedBuildings();

  const cta = page.getByTestId('onboarding-continue');
  await expect(cta).toBeVisible();
  const [ctaBox, barBox] = [await cta.boundingBox(), await page.locator('header.hud-bar').boundingBox()];
  const overlaps =
    ctaBox!.y < barBox!.y + barBox!.height && barBox!.y < ctaBox!.y + ctaBox!.height;
  expect(overlaps, 'completion CTA overlaps the HUD bar').toBe(false);
  await cta.click();
  await expect(page).toHaveURL(/\/settlement(#q=[^#]*)?$/);
});

// Group E (f): a bottom-docked bar must not cover the queue handle — finding
// #12's own regression (QueueDrawer never read `--hud-inset-bottom`).
test('bottom docking clears the QueueDrawer handle', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('bjarnoy.hudBarPosition', 'bottom'));
  await loginTestUser(page);
  await SettlementPage.found(page);

  // A minimal seed (mirrors queue-drawer.spec.ts's own seedQueues) — just
  // enough for QueueDrawer to actually mount its handle (it renders nothing
  // at all when there's no queue/garrison/guest to show, per its own
  // `hasAnything` guard).
  await page.evaluate(() => {
    const world = window.__demoWorld() as { hud: { queueFetchedAt: number; queue: unknown[]; construction: { slots: number; slotsUsed: number; maxWaitingOrders: number; waitingOrders: number; maxOrdersPerHex: number; towerLimit: number; towersHeld: number }; tick: number }; selectedSettlementId: string; model: { getSettlement: (id: string) => { q: number; r: number } }; syncHud: () => void; };
    const settlement = world.model.getSettlement(world.selectedSettlementId);
    world.hud.queueFetchedAt = Date.now();
    world.hud.queue = [
      {
        id: 'seed',
        q: settlement.q + 1,
        r: settlement.r,
        building: 'farm',
        targetLevel: 2,
        state: 'building',
        slotCost: 1,
        completesAtGameTime: new Date(Date.now() + 500_000).toISOString(),
        completesInSeconds: 500,
        totalSeconds: 500,
      },
    ];
    world.hud.construction = { slots: 3, slotsUsed: 1, maxWaitingOrders: 3, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 };
    world.hud.tick += 1;
    world.syncHud();
  });

  const bar = page.locator('.hud-bar');
  await expect(bar).toHaveClass(/hud-bar--bottom/);
  const handle = page.locator('.queue-drawer-handle');
  await expect(handle).toBeVisible();

  const barBox = (await bar.boundingBox())!;
  const handleBox = (await handle.boundingBox())!;
  expect(handleBox.y + handleBox.height).toBeLessThanOrEqual(barBox.y);
});

// Group F: on a short phone the drawer's natural content height (the
// ProfileNudge account section, at the very bottom of MobileHudDrawer's
// content) can exceed the space actually available below the bar — the
// drawer used to open at its full, uncapped height regardless, putting its
// bottom off-screen with nothing to scroll it into view. `.hud-drawer-scroll`
// (see TopBar.vue) fixes that: the drawer is capped to the available space
// and its content becomes scrollable.
test('a short phone can scroll the open drawer down to reach the profile nudge', async ({ page }) => {
  test.setTimeout(MAP_SPEC_TIMEOUT_MS);
  // Anonymous — no loginTestUser — same as the "anonymous shows the
  // log-in entry" test above: showProfileNudge (MobileHudDrawer.vue) is
  // gated on `!auth.isAuthenticated`. Same pre-existing-bug reason as the
  // narrower-phone-width loop above (see its own `[BUG]` comment just above
  // it): found at the ambient (wider) viewport first, then resize down —
  // SettlementPage.found's landfall click itself doesn't work yet at a
  // 320px-wide viewport, which is unrelated to this fix.
  await SettlementPage.found(page);
  await page.setViewportSize({ width: 320, height: 568 });

  // Demo mode's player store already has `onboardingComplete: true` once
  // founding completes (see the store's own `founded()` action) — the
  // profile nudge (showProfileNudge in MobileHudDrawer.vue) needs nothing
  // further set up here; the anonymous, no-nickname founding above already
  // satisfies its other conditions too.
  await openHudDrawer(page);
  const nudge = page.locator('.hud-drawer [data-testid="profile-nudge"]');
  await expect(nudge).toBeVisible();

  // The drawer itself must never hang off the bottom of the viewport — it's
  // capped, not clipped-and-unreachable.
  const drawerBox = (await page.locator('.hud-drawer').boundingBox())!;
  await expect(async () => {
    expect(drawerBox.y + drawerBox.height).toBeLessThanOrEqual(568);
  }).toPass();

  // The "Later" button sits at the very bottom of the drawer's content,
  // past what a 320x568 viewport shows without scrolling — Playwright's
  // `.click()` auto-scrolls its target into view first, so a successful
  // click here is itself proof the drawer is actually reachable/scrollable,
  // not just present in the (clipped) DOM.
  const later = page.locator('.hud-drawer [data-testid="profile-nudge-later"]');
  await later.click();
  await expect(nudge).toHaveCount(0);
});
