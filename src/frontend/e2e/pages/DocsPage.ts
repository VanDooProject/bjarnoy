import { expect, type Page, type Request } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** An atlas page manifest as the build emits it: `<category>-<page>-<hash>.json` (lib/map/atlasManifests.ts). */
const ATLAS_MANIFEST_FILE = /^[a-z0-9-]+-\d+-[A-Za-z0-9_-]{8}\.json$/;
const BUILT_ASSETS = fileURLToPath(new URL('../../dist/assets', import.meta.url));

/**
 * Starts counting the atlas manifests the page fetches; call before the navigation. The docs pages with art fetch every
 * manifest (router/atlasGuard.ts) one category after the other and fill their art in as each arrives, so the art is only
 * final once the last one is in. Tiny manifests are inlined into the bundle as data URLs and never hit the network, so
 * the expected count is the manifest files the build emitted into `dist/assets`, which the e2e server serves.
 */
function trackAtlasManifests(page: Page): () => Promise<void> {
  const expected = readdirSync(BUILT_ASSETS).filter((file) => ATLAS_MANIFEST_FILE.test(file)).length;
  const finished = new Set<string>();
  const onFinished = (request: Request) => {
    const file = new URL(request.url()).pathname.split('/').pop() ?? '';
    if (ATLAS_MANIFEST_FILE.test(file)) finished.add(file);
  };
  page.on('requestfinished', onFinished);
  return async () => {
    // ~10 MB of JSON in sequence: bounded by the test's own timeout, not expect's 5s.
    await expect.poll(() => finished.size, { message: 'atlas manifests fetched', timeout: 0 }).toBe(expected);
    page.off('requestfinished', onFinished);
  };
}

/** The in-game docs (`/docs`). */
export class DocsPage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get heading() {
    return this.page.getByRole('heading', { level: 1 });
  }

  /** Opens the docs hub and waits for its page heading. */
  static async openHub(page: Page): Promise<DocsPage> {
    await page.goto('/docs');
    const docs = new DocsPage(page);
    await expect(docs.heading).toBeVisible();
    return docs;
  }

  /** Opens the tech tree page and waits until the catalogue has rendered its building sections and their final art has loaded. */
  static async openTechTree(page: Page): Promise<DocsPage> {
    const manifestsFetched = trackAtlasManifests(page);
    await page.goto('/docs/tech-tree');
    const docs = new DocsPage(page);
    await expect(docs.heading).toBeVisible();
    await expect(page.locator('section.building').first()).toBeVisible();
    await manifestsFetched();
    await docs.artLoaded();
    return docs;
  }

  /** Opens the tile docs page (`/docs/tiles`) and waits until its final tile art has loaded. */
  static async openTiles(page: Page): Promise<DocsPage> {
    const manifestsFetched = trackAtlasManifests(page);
    await page.goto('/docs/tiles');
    const docs = new DocsPage(page);
    await expect(docs.heading).toBeVisible();
    await expect(page.locator('.atlas-sprite').first()).toBeVisible();
    await manifestsFetched();
    await docs.artLoaded();
    return docs;
  }

  /**
   * Waits until the art the page shows is final: its manifests are in (see `trackAtlasManifests`), the frame after the
   * last one is rendered and every `<img>` (the tech tree's graph cards and section thumbnails) is decoded. The atlas
   * pictures (`.atlas-sprite`, CSS backgrounds) need no wait of their own: with checker imaging off
   * (playwright.config.ts) a frame is only drawn once its pictures are decoded. They are not decoded ahead from here
   * either: whether a frame then reused that full-size decode or decoded at its own scale varied from run to run, by a
   * few pixels of filtered art.
   */
  async artLoaded(): Promise<void> {
    await this.page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all([...document.querySelectorAll('img')].map((img) => img.decode()));
    });
  }
}
