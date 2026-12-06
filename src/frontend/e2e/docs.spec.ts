import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { ScrollableView } from "./pages";

/**
 * Regression coverage for the docs pages' scroll bug: `.tech-tree`/
 * `.tile-docs` used `min-height: 100vh` with `overflow: auto`, which never
 * gives the element a constrained box to overflow *within* — the real
 * overflow lands on `body`, which `overflow: hidden` (style.css, needed by
 * the map views) then clips entirely. See #101.
 *
 * Both routes work in demo mode: `useBuildingCatalogueStore().load()` falls
 * back to the bundled `data/building-catalogue.json` snapshot with no
 * backend, which is exactly what `npm run test:e2e` runs against.
 */

/**
 * Art drawn with a CSS `aspect-ratio` (`.atlas-sprite`, `.animated-building`) whose rendered box drifts more than 2% from
 * that ratio, i.e. a box that a max-height or a fixed size squashed or stretched. Empty when every picture keeps its shape.
 */
async function aspectMismatches(art: Locator) {
  return art.evaluateAll((els) =>
    els.flatMap((el) => {
      const [w, h] = getComputedStyle(el).aspectRatio.split("/").map(Number);
      const box = el.getBoundingClientRect();
      if (!w || !h || box.height === 0) return [];
      const drift = Math.abs(box.width / box.height - w / h) / (w / h);
      return drift > 0.02
        ? [`${box.width.toFixed(0)}x${box.height.toFixed(0)} vs ${w}/${h}`]
        : [];
    }),
  );
}

/**
 * The wasted-lands island toy is an admin note: hidden from players, shown to
 * an admin who has switched "Show admin notes" on (stored in localStorage).
 */
async function asAdminWithNotes(
  page: Page,
  adminAuth: { login: () => Promise<void> },
) {
  await adminAuth.login();
  await page.addInitScript(() => {
    window.localStorage.setItem("docs.adminNotes", "1");
  });
}

