# e2e (Playwright) conventions

Applies to everything under `src/frontend/e2e/`. Read in addition to the root
`CLAUDE.md` — this file only covers e2e-specific rules.

Run: `npm run test:e2e` from `src/frontend` (config: `../playwright.config.ts`,
production build via `vite preview`, no backend — specs mock the API themselves).

A spec that fails in some CI runs only: read `docs/ci/e2e-flakes.md` first (runner
speed bands, a poll whose `Received` never changes, reproducing a slow runner locally).

## Before writing setup code, check what exists

- `fixtures.ts` — **always** `import { expect, test } from './fixtures'`, never
  from `@playwright/test` directly. It carries the autouse `forbidConsoleErrors`
  fixture; importing the raw `test` silently drops that regression guard.
- `pages/` — the page objects (below). Check here first: most setup a spec
  needs already has an intent method.
- `support/` — the low-level utilities, one module per concern. Specs and page
  objects import from the module directly; support modules never import
  `helpers.ts` or the `pages` barrel (narrow `../pages/AdminAuthFixture` only).
  - `support/session.ts` — `loginTestUser(page, userName?)`: a mocked
    authenticated session, before the page's first navigation — needed by
    anything that clicks HudNav's "World map" or "Leaderboards" links, both of
    which now require `auth.isAuthenticated`.
  - `support/render.ts` — `waitForMapReady(page)`, `waitForBuildingArt(page)` (the
    background building-art load is done, see its comment), `waitForRenderedFrames(page,
    frames?)`, `captureCanvas(page, box)` and `observeLongTasks(page)` /
    `longestTask(page)`. `captureCanvas` is how a spec takes a comparable frame
    of the map: `locator.screenshot()` waits out animation frames, which costs
    *seconds* per frame on a software-rendered runner (see its own comment for
    the measurements, and prefer the page objects' `screenshot()` methods, which
    call it for you).
  - `support/geometry.ts` — `rectsOf(locator)` / `distanceFrom(rect, x, y)`
    (every element's box and visibility in one round trip), `layoutOverflow(page)`
    (the phone-viewport layout check).
  - `support/gestures.ts` — real touch gestures via CDP's
    `Input.dispatchTouchEvent` (`page.touchscreen` only exposes single-finger
    `tap`): `pinch(page, centre, fromGap, toGap, steps?)`, `touchDrag(page,
    from, to, steps?)` and `doubleTap(page, p)`, used by `pinch-zoom.spec.ts` and
    `double-tap-zoom.spec.ts`.
  - `support/renderer.ts` — one-`page.evaluate` helpers for the common single
    renderer call: `hexCenterScreen(page, hex)`, `whenFrameRendered(page)`,
    `lastArmyOverlayFrame(page)`, `cameraZoom(page)`, `whenDoubleTapZoomDone(page)`
    (after `doubleTap`: the render loop applies that zoom, so read `cameraZoom`
    once this resolves instead of polling it), `whenBuildingArtDrawn(page)` (after
    putting buildings into the model: their art is fetched on first draw, and the
    draws that upload it can block a slow runner for seconds; the `stand...`
    helpers call it themselves), `whenMapLabelsSettled(page)` (after a ring menu
    opened or closed, with HUD motion off or reduced: the label overlay's fade
    runs in the render loop, so `document.getAnimations()` does not see it). An evaluate that mixes the
    renderer with other in-browser logic stays an `evaluate` — don't split it
    into several of these (see the cost model below).
  - `support/cdp.ts` — `cdpSessionFor(page)`: the one-CDP-session-per-page
    cache that the gestures and `captureCanvas` share.
- `helpers.ts` — only `clickHudMenuEntry(page, label)` is left (it moves into the HUD page objects in a later
  change). Every other multi-step flow is a page-object method (`pages/`); `support/hud.ts` holds
  `openHudDrawer(page)`, which the pages need too, so it cannot live in `helpers.ts` (pages never import it).
- `budgets.ts` — `MAP_SPEC_TIMEOUT_MS`, `HEAVY_MAP_SPEC_TIMEOUT_MS`.

Cost model for specs that drive a map view: a Playwright call is a round trip
to a page whose render loop is busy, so it costs about a frame or more
(measured on the software renderer: ~1 s for a bare `evaluate`, ~2.5 s for a
`boundingBox()`, ~5 s for a `locator.click()`). The render loop now leaves a gap
after expensive frames (`src/lib/map/framePacing.ts`), which cuts those to tens of
milliseconds, but a spec that spends a round trip per label or per hex still
multiplies it. Read many things in one `evaluate`/`evaluateAll` (`rectsOf`,
`ring.labels()`), use `ring.hover/click/press` for ring bubbles, and when a spec
has to look at what was *drawn*, wait for `__settlementRenderer().whenFrameRendered()`:
two `requestAnimationFrame`s no longer imply a Pixi render.
- `globals.d.ts` — the app's `window.__fogDebug` / `__waterDebug` hooks, the
  typed `window.__settlementRenderer()` (`SettlementRendererHook`, the slice of
  `HexMapRenderer` e2e uses, written structurally) and the untyped
  `window.__demoWorld()` store (narrow it at the call site with a local slice
  type: `window.__demoWorld() as { model: any; selectedSettlementId: string }`).
  Don't add a `declare global` to a spec; two specs doing that with different
  shapes is a typecheck error across the suite. A new renderer member e2e needs
  goes into `SettlementRendererHook`.

## Rules that keep the suite from drifting

1. **Never sleep for the map.** Await `waitForMapReady(page)` (it waits on
   `.map-container[data-map-ready]` plus a painted frame) after any navigation
   that mounts a `HexMapRenderer`.
2. **No new inline canvas hex-click math.** Don't hand-derive a hex's pixel
   position from `page.locator('canvas').boundingBox()`. Use the app's own test
   hooks — `window.__demoWorld()` for model state and
   `window.__settlementRenderer().hexCenterScreen({ q, r })` for the screen
   point (`hexCenterScreen(page, hex)` from
   `support/renderer.ts` when that is the only thing the evaluate does) — the way `sawmill-build.spec.ts` and `shrine-build.spec.ts` do. If a
   new spec needs a variant (e.g. "find an empty owned grass hex"), add it to
   `helpers.ts` rather than pasting the loop again.
3. **No duplicated login.** Use the `adminAuth` fixture (`adminAuth.login()` /
   `loginAsPlayer(name)`) or `loginTestUser(page)` from `support/session.ts`.
   Never seed `localStorage['bjarnoy.refreshToken']` or mock
   `**/api/v1/auth/refresh` + `**/api/v1/auth/me` in a spec: that block lives
   only in `pages/AdminAuthFixture.ts` (issue #189).
4. **A selector used in 2+ specs gets extracted.** Raw `.ring-bubble`,
   `.hex-tooltip`, `polygon[data-hex="q,r"]`, `table.admin-table tbody tr` strings are
   the main source of the duplication we are trying to stop. Prefer a
   `data-testid` on the component plus one accessor in shared code.
5. **Timeouts are the last resort, not the first.** Only override with a
   `budgets.ts` constant (`test.setTimeout(MAP_SPEC_TIMEOUT_MS)`), never an
   ad-hoc number; `budgets.ts`'s header documents the measured evidence any new
   budget change is expected to match.
6. **Tag new specs for CI sharding — every time, not just for new files.**
   A brand-new spec file needs a `{ tag: '@g1' | '@g2' | '@g3' }` on its
   `test`/`test.describe` (an untagged file falls into the `--grep-invert`
   catch-all group, called `rest` in CI). But **new tests added to an
   existing, already-tagged file need the same treatment** — a
   `test.describe(..., { tag: '@gN' })` wrapper does *not* automatically
   cover a `test(...)` you add elsewhere in the file outside that
   `describe`, and a file with per-test tags (see `ring-menu.spec.ts`,
   `world-map-interactions.spec.ts`) has no file-level default at all: an
   untagged test you add there silently lands in `rest`, not in whatever
   group its neighbours are in. Pick the group by expected duration — see
   `docs/ci/e2e-sharding.md` — and re-run that doc's partition check
   (`npx playwright test --list` counts, split by `--grep`/`--grep-invert`)
   if you're unsure a new test landed where you meant it to. `rest`
   quietly growing into the straggler (untagged new tests piling up there
   between rebalances) is exactly how it got out of balance before.

## Page objects (issue #189)

Page objects live in `src/frontend/e2e/pages/` as classes exposing locators +
intent methods, re-exported from `pages/index.ts`. New specs use them rather
than raw selectors; a new view gets a new `<View>Page` rather than a private
one-off abstraction inside the spec.

| Class | Covers |
| --- | --- |
| `SettlementPage` | The settlement view and the landing page's onboarding step: `found()` (does the founding itself: landing page, onboarding flows, hand-off to /settlement) / `openLanding()`, `findHex({ terrain, notTerrain, coastalWater, withRiver, reach, nearest })` (`nearest`: the matching hex drawn closest to a screen point), `standTowerTowardCoast()` (a start position keeps two hexes from the sea, so a spec that needs sand or coastal water stands a tower toward the shore and passes its `reach` to `findHex`), `centreHex()`, `findBuilding(type)`, `clickHex()`, `countBuildings()`, `buildingTypeAt()`, `setSettlementLevel()`, `setResources()`, `hudResources()`, `putFleetsFarAtSea(homeAt?)` / `refreshArmies()` (demo-world seeding, like `setResources()` / `standBuildings()`), `canvasBox()` / `canvasCentre()`, plus `.ring` and `.onboarding` (an `OnboardingComponent`). |
| `OnboardingComponent` | The guided onboarding on the landing page (design handoff "2a"): `.guidancePointer`, `.checklist`, `.banner` (filter `.landfall`/`.complete`), `.continueButton`, `.profileNudge`; flows `claimLandfall()`, `placeGuidedBuildings()`, `enterSettlement()`, `openRingOnGuidedHex(chipText?)`, `bubbleNearestPointerTip()`. Reached as `settlement.onboarding`, or `new OnboardingComponent(page)` before a `SettlementPage` exists. |
| `RingMenuComponent` | The radial menu: `bubbles` / `backBubble` / `categoryBubbles` / `childBubbles` / `card`, `action()` / `category()` / `child()`, `hover()` (previews a card), `click()`, `openBuildCategories()` / `openCategory()` (click — hover never navigates), `build(category, building)` (the whole Build → category → building path on an open ring; taps on a phone). |
| `WorldMapPage` | `/settlement#world`: `open()` (logs in, founds, switches to world mode), `enter()` (only the switch to world mode, for a spec already in the settlement), `box()`, `centre()`, `pointAt(dx, dy)`, `moveTo(point)`, `screenshot()` for the canvas pixel-diff assertions. |
| `AdminAuthFixture` | The mocked session. Reached as the **`adminAuth` fixture** (`async ({ page, adminAuth })`), then `adminAuth.login()` / `loginAsPlayer(name)`. |
| `AdminTablePage` | A table list, `table.admin-table` by default (the leaderboard passes `table.table`, the settlements page its `settlements-table` test id): `table` / `body` / `headerCells` / `rows` / `row(text)` / `myRow`. |
| `AdminSettlementsPage` | `/admin/settlements`: `openManagePanel()`, `hex(q, r)`, `hexForm` / `garrisonForm` / `armyEditor` / `grantForm` / `stocks` / `clampNotice`. |
| `AdminActivityPage` | `/admin/activity`: `mockApi({ buckets, users })`, `finishChartAnimation(pinnedAt)` (Chart.js animates off `Date.now()`), `userRows` / `userRow(name)`, `chartCanvas`, `shell`. |
| `HudBarComponent` | The HUD bar: `bar`, `resourceBar`, `connectionBanner`, `failPoll()` (a failing background poll). |
| `QueueDrawerComponent` | The phone queue drawer: `handle` / `body` / `rows` / `cancelButtons` / `error`, `seed()`, `open()`. |
| `ArmyPanelComponent` / `MobileDispatchSheet` | Desktop army card (`seedArmy()`); phone dispatch sheet with `moveTab` / `attackTab` / `supportTab` / `note`, `openFromRing(settlement, hex)`. |
| `RegisterPage` | `/register` and `/login`: `openRegister()` / `openLogin()`, `seedPlayerId()`, `mockRegister()`, `fill()`, `submit()`. |
| `MessagesPage` | The Messages window (`?messages`): `mockApi({ unread, thread })`, `openList()`, `openConversation()`, `dialog`, `conversations`, `bubbles`. |
| `LeaderboardPage` | Leaderboards: `mockApi()`, `goto()`, `seedWorld()`, `scoreTabs`, `firstScoreBoard`, `boardsNav`, `dialog`; `scoreEntry()` builds a row. |
| `DocsPage` | `/docs`: `openHub()`, `openTechTree()`, `openTiles()` (wait for every atlas manifest, then the art), `artLoaded()`. |
| `LandingPage` | `/` with the intro skipped: `open()`. |
| `BuildingHudComponent` | The building HUD of the settlement view: `markers` / `dialOnlyMarkers` / `toggle`, `marker(hex)` / `dialOnly(hex)` / `dial(hex)` / `dialLabel(hex)` / `box(hex)`, `ownedBuildings()`, `standBuildingAt(hex, type, level)`, `startUpgrade(hex, type, targetLevel)`, `dialOnlyKeys()`, `elementTagAt(point)`, `cameraZoom()`. |
| `ScrollableView` | The "does this view scroll inside its own box" check (#101): `metrics()`, `wheel(delta)`, `noHorizontalOverflow()`. |

Page objects import `expect` from `@playwright/test`, not from `./fixtures` —
`fixtures.ts` imports `pages/AdminAuthFixture`, so importing back would close a
module cycle. **Specs still import `test` from `./fixtures`.**

## Visual specs (`e2e/visual/`)

`*.visual.spec.ts` are pixel-exact screenshot tests that run only inside the pinned Playwright image
(`npm run test:visual`, `npm run test:visual:update`), in their own CI workflow (`visual.yml`). The whole setup,
including how to add a screen and review baseline changes, is in `docs/ci/visual-tests.md`. Rules:

- every shot goes through `expectScreen` from `./screen` (hides the map canvas, writes the palette report); no direct
  `toHaveScreenshot` calls — `src/test/e2eWaterOptOut.test.ts` enforces it
- flows come from the page objects below, as in every other spec; a flow a visual spec needs that an e2e spec inlines
  moves into the page object and both use it
- the visual projects are not part of the `chromium` project and its `@g1`/`@g2`/`@g3` sharding
