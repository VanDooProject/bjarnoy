// `expect` here rather than from `../fixtures` on purpose: `fixtures.ts`
// imports the admin auth fixture out of this directory, so importing back
// into it would close a module cycle. It is the same `expect` object
// `fixtures.ts` re-exports — only `test` carries the autouse fixtures specs
// must not bypass.
import { expect, type Locator, type Page } from '@playwright/test';

/**
 * A long label is shown with soft hyphens in it when it has to wrap ("Weapon\u00ADsmith"), which `hasText` with a plain
 * string would not match: find it by its letters, soft hyphens allowed anywhere between them.
 */
function labelText(label: string): RegExp {
  const letters = [...label].map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(letters.join('\u00AD?'), 'i');
}

/**
 * The ring menu (issue #16) — the radial menu a hex click opens, in both
 * SettlementView and LandingView's onboarding step.
 *
 * DOM contract, previously spelled out as raw selectors in seven specs:
 * the "2a" ring caps itself at two lanes, so drilling *swaps* the inner lane
 * rather than adding an orbit outside it. `.ring-bubble.back` is the
 * reserved ‹ BACK slot, `.ring-bubble.child` the outer lane, and what is
 * left over is the root actions / build categories, depending on depth.
 */
export class RingMenuComponent {
  /** Every bubble on screen, at any depth — the "is a ring open at all" signal. */
  readonly bubbles: Locator;
  /** The reserved ‹ BACK slot. */
  readonly backBubble: Locator;
  /** The inner lane: root actions before drilling, build categories after. */
  readonly categoryBubbles: Locator;
  /** The inner-lane bubbles that open into a second lane: categories, not a lone building standing in for its category. */
  readonly drillableCategoryBubbles: Locator;
  /** The outer lane: the buildings inside the opened category. */
  readonly childBubbles: Locator;
  /** The informational cost/time/gate card docked beside the ring. */
  readonly card: Locator;
  /** The ring's own full-screen backdrop. */
  readonly backdrop: Locator;

  private readonly page: Page;
  /** Where `hover` or `click` last put the pointer: what `press` clicks. */
  private pointer: { x: number; y: number } | null = null;

  constructor(page: Page) {
    this.page = page;
    this.bubbles = page.locator('.ring-bubble');
    this.backBubble = page.locator('.ring-bubble.back');
    this.categoryBubbles = page.locator('.ring-bubble:not(.back):not(.child)');
    this.drillableCategoryBubbles = page.locator('.ring-bubble:not(.back):not(.child):not(.lone)');
    this.childBubbles = page.locator('.ring-bubble.child');
    this.card = page.locator('.ring-card');
    this.backdrop = page.locator('.ring-backdrop');
  }

  /** A bubble at any depth by label, e.g. "Build", "Upgrade". */
  action(label: string): Locator {
    return this.page.locator('.ring-bubble', { hasText: labelText(label) });
  }

  /** An inner-lane bubble by label, e.g. "Military", "Shrines", "Ships". */
  category(label: string): Locator {
    return this.page.locator('.ring-bubble:not(.back):not(.child)', { hasText: labelText(label) });
  }

  /** An outer-lane building bubble by label, e.g. "Watchtower", "Sawmill". */
  child(label: string): Locator {
    return this.page.locator('.ring-bubble.child', { hasText: labelText(label) });
  }