test.describe("docs pages scrolling", { tag: "@g2" }, () => {
  test("tech tree page scrolls to reveal content below the fold", async ({
    page,
  }) => {
    await page.goto("/docs/tech-tree");
    // Catalogue load is async even against the bundled fallback — wait for
    // a real building section before measuring the page.
    const lastSection = page.locator("section.building").last();
    await lastSection.waitFor();

    const view = new ScrollableView(page, ".tech-tree");
    const { scrollHeight, clientHeight } = await view.metrics();
    expect(scrollHeight).toBeGreaterThan(clientHeight);

    await expect(lastSection).not.toBeInViewport();

    // A large, deliberately overshooting delta rather than a value sized to
    // the page's current content: the browser clamps scrollTop at the real
    // max either way, and a snug value keeps needing bumping as the tech
    // tree grows another building section (it has three times already).
    await view.wheel(100_000);
    await expect(lastSection).toBeInViewport();

    // Guards the `100vw` -> `100%` fix: a viewport-width element plus the
    // scrollbar gutter that scrolling now needs would push the page wider
    // than the window.
    expect(await view.noHorizontalOverflow()).toBe(true);
  });

  // Regression: the thumb box was shorter than a full 2:3 canvas, so
  // max-height squashed the layered (animated) render but not the trimmed
  // showcase picture, and the tile jumped where hovering the levels switched
  // from one to the other (Sawmill level 2 -> 3).
  test("tech tree thumbnail keeps the tile floor still across a building's levels", async ({
    page,
  }) => {
    await page.goto("/docs/tech-tree");
    const sawmill = page.locator("section.building", {
      has: page.locator("h3", { hasText: /^Sawmill/ }),
    });
    const art = sawmill.locator(".thumb > :not(.floating-art-shadow)");
    const rows = sawmill.locator("table tbody tr");
    await rows.first().waitFor();
    // The page renders before the atlas manifests are in and fills the art in
    // as they arrive (router/atlasGuard.ts): the thumb swaps its element from
    // the PNG fallback to the showcase picture to the layered render. The
    // layered render needs `buildings-anim`, the last manifest the Sawmill's
    // art reads, so once the un-hovered thumb (its top level) shows it, every
    // level below resolves to its final art the moment it is hovered. Waits as
    // long as the test may (like the rows above): that batch is several MB of
    // JSON, fetched after the core and showcase manifests, and takes 6-7s
    // when several workers load the page at once.
    await sawmill.locator(".thumb > .animated-building").waitFor();

    const kinds = new Set<string>();
    const bottoms = new Set<number>();
    for (const level of [1, 2, 3, 4]) {
      await rows.nth(level - 1).hover();
      // Re-resolved on every attempt: the hover swaps the element itself
      // where the level changes art source.
      await expect(async () => {
        const sample = await art.evaluate((el) => {
          const [w, h] = getComputedStyle(el)
            .aspectRatio.split("/")
            .map(Number);
          const box = el.getBoundingClientRect();
          const thumb = el.parentElement!.getBoundingClientRect();
          return {
            kind: el.className,
            drift: Math.abs(box.width / box.height - w! / h!) / (w! / h!),
            bottom: Math.round(thumb.bottom - box.bottom),
          };
        });
        expect(sample.drift, `level ${level} art squashed`).toBeLessThan(0.02);
        kinds.add(sample.kind);
        bottoms.add(sample.bottom);
      }).toPass();
    }
    // Both art sources were actually exercised, and sit on the same floor.
    expect(kinds).toEqual(new Set(["atlas-sprite", "animated-building"]));
    expect(bottoms.size).toBe(1);
  });

  test("tile docs page scrolls to reveal content below the fold", async ({
    page,
  }) => {
    await page.goto("/docs/tiles");
    const lastSection = page.locator("#mountain");
    await lastSection.waitFor();

    const view = new ScrollableView(page, ".tile-docs");
    const { scrollHeight, clientHeight } = await view.metrics();
    expect(scrollHeight).toBeGreaterThan(clientHeight);

    await expect(lastSection).not.toBeInViewport();

    await view.wheel(5000);
    await expect(lastSection).toBeInViewport();

    expect(await view.noHorizontalOverflow()).toBe(true);

    // New quarries can no longer be placed, so mountain ground lists no buildings to build.
    await expect(lastSection).not.toContainText("Quarry");
  });

  test("wasted lands page scrolls to reveal content below the fold", async ({
    page,
  }) => {
    await page.goto("/docs/wasted-lands");
    // The page's first `.atlas-sprite` is the header art icon, `display: none`
    // from 700px up on a backdrop page (DocsHeaderArt): waiting on it only
    // passed when the poll landed before it rendered. Wait on a body sprite.
    // The turning island is an admin note, so a player's page starts at the
    // pairs; wait for its first art before measuring the page.
    await page.locator(".wasted-lands .giant-box .atlas-sprite").first().waitFor();

    const view = new ScrollableView(page, ".wasted-lands");
    const { scrollHeight, clientHeight } = await view.metrics();
    expect(scrollHeight).toBeGreaterThan(clientHeight);

    const lastSection = page.locator("#pair-sea");
    await expect(lastSection).not.toBeInViewport();

    await view.wheel(100_000);
    await expect(lastSection).toBeInViewport();

    expect(await view.noHorizontalOverflow()).toBe(true);
  });

  test("wasted lands endgame section lists the garrisons with their defense power", async ({
    page,
  }) => {
    await page.goto("/docs/wasted-lands");
    const endgame = page.locator("#endgame");
    await expect(
      endgame.getByRole("heading", { name: "How the endgame plays" }),
    ).toBeVisible();
    // Defense power is derived from the tier table (count x tier defense), so a drifted tier or count shows here.
    const utgard = endgame.getByRole("row", { name: /^Utgard/ });
    await expect(utgard).toContainText("38,000");
    await expect(
      endgame.getByRole("row", { name: /^Watchtower/ }),
    ).toContainText("4,650");
  });

  test("wasted lands shows the Utgard example map and does not overflow on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/docs/wasted-lands");
    const example = page.getByTestId("utgard-example");
    await example.scrollIntoViewIfNeeded();
    await expect(example.locator("canvas")).toBeVisible();
    await expect(example).toContainText("two wall lines");
    const box = await example.locator("canvas").boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    const overflow = await page
      .locator(".docs-page")
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("wasted lands island slider shows the all-living stage", async ({
    page,
    adminAuth,
  }) => {
    await asAdminWithNotes(page, adminAuth);
    await page.goto("/docs/wasted-lands");
    const mapHost = page.locator(
      '.wasted-island .map-host[data-map-ready="true"]',
    );
    await mapHost.waitFor();

    const slider = page.getByTestId("blight-slider");
    await slider.fill("0");

    await expect(page.locator(".wasted-island .stage-label")).toHaveText(
      "All living",
    );
    const caption = page.getByTestId("island-caption");
    await expect(caption).toHaveText("Point at a hex to see what it is.");

    // Hovering the island (its camera starts fitted to the whole island
    // to the canvas, so its own centre — the Utgard shrine, still living at
    // stage 0 — is a safe bet for "somewhere on the island") swaps the
    // caption away from the hint text and to the actual translated name, not
    // a raw i18n key — regression check both for the renderer's real hover
    // pipeline (HexMapRenderer's onHoverChange, not the old DOM version's
    // own SVG hit polygons) being wired up end to end, and for the caption
    // keys themselves resolving (they're missing the `docs.` namespace
    // prefix every other key on this page uses, `t()` falls back to
    // printing the raw key on a miss).
    const box = (await mapHost.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(caption).toHaveText("Stone ring (giant shrine)");
  });

  // Regression: in the fixed-height art boxes a tall frame used to keep the
  // box's full width while max-height squeezed it, stretching it sideways.
  test("wasted lands art keeps each frame aspect ratio", async ({ page }) => {
    await page.goto("/docs/wasted-lands");
    // The page's first `.atlas-sprite` is the header art icon, `display: none`
    // from 700px up on a backdrop page (DocsHeaderArt): waiting on it only
    // passed when the poll landed before it rendered. Wait on a body sprite.
    await page.locator(".wasted-lands .giant-box .atlas-sprite").first().waitFor();

    const sprites = page.locator(".wasted-lands .atlas-sprite");
    expect(await sprites.count()).toBeGreaterThan(0);
    expect(await aspectMismatches(sprites)).toEqual([]);
  });
  test("wildlife camps page scrolls and shows guarded art only for kept rotations", async ({
    page,
  }) => {
    await page.goto("/docs/wildlife-camps");
    const view = new ScrollableView(page, ".wildlife-camps");
    const cards = page.locator(".wildlife-camps .card");
    const lastCard = cards.last();
    await lastCard.waitFor();
    const { scrollHeight, clientHeight } = await view.metrics();
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    await view.wheel(100_000);
    await expect(lastCard).toBeInViewport();
    expect(await view.noHorizontalOverflow()).toBe(true);

    // A card only exists once its art is in the atlas, so every card shows art.
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(9);
    // (a still frame, or the animated guarded camp)
    await expect(
      page.locator(".wildlife-camps .card .art-box > *"),
    ).toHaveCount(count);

    // The eyrie's guarded state only ships its SW rotation; cleared, it turns every way.
    const eyrie = page.locator("#camp-eagleeyrie");
    await expect(
      eyrie.getByRole("button", { name: "SW", exact: true }),
    ).toBeEnabled();
    await expect(
      eyrie.getByRole("button", { name: "SE", exact: true }),
    ).toBeDisabled();
    await eyrie.getByRole("button", { name: "Cleared" }).click();
    await expect(
      eyrie.getByRole("button", { name: "SE", exact: true }),
    ).toBeEnabled();
  });

  test("wildlife camps page filters by strength and ground", async ({
    page,
  }) => {
    await page.goto("/docs/wildlife-camps");
    const cards = page.locator(".wildlife-camps .card");
    await cards.first().waitFor();
    const total = await cards.count();

    const strength = page.getByTestId("strength-filter");
    await strength.getByRole("button", { name: "Strong", exact: true }).click();
    const strong = await cards.count();
    expect(strong).toBeGreaterThan(0);
    await expect(cards.locator('[data-strength="weak"]')).toHaveCount(0);
    await strength.getByRole("button", { name: "Weak", exact: true }).click();
    await expect(cards.locator('[data-strength="strong"]')).toHaveCount(0);
    expect(strong + (await cards.count())).toBe(total);

    await strength.getByRole("button", { name: "All", exact: true }).click();
    await page
      .getByTestId("ground-filter")
      .getByRole("button", { name: "Bog", exact: true })
      .click();
    await expect(cards).toHaveCount(3);
    await expect(page.locator("#camp-wolfden")).toHaveCount(0);
  });

  test("wildlife camps page animates guarded camps and switches every camp at once", async ({
    page,
  }) => {
    await page.goto("/docs/wildlife-camps");
    const cards = page.locator(".wildlife-camps .card");
    await cards.first().waitFor();
    const total = await cards.count();

    // Guarded by default: every camp with a clip plays it — once the animation
    // manifests have arrived (they load lazily, after the cards render).
    const animated = page.locator(
      '.wildlife-camps .card .animated-camp[data-animated="true"]',
    );
    await expect.poll(() => animated.count()).toBeGreaterThan(0);
    // Every land camp states its guard range; the whale road (open sea) has none.
    await expect(
      page.locator('.wildlife-camps .card [data-testid="guard-range"]'),
    ).toHaveCount(total - 1);
    await expect(
      page.locator('#camp-whaleroad [data-testid="guard-range"]'),
    ).toHaveCount(0);
    // Every camp gives food and every strong camp iron; the camps' own extras and larger shares come on top.
    await expect(
      page.locator('.wildlife-camps .card [data-loot="food"]'),
    ).toHaveCount(total);
    const strongCards = page.locator('.card:has([data-strength="strong"])');
    // (the whale road is strong but pays food only)
    await expect(strongCards.locator('[data-loot="iron"]')).toHaveCount(
      (await strongCards.count()) - 1,
    );
    await expect(
      page.locator('#camp-whaleroad [data-loot="iron"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('#camp-beaverlodge [data-loot="wood"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('#camp-boarwallow [data-loot="food"][data-more="true"]'),
    ).toHaveCount(1);

    const all = page.getByTestId("state-switch");
    await all.getByRole("button", { name: "Cleared", exact: true }).click();
    await expect(animated).toHaveCount(0);
    await expect(
      cards
        .getByRole("button", { name: "Cleared", exact: true })
        .and(page.locator(".active")),
    ).toHaveCount(total);

    await all.getByRole("button", { name: "Guarded", exact: true }).click();
    await expect.poll(() => animated.count()).toBeGreaterThan(0);

    // A camp's own pill takes it out of step, so the page-wide switch shows neither state.
    await page
      .locator("#camp-wolfden")
      .getByRole("button", { name: "Cleared", exact: true })
      .click();
    await expect(all.locator(".active")).toHaveCount(0);
  });

  // Regression: without an account the animation setting was out of reach, so a device
  // that asks for reduced motion only ever saw still camps. The docs page now says why and offers a button.
  test("wildlife camps page offers to play animations when the device asks for reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/docs/wildlife-camps");
    const frame = page.locator("#camp-wolfden .animated-camp .layer").nth(1);
    await frame.waitFor();

    const note = page.getByTestId("animation-paused");
    await expect(note).toBeVisible();
    const still = await frame.getAttribute("style");
    await page.waitForTimeout(1000);
    expect(await frame.getAttribute("style")).toBe(still);

    await note.getByRole("button", { name: "Play animations" }).click();
    await expect(note).toBeHidden();
    await expect.poll(async () => frame.getAttribute("style")).not.toBe(still);
  });

  test("bog lands page scrolls and every stage and look has art", async ({
    page,
  }) => {
    await page.goto("/docs/bog-lands");
    // Players see no admin notes and no toggle to reveal them.
    await expect(page.getByTestId("admin-note")).toHaveCount(0);
    await expect(page.getByTestId("docs-admin-toggle")).toHaveCount(0);
    const view = new ScrollableView(page, ".bog-lands");
    const lastSection = page.locator("#claybrickworks");
    await lastSection.waitFor();
    const { scrollHeight, clientHeight } = await view.metrics();
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    await view.wheel(100_000);
    await expect(lastSection).toBeInViewport();
    expect(await view.noHorizontalOverflow()).toBe(true);

    // The example island can be zoomed: a plain wheel over it scrolls the page until the reader presses on the map, then the
    // wheel zooms the map (the page stays put) until the pointer leaves it.
    const island = page.locator(".bog-island");
    await island.scrollIntoViewIfNeeded();
    const scrolledBefore = await view.scrollTop();
    await island.hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => view.scrollTop()).not.toBe(scrolledBefore);
    await island.click();
    const engagedAt = await view.scrollTop();
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(300);
    expect(await view.scrollTop()).toBe(engagedAt);

    // The example island comes first, above the separate tiles.
    expect(
      await page.evaluate(() => {
        const map = document.querySelector("#example-map")!;
        const ground = document.querySelector("#ground")!;
        return Boolean(
          map.compareDocumentPosition(ground) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
    ).toBe(true);

    // Bog ground never draws the plain moss, so the docs only offer its decorated looks.
    const ground = page.locator("#ground");
    await expect(
      ground.locator(".variant-button", { hasText: "Open mire 1" }),
    ).toBeVisible();
    await expect(
      ground.locator(".variant-button", { hasText: "Plain moss" }),
    ).toHaveCount(0);

    // Ground + eight water shapes + six buildings, each its own entry with a thumbnail.
    await expect(
      page.locator(".bog-lands .tile .thumb .atlas-sprite"),
    ).toHaveCount(15);
    await expect(page.locator("#hammerschmiede .atlas-sprite")).toBeVisible();
    const oreWorks = page.locator("#bogoreworks");
    await expect(
      oreWorks.locator(".variant-button", { hasText: /^\d+$/ }),
    ).toHaveCount(5);
    await oreWorks.getByRole("button", { name: "1", exact: true }).click();
    await expect(oreWorks.locator(".atlas-sprite")).toBeVisible();

    // The example island is drawn, and the page links back to the docs hub.
    await expect(page.locator("#example-map canvas")).toBeVisible();
    await page.getByTestId("docs-breadcrumb").getByRole("link", { name: "Docs", exact: true }).click();
    await expect(page).toHaveURL(/\/docs$/);
  });

  test("bog lands page lists the unused bog margins for admins only", async ({
    page,
    adminAuth,
  }) => {
    await asAdminWithNotes(page, adminAuth);
    await page.goto("/docs/bog-lands");
    const margins = page.locator("#margins");
    await expect(margins).toHaveAttribute("data-testid", "admin-note");
    // Five margin tiles, each with its art and its three looks.
    await expect(margins.locator(".tile .thumb .atlas-sprite")).toHaveCount(5);
    const spit = margins.locator("#margin-spit");
    await expect(
      spit.locator(".variant-button", { hasText: /^\d+$/ }),
    ).toHaveCount(3);
    await spit.getByRole("button", { name: "3", exact: true }).click();
    await expect(spit.locator(".atlas-sprite")).toBeVisible();
    await expect(page.locator(".toc a[href='#margins']")).toHaveCount(1);
  });

  // Every docs page sits on the shared DocsPageLayout: the same top bar, a breadcrumb (the hub itself has none),
  // a title, the lede, header art and the related/previous/next footer.
  const DOCS_PATHS = [
    "/docs/saga",
    "/docs/tech-tree",
    "/docs/tiles",
    "/docs/wasted-lands",
    "/docs/wildlife-camps",
    "/docs/bog-lands",
    "/docs/shrines",
    "/docs/production",
    "/docs/training",
    "/docs/founding",
    "/docs/beach-camp",
    "/docs/realm",
    "/docs/land-movement",
    "/docs/ships",
    "/docs/walls",
  ];
  for (const path of DOCS_PATHS) {
    test(`${path} shows its breadcrumb back to the docs hub and its footer`, async ({
      page,
    }) => {
      await page.goto(path);
      await expect(page.locator(".docs-page h1")).toBeVisible();
      await expect(page.locator(".docs-page .intro")).toBeVisible();
      const crumb = page.getByRole("navigation", { name: "Breadcrumb" });
      await expect(crumb.locator("[aria-current=page]")).toBeVisible();
      await expect(
        page
          .getByTestId("docs-header-art")
          .locator(".atlas-sprite:visible")
          .first(),
      ).toBeVisible();
      const related = page.locator("[data-related]");
      expect(await related.count()).toBeGreaterThan(0);
      await crumb.getByRole("link", { name: "Docs", exact: true }).click();
      await expect(page).toHaveURL(/\/docs$/);
      await expect(page.locator(".docs-page h1")).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Breadcrumb" }),
      ).toHaveCount(0);
      await expect(page.getByTestId("docs-footer")).toHaveCount(0);
    });
  }

  test.describe("docs navigation", () => {
    test("the page crumb lists the pages of its group and navigates", async ({
      page,
    }) => {
      await page.goto("/docs/shrines");
      const crumb = page.getByRole("navigation", { name: "Breadcrumb" });
      await crumb.getByRole("button", { name: /^Shrines/ }).click();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem")).toHaveText([
        "Tech tree",
        "Resource production",
        "Shrines",
        "Walls",
        "Extending the realm",
      ]);
      await expect(
        menu.getByRole("menuitem", { name: "Shrines" }),
      ).toHaveAttribute("aria-current", "page");
      await menu.getByRole("menuitem", { name: "Walls" }).click();
      await expect(page).toHaveURL(/\/docs\/walls$/);
      await expect(page.getByRole("menu")).toHaveCount(0);
    });

    test("Escape closes the menu and returns focus to its crumb", async ({
      page,
    }) => {
      await page.goto("/docs/shrines");
      const trigger = page.getByRole("button", { name: /^Shrines/ });
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test("the group crumb lists the six groups and goes to the hub scrolled to that group", async ({
      page,
    }) => {
      await page.goto("/docs/shrines");
      await page.getByRole("button", { name: /^Building up/ }).click();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem")).toHaveText([
        "The story",
        "Your island",
        "Building up",
        "On the move",
        "Beyond your shores",
        "Your account",
      ]);
      await menu.getByRole("menuitem", { name: "Your island" }).click();
      await expect(page).toHaveURL(/\/docs#group-island$/);
      await expect(page.locator("#group-island")).toBeInViewport();
      // A lower group scrolls the hub too.
      await page.goto("/docs/shrines");
      await page.getByRole("button", { name: /^Building up/ }).click();
      await page.getByRole("menuitem", { name: "Beyond your shores" }).click();
      await expect(page).toHaveURL(/\/docs#group-beyond$/);
      await expect(page.locator("#group-beyond")).toBeInViewport();
    });

    test("the footer links to the related pages and to the previous and next page", async ({
      page,
    }) => {
      await page.goto("/docs/shrines");
      const footer = page.getByTestId("docs-footer");
      await expect(
        footer.getByRole("heading", { name: "Related" }),
      ).toBeVisible();
      await expect(footer.locator("[data-related]")).toHaveCount(3);
      await expect(footer.locator("[data-related=techTree]")).toContainText(
        "Costs and build times of every shrine level.",
      );
      await expect(page.getByTestId("docs-prev")).toHaveAttribute(
        "href",
        "/docs/production",
      );
      await expect(page.getByTestId("docs-next")).toHaveAttribute(
        "href",
        "/docs/walls",
      );
      await page.getByTestId("docs-next").click();
      await expect(page).toHaveURL(/\/docs\/walls$/);
    });

    for (const path of DOCS_PATHS) {
      test(`${path} has no horizontal overflow at 390px`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 800 });
        await page.goto(path);
        await expect(page.locator(".docs-page h1")).toBeVisible();
        await expect(page.getByTestId("docs-footer")).toBeAttached();
        const view = new ScrollableView(page, ".docs-page");
        expect(await view.noHorizontalOverflow()).toBe(true);
        // Backdrop pages swap to the icon on a phone.
        await expect(page.getByTestId("docs-header-backdrop")).toBeHidden();
        await expect(page.getByTestId("docs-header-icon")).toBeVisible();
      });
    }

    test("a backdrop header bleeds out of the column without causing overflow at desktop widths", async ({
      page,
    }) => {
      for (const width of [800, 1280, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/docs/ships");
        await expect(page.getByTestId("docs-header-backdrop")).toBeVisible();
        await expect(page.getByTestId("docs-header-icon")).toBeHidden();
        const view = new ScrollableView(page, ".docs-page");
        expect(await view.noHorizontalOverflow(), `${width}px`).toBe(true);
      }
    });
  });

  test.describe("docs hub", () => {
    test("shows the six groups and eighteen art cards, and the cards and footer link through", async ({
      page,
    }) => {
      await page.goto("/docs");
      await expect(
        page.getByRole("heading", { level: 1, name: "The Bjarnøy handbook" }),
      ).toBeVisible();
      await expect(
        page.getByTestId("docs-hero-art").getByRole("img"),
      ).toBeVisible();

      for (const name of [
        "The story",
        "Your island",
        "Building up",
        "On the move",
        "Beyond your shores",
        "Your account",
      ]) {
        await expect(
          page.getByRole("heading", { level: 2, name }),
        ).toBeVisible();
      }
      await expect(page.locator(".groups .group")).toHaveCount(6);
      await expect(page.locator(".groups .group a.card")).toHaveCount(18);
      for (const [group, count] of [
        ["story", 1],
        ["island", 3],
        ["building", 5],
        ["move", 6],
        ["beyond", 2],
        ["account", 1],
      ] as const) {
        await expect(
          page.locator(`.group[data-group=${group}] a.card`),
        ).toHaveCount(count);
      }

      const cards = page.locator(".groups a.card");
      await expect(cards).toHaveCount(18);
      for (const title of [
        "The saga",
        "Tiles",
        "Peak mountains",
        "Bog lands",
        "Tech tree",
        "Resource production",
        "Shrines",
        "Walls",
        "Extending the realm",
        "Training troops",
        "Units",
        "Founding settlements",
        "Beach camp",
        "Land movement",
        "Ships and water",
        "Wildlife camps",
        "Wasted lands",
        "Premium",
      ]) {
        await expect(
          page.locator(".groups a.card .title", {
            hasText: new RegExp(`^${title}$`),
          }),
        ).toBeVisible();
      }
      // Every card's art is drawn from the atlas: a sprite with a background
      // image, or the animated camp's layers.
      const arts = page.getByTestId("docs-card-art");
      await expect(arts).toHaveCount(18);
      for (let i = 0; i < 18; i++) {
        const layer = arts
          .nth(i)
          .locator(
            ".atlas-sprite, .animated-camp .layer, .animated-building .layer",
          )
          .first();
        await expect(layer).toBeVisible();
        const bg = await layer.evaluate(
          (el) => getComputedStyle(el).backgroundImage,
        );
        expect(bg).toContain("url(");
      }

      // The animated Resource production card keeps its hex as wide as a static tile's: the clip's canvas is taller (smoke
      // plume above the hut) but is sized by its width, so the hex does not shrink to fit the plume into the box.
      const herder = await page
        .locator('a.card[data-page="production"] .animated-building')
        .boundingBox();
      const tile = await page
        .locator('a.card[data-page="walls"] .atlas-sprite')
        .boundingBox();
      expect(herder!.width).toBeGreaterThanOrEqual(tile!.width - 2);
      // Regression: the 84px box used to clamp the 2:3 canvas's height, squashing the herder flat.
      expect(
        await aspectMismatches(page.locator(".groups .animated-building")),
      ).toEqual([]);

      await page.getByRole("link", { name: /^Bog lands/ }).click();
      await expect(page).toHaveURL(/\/docs\/bog-lands$/);

      await page.goto("/docs");
      await page
        .getByRole("link", { name: "See the game in pictures" })
        .click();
      await expect(page).toHaveURL(/\/showcase$/);
    });

    test("does not overflow horizontally on a phone", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/docs");
      await expect(page.locator(".groups a.card")).toHaveCount(18);
      const overflow = await page
        .locator(".docs-page")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  });

  test("shrines page lists the five gods, hides the runes from players and its building links preview and lead to the tech tree", async ({
    page,
  }) => {
    await page.goto("/docs/shrines");
    await expect(
      page.getByRole("heading", { level: 1, name: "Shrines" }),
    ).toBeVisible();

    const rows = page.locator('[data-testid="gods-table"] tbody tr');
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toContainText("Shrine of Thor");
    await expect(rows.nth(0)).toContainText("+22%");
    await expect(rows.nth(4)).toContainText("Odin Statue");

    // Players see neither the runes nor the toggle that would reveal them.
    await expect(page.getByTestId("admin-note")).toHaveCount(0);
    await expect(page.getByTestId("docs-admin-toggle")).toHaveCount(0);
    await expect(page.getByText("Work in progress")).toHaveCount(0);

    // Keyboard focus opens the preview card; Escape closes it.
    const link = rows.nth(0).locator("th.god a.link");
    await link.focus();
    const tip = page.getByRole("tooltip");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("Shrine of Thor");
    await expect(tip).toContainText("levels 1–5");
    await expect(tip).toContainText("Costs and levels in the tech tree");
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);

    await link.click();
    await expect(page).toHaveURL(/\/docs\/tech-tree#shrineofthor$/);
    await expect(page.locator("#shrineofthor")).toBeInViewport();
  });

  /**
   * A reference page for players: its main table is there, no admin note or toggle shows for the demo player, and on a
   * phone the page does not scroll sideways (wide tables scroll inside their own box).
   */
  async function expectPlayerPage(page: Page, h1: string, table: string) {
    await expect(
      page.getByRole("heading", { level: 1, name: h1 }),
    ).toBeVisible();
    await expect(
      page.locator(`[data-testid="${table}"] tbody tr`).first(),
    ).toBeVisible();
    await expect(page.getByTestId("admin-note")).toHaveCount(0);
    await expect(page.getByTestId("docs-admin-toggle")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page
      .locator(".docs-page")
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }

  test("production page lists the producers and mills from the catalogue and hides the admin note", async ({
    page,
  }) => {
    await page.goto("/docs/production");
    await expectPlayerPage(page, "Resource production", "producers-table");
    // Seven producers a player can still place (no Quarry) plus the Longhouse.
    await expect(
      page.locator('[data-testid="producers-table"] tbody tr'),
    ).toHaveCount(8);
    await expect(page.locator('[data-producer="quarry"]')).toHaveCount(0);
    await expect(page.locator('[data-producer="lumberjack"]')).toContainText(
      "208",
    );
    await expect(page.locator('[data-mill="cropmill"]')).toContainText(
      "River (straight or bend)",
    );
    // The first mention of a building is the link, and that is its row in the first table.
    await expect(
      page.locator(
        '[data-producer="lumberjack"] th [data-building-link="link"]',
      ),
    ).toHaveCount(1);
    // A table's first column always links, even though the Longhouse was already linked in row 1's "Unlocks at" cell.
    await expect(
      page
        .locator('[data-producer="longhouse"] th')
        .first()
        .locator('a[href="/docs/tech-tree#longhouse"]'),
    ).toHaveCount(1);
    // The header shows the herder's still frame (the hub card plays the clip).
    await expect(
      page.getByTestId("docs-header-icon").locator(".atlas-sprite"),
    ).toBeVisible();
  });

  test("founding page lists the renown for the next settlements and hides the admin note", async ({
    page,
  }) => {
    await page.goto("/docs/founding");
    await expectPlayerPage(page, "Founding settlements", "price-table");
    await expect(page.locator('[data-settlement="2"]')).toContainText("80,000");
    // Settlers cost the same for every settlement; only the renown doubles.
    await expect(page.locator('[data-settlement="3"]')).toContainText("160,000");
    await expect(page.getByTestId("settler-table")).toContainText("120 / 90 / 60 / 60");
    await expect(page.getByText("issue #447")).toHaveCount(0);
  });

  test("realm page shows the tower limit table, the four tower grounds and an example map whose steps grow the realm", async ({
    page,
  }) => {
    await page.goto("/docs/realm");
    await expectPlayerPage(page, "Extending the realm", "tower-limit-table");
    await expect(page.locator('[data-testid="tower-limit-table"] [data-from="3"]')).toContainText("1");
    await expect(page.locator('[data-testid="tower-limit-table"] [data-from="29"]')).toContainText("13");
    await expect(page.locator(".realm figure.ground")).toHaveCount(4);

    // The example map is the game's own renderer; the step picker swaps the caption.
    await expect(page.locator(".realm-example canvas")).toBeVisible();
    const caption = page.getByTestId("realm-example-caption");
    await expect(caption).toContainText("Step 1");
    const slider = page.getByTestId("realm-example-slider");
    await slider.fill("1");
    await expect(caption).toContainText("forest hex");
    await slider.fill("2");
    await expect(caption).toContainText("plain bog moss");
  });

  test("land movement page shows the example route and the unit speeds, keeps the ground costs for admins and hides the admin note", async ({
    page,
  }) => {
    await page.goto("/docs/land-movement");
    await expectPlayerPage(page, "Land movement", "pace-table");
    // The ground cost table is an admin note: players read the rules and the example map instead.
    await expect(page.getByTestId("ground-table")).toHaveCount(0);
    await expect(page.getByText("Grass is the quickest ground")).toBeVisible();
    await expect(
      page.locator('[data-testid="pace-table"] [data-unit="spearman"]'),
    ).toContainText("4");
    await expect(page.locator("#pace")).toContainText("a Spearman crosses a grass hex in 15 min");
    // The example map: the game's own renderer, with the route's steps and the Spearman's total under it. No horizontal overflow
    // at phone width (expectPlayerPage resized the viewport already).
    const example = page.getByTestId("land-example");
    await expect(example.locator("canvas")).toBeVisible();
    await expect(example.getByTestId("land-example-steps").locator("tbody tr")).toHaveCount(12);
    await expect(example.getByTestId("land-example-total")).toContainText("5 h 6 min");
    const box = await example.locator("canvas").boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    // Wide rivers: with a table of the bridge levels and no admin note about bridges "planned".
    await expect(page.locator('[data-bridge="causeway"]')).toContainText("6");
    await expect(page.locator('[data-bridge="footbridge"]')).toContainText("4");
    await expect(page.locator('[data-bridge="guarded"]')).toContainText(
      "their friends",
    );
    await expect(
      page
        .locator("#bridges")
        .getByRole("heading", { name: "Bridges over wide rivers" }),
    ).toBeVisible();
    await expect(page.getByText("planned but not in the game")).toHaveCount(0);
  });

  test("training page shows the unit dependency graph, a list per building on phones, and hides the admin note", async ({
    page,
  }) => {
    await page.goto("/docs/training");
    await expect(
      page.getByRole("heading", { level: 1, name: "Training troops" }),
    ).toBeVisible();
    const graph = page.getByTestId("unit-graph-land");
    const waterGraph = page.getByTestId("unit-graph-water");
    await expect(graph.locator("svg")).toBeVisible();
    await expect(graph.locator('svg [data-unit="spearman"]')).toBeVisible();
    await expect(graph.locator('svg [data-unit="snekkja"]')).toHaveCount(0);
    await expect(waterGraph.locator('svg [data-unit="snekkja"]')).toBeVisible();
    await graph.locator('svg [data-unit="spearman"]').click();
    await expect(page).toHaveURL(/\/docs\/units\/spearman$/);
    await page.goBack();
    // No unit needs another unit, so the graph has no arrows.
    await expect(graph.locator("[data-edge]")).toHaveCount(0);
    // The Longhouse trains nothing, so it has no lane.
    await expect(
      graph.locator('.lane-label[data-building="longhouse"]'),
    ).toHaveCount(0);
    await expect(
      graph.locator(
        '.lane-label[data-building="barracks"] [data-building-link="link"]',
      ),
    ).toHaveCount(1);
    await expect(page.getByTestId("admin-note")).toHaveCount(0);
    await expect(page.getByTestId("docs-admin-toggle")).toHaveCount(0);

    // On a phone the graph gives way to a list per building, ordered by level, without horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(graph.locator("svg")).toBeHidden();
    const barracks = page.locator('.phone-building[data-building="barracks"]');
    await expect(barracks).toBeVisible();
    await expect(barracks).toContainText("Spearman");
    const overflow = await page
      .locator(".docs-page")
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("ships page compares the Karve and the Snekkja and hides the admin note", async ({
    page,
  }) => {
    await page.goto("/docs/ships");
    await expectPlayerPage(page, "Ships and water", "ships-table");
    await expect(page.locator('[data-ship="snekkja"] [data-col="attack"]')).toHaveText("60");
    await expect(page.locator('[data-ship="karve"] [data-col="cost"]')).toContainText("250");
    await expect(page.locator("#ships").getByRole("link", { name: "Training troops" })).toHaveAttribute("href", "/docs/training");
    await expect(page.locator('[data-ship="karve"] [data-col="vision"]')).toBeVisible();
    // expectPlayerPage left the viewport at phone width, so the water graph shows as its list.
    await expect(page.getByTestId("unit-list-water").locator('a[href="/docs/units/karve"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId("unit-graph-water").locator('svg [data-unit="karve"]')).toBeVisible();
    await expect(page.getByText("Under investigation")).toHaveCount(0);
  });

  test("walls page shows the six pieces with stage and facing pickers, the example wall and the hub links to it", async ({
    page,
  }) => {
    await page.goto("/docs");
    await page.getByRole("link", { name: /^Walls/ }).click();
    await expect(page).toHaveURL(/\/docs\/walls$/);

    const cards = page.locator(".walls .tile");
    await expect(cards).toHaveCount(6);
    await expect(
      page.locator(".walls .tile .thumb .animated-building"),
    ).toHaveCount(6);
    // Regression: the thumb box used to clamp the pieces' height, squashing them flat.
    expect(
      await aspectMismatches(page.locator(".walls .animated-building")),
    ).toEqual([]);
    for (const id of [
      "straight180",
      "bend60",
      "bend120",
      "gate180",
      "end",
      "end_coast",
    ]) {
      await expect(page.locator(`#piece-${id}`)).toBeVisible();
    }

    // Stages are read off the atlas: the construction site and at least two finished stages.
    const straight = page.locator("#piece-straight180");
    await expect(
      straight.getByRole("button", { name: "Under construction" }),
    ).toBeVisible();
    await expect(
      straight.getByRole("button", { name: "Level 1", exact: true }),
    ).toBeVisible();
    await straight.getByRole("button", { name: "Under construction" }).click();
    await expect(
      straight.getByRole("button", { name: "Under construction" }),
    ).toHaveClass(/active/);
    await straight.getByRole("button", { name: "NW", exact: true }).click();
    await expect(
      straight.getByRole("button", { name: "NW", exact: true }),
    ).toHaveClass(/active/);
    await expect(straight.locator(".animated-building")).toBeVisible();

    // The example wall, drawn by the game's own map renderer, comes before the six-piece showcase,
    // which closes the page after the sieges text.
    await expect(page.locator(".wall-example canvas")).toBeVisible();
    const exampleBox = await page.locator(".wall-example canvas").boundingBox();
    const piecesBox = await straight.boundingBox();
    const siegesBox = await page.locator("#sieges").boundingBox();
    expect(exampleBox!.y).toBeLessThan(piecesBox!.y);
    expect(siegesBox!.y).toBeLessThan(piecesBox!.y);
    await expect(page.getByText("An example: a wall that ends on land")).toHaveCount(0);
    // The four grounds.
    await expect(page.locator(".walls figure.ground")).toHaveCount(4);
    await expect(
      page.getByTestId("wall-movement-diagram").locator("figure"),
    ).toHaveCount(6);
    await expect(
      page.getByTestId("wall-movement-legend").locator("li"),
    ).toHaveCount(11);

    // Sieges are player content now: rams take one level per won siege, three levels per wall hex, and Fire Hulks and Fire Rafts sent at
    // the sea end of a wall takes a level too.
    const sieges = page.locator("#sieges");
    await expect(sieges.getByRole("heading", { name: "Sieges" })).toBeVisible();
    await expect(sieges.locator("li")).toHaveCount(6);
    await expect(sieges).toContainText("Fire Hulks (10 per level) and Fire Rafts (50 per level) sent at a wall's sea end");
    await expect(sieges).toContainText("exactly one level");
    await expect(sieges).toContainText("3 levels");
    // The note on what is still not built (fire) stays admin-only.
    await expect(page.locator("#not-built")).toHaveCount(0);

    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Docs", exact: true })
      .click();
    await expect(page).toHaveURL(/\/docs$/);
  });
});

/**
 * Hover must land on the hex under the cursor even where the docs column is
 * scaled with CSS `zoom` (`.docs-scale`, style.css: 1.2x from 1600px wide).
 * Under that zoom the pointer and `getBoundingClientRect()` are in zoomed
 * pixels while the renderer's viewport is in layout pixels, so hit-tests used
 * to land `zoom` times too far from the canvas origin (the hover highlight sat
 * beside the cursor). 1280 is the unscaled control, 1920 the zoomed case.
 *
 * Probe points are fractions of the map host: the locked preview camera fits
 * the island to the canvas, so the same fraction is the same hex at any size.
 */
test.describe(
  "docs island maps hover under the docs zoom",
  { tag: "@g2" },
  () => {
    const islands = [
      {
        path: "/docs/wasted-lands",
        island: ".wasted-island",
        caption: "island-caption",
        probes: [
          { fx: 0.2, fy: 0.4, name: "Fire-mountain" },
          { fx: 0.5, fy: 0.2, name: "Wasteland" },
        ],
      },
      {
        path: "/docs/bog-lands",
        island: ".bog-island",
        caption: "bog-island-caption",
        probes: [
          { fx: 0.44, fy: 0.41, name: "River" },
          { fx: 0.65, fy: 0.6, name: "Grass" },
        ],
      },
    ];

    for (const width of [1280, 1920]) {
      for (const { path, island, caption, probes } of islands) {
        test(`${path} names the hovered hex at ${width}px wide`, async ({
          page,
          adminAuth,
        }) => {
          // The wasted-lands island is an admin note; the bog island is not.
          if (path === "/docs/wasted-lands")
            await asAdminWithNotes(page, adminAuth);
          await page.setViewportSize({ width, height: 1080 });
          await page.goto(path);
          const mapHost = page.locator(
            `${island} .map-host[data-map-ready="true"]`,
          );
          await mapHost.waitFor();
          await mapHost.scrollIntoViewIfNeeded();

          const box = (await mapHost.boundingBox())!;
          for (const { fx, fy, name } of probes) {
            await page.mouse.move(
              box.x + box.width * fx,
              box.y + box.height * fy,
            );
            await expect(page.getByTestId(caption)).toHaveText(name);
          }
        });
      }
    }
  },
);

test.describe("docs map zoom controls", { tag: "@g2" }, () => {
  test("the zoom button redraws the realm map and a plain wheel shows the ctrl hint", async ({
    page,
  }) => {
    await page.goto("/docs/realm");
    const mapHost = page.locator(
      '.realm-example .map-host[data-map-ready="true"]',
    );
    await mapHost.waitFor();
    await mapHost.scrollIntoViewIfNeeded();

    const canvas = mapHost.locator("canvas");
    const before = await canvas.screenshot();
    await mapHost.getByTestId("docs-map-zoom-in").click();
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before))
      .toBe(false);

    const box = (await mapHost.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 100);
    await expect(mapHost.getByTestId("docs-map-wheel-hint")).toBeVisible();
  });
});