  /**
   * Every bubble's accessible name (its aria-label), at any depth, in **one** round trip - for the
   * assertions about which bubbles are on screen, which would otherwise be one `toHaveCount` round
   * trip per label (see `settledCentre` for what a round trip costs on this app's canvas views).
   */
  labels(): Promise<string[]> {
    return this.bubbles.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? (el.textContent ?? '').replaceAll('\u00AD', '').trim()));
  }

  /** Waits for a ring to have opened at all. */
  async waitForOpen(): Promise<void> {
    await expect(this.bubbles.first()).toBeVisible();
  }

  /**
   * The bubble's centre once it can be pointed at, found in **one** round trip.
   *
   * Every Playwright call is a round trip to a page whose render loop is busy
   * (a frame is hundreds of milliseconds on a software-rendered runner, several
   * times that with parallel workers). Before the loop was paced (framePacing.ts)
   * a bare `evaluate` measured ~1s, a `boundingBox()` ~2.5s and a
   * `locator.click()` ~5s (visible, enabled, stable and hit-target checks, each
   * its own round trip) on an otherwise idle machine; they are far cheaper now,
   * but still one wait each. A hover spelled
   * `expect(visible)` + `boundingBox()` + `mouse.move` was ~6s, so a spec that
   * drives a few dozen bubbles spent its whole budget waiting for frames.
   *
   * So the waiting happens in the page instead, one rAF at a time, for what
   * Playwright's own click waits for: the bubble is laid out, visible, enabled
   * (when `enabled`), no longer animating - nor is anything else in the ring (the bloom, a layer swap and the
   * hover lift are Web Animations; the endless glow and pulse never settle, so they do not count), and is what a
   * real pointer would hit at its centre.
   */
  private async settledCentre(bubble: Locator, enabled: boolean): Promise<{ x: number; y: number }> {
    return bubble.evaluate(
      (el, needEnabled) =>
        new Promise<{ x: number; y: number }>((resolve, reject) => {
          const deadline = performance.now() + 30_000;
          const look = () => {
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const x = r.x + r.width / 2;
            const y = r.y + r.height / 2;
            // The whole ring, not just this bubble: a layer swap staggers its bubbles in, and RingMenu ignores
            // navigation clicks until the last of them has landed - a bubble already at rest is not enough.
            const ring = el.closest('.ring-backdrop') ?? el;
            const animating = (() => {
              for (let n: Element | null = el; n; n = n.parentElement) {
                if (n.getAnimations().some((a) => a.effect?.getComputedTiming().iterations !== Infinity)) return true;
              }
              return ring.getAnimations({ subtree: true }).some((a) => a.effect?.getComputedTiming().iterations !== Infinity);
            })();
            const top = document.elementFromPoint(x, y);
            const box = `${r.x},${r.y},${r.width},${r.height}`;
            const ready =
              r.width > 0 &&
              r.height > 0 &&
              style.visibility !== 'hidden' &&
              !(needEnabled && (el as HTMLButtonElement).disabled) &&
              !animating &&
              top !== null &&
              el.contains(top);
            if (ready) resolve({ x, y });
            else if (performance.now() > deadline) reject(new Error(`ring bubble never became pointable (box ${box}, animating ${animating}, top ${top?.className})`));
            else requestAnimationFrame(look);
          };
          look();
        }),
      enabled,
    );
  }

  /**
   * Moves the real pointer onto a bubble's centre — what previews a building's
   * card (hover never navigates any more), and `steps` is what makes that a
   * genuine pointer traversal rather than a teleport the component's own
   * enter/leave handling can miss.
   */
  async hover(bubble: Locator): Promise<void> {
    const { x, y } = await this.settledCentre(bubble, false);
    await this.page.mouse.move(x, y, { steps: 3 });
    this.pointer = { x, y };
  }

  /**
   * Presses and releases the real pointer where `hover(bubble)` left it - that is a click on the bubble.
   *
   * One `mouse.click`, not `mouse.down()` then `mouse.up()`: for a premium account the build ring's bubbles are holdable
   * (LONG_PRESS_MS, quick upgrade), and between two separate calls a loaded runner (its own stalls, the trace's DOM
   * snapshot before each input call) can leave the button down past that, so the ring saw a hold and swallowed the click.
   * `mouse.click` sends press and release back to back.
   */
  async press(): Promise<void> {
    if (!this.pointer) throw new Error('ring.press() needs ring.hover(bubble) first');
    await this.page.mouse.click(this.pointer.x, this.pointer.y);
  }

  /** Moves the real pointer onto a bubble and clicks it — how the ring navigates (hover only previews). */
  async click(bubble: Locator): Promise<void> {
    const { x, y } = await this.settledCentre(bubble, true);
    await this.page.mouse.move(x, y, { steps: 3 });
    this.pointer = { x, y };
    await this.press();
  }

  /** Root "Build" action → the build categories on the inner lane. */
  async openBuildCategories(): Promise<void> {
    await this.click(this.action('Build').first());
    await this.settledLayer();
  }

  /** A named category → its buildings on the outer lane. */
  async openCategory(label: string): Promise<void> {
    await this.click(this.category(label).first());
    await this.settledLayer();
  }

  /**
   * Waits for a layer change to finish. The outgoing layer leaves first (a short fade under reduced motion, which
   * this suite emulates), so right after a click the bubbles on screen can still be the previous layer's. Specs that
   * tap bubbles themselves (rather than through `click`) call this between taps.
   */
  async settledLayer(): Promise<void> {
    await expect(this.backdrop).not.toHaveAttribute('data-swapping');
  }

  /**
   * The first category, for the specs that only care about "whatever this
   * terrain offers" rather than a named one.
   */
  async openFirstCategory(): Promise<void> {
    await this.click(this.categoryBubbles.first());
    await this.settledLayer();
  }

  /**
   * Builds `building` through the ring on the already-clicked hex, the way a player does: Build hub, then
   * the category, then the building (the ring is the map's own, see useBuildRing). A category that holds only this one
   * building on the hex is not offered: the building sits on the Build lane itself, so pass `null` as the category.
   * A phone taps (the first tap on a building arms it and docks its card, the second commits); desktop clicks with the
   * real pointer.
   */
  async build(category: string | null, building: string): Promise<void> {
    await this.waitForOpen();
    const phone = (this.page.viewportSize()?.width ?? 1280) <= 768;
    if (phone) {
      await this.action('Build').first().tap();
      await this.settledLayer();
      if (category !== null) {
        await this.category(category).first().tap();
        await this.settledLayer();
      }
      const bubble = (category === null ? this.category(building) : this.child(building)).first();
      await expect(bubble).toBeVisible();
      await bubble.tap();
      await bubble.tap();
      return;
    }
    await this.openBuildCategories();
    if (category === null) {
      await this.click(this.category(building).first());
      return;
    }
    await this.openCategory(category);
    await this.click(this.child(building).first());
  }
}
