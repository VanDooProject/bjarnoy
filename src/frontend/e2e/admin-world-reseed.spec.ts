import type { Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { waitForMapReady } from './support/render';

/**
 * Issue #133: an admin picks a candidate seed, sees the map it produces
 * rendered by the real world-map renderer, and only then commits it.
 *
 * Like admin-activity.spec.ts, this runs against demo mode (`vite preview`
 * with no backend behind it — see playwright.config.ts), so the two admin
 * endpoints are mocked; the backend's own guard and cascade are covered by
 * AdminWorldEndpointsTests. What is genuinely exercised here is the part that
 * cannot be unit-tested: the preview response actually driving
 * `HexMapRenderer` in `world` mode, which never applies fog — the reason
 * "no fog" needed no new code at all.
 */

const WORLD = {
  id: 'world-1',
  name: 'Midgard',
  status: 'active',
  maxPlayers: 500,
  playerCount: 1,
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
  generation: {
    islandCellSize: 260,
    islandChance: 0.8,
    islandMinWidth: 21,
    islandMaxWidth: 40,
    islandMinSegments: 5,
    islandMaxSegments: 9,
    islandMinElongation: 5,
    islandMaxElongation: 8,
    islandMinBend: 0.12,
    islandMaxBend: 0.35,
    islandCoastWarp: 9.5,
    islandCoastWarpScale: 42,
    islandCoastNoise: 1,
    islandCoastNoiseScale: 49,
    islandSmallShare: 0.3,
    islandLargeShare: 0.12,
    beachThreshold: 0.9,
    mountainThreshold: 0.4,
    mountainRockiness: 0.72,
    forestRockiness: 0.52,
    minimumIslandTiles: 6,
    // A world created before the island-density change: legacy reach budget, no min gap.
    islandMaxReach: 0,
    islandMinGap: 0,
    generationVersion: 1,
  },
};

/**
 * A small but real preview payload: two islands with a river, positioned where
 * seed 4242's terrain (default generation, radius 4000) actually puts land, so
 * the labels the renderer draws sit over the generated islands rather than in
 * open sea. Islands are ~150 hexes across and far apart now, so these are the
 * two nearest the origin.
 */
const PREVIEW = {
  worldId: WORLD.id,
  seed: 4242,
  radius: 4000,
  islandCount: 2,
  landTileCount: 9600,
  islands: [
    {
      index: 0,
      name: 'Skarnsey',
      q: -119,
      r: -125,
      tileCount: 5200,
      startPositions: [{ q: -119, r: -125 }],
      riverTiles: [{ q: -119, r: -125, shape: 'spring', inDirections: [], outDirection: 'E' }],
      giants: [],
      camps: [],
      bogTiles: [],
      wasted: false,
    },
    {
      index: 1,
      name: 'Vargholm',
      q: 315,
      r: -308,
      tileCount: 4400,
      startPositions: [{ q: 315, r: -308 }],
      riverTiles: [],
      giants: [],
      camps: [],
      bogTiles: [],
      wasted: false,
    },
  ],
  generation: { ...WORLD.generation, worldRadius: 4000 },
  review: {
    summary: {
      seed: 4242,
      radius: 4000,
      greenIslands: 2,
      wastedIslands: 0,
      landTiles: 9600,
      landingSpots: 2,
      islandsWithLandingCandidate: 2,
      islandsWithoutLandingSpots: 0,
      islandsMissingBog: 0,
      cutOffRegions: 1,
      cutOffTiles: 64,
      cutOffShare: 0.0067,
      worstIslandCutOffShare: 0.012,
      bogRuleViolations: 0,
      inlandRiverMouths: 0,
      wastedNearGreen: 0,
      errors: 0,
      warnings: 1,
      infos: 0,
    },
    findings: [
      {
        kind: 'cutOffLand',
        severity: 'warn',
        island: 1,
        q: 315,
        r: -308,
        size: 64,
        message: '64 walkable hexes cut off by mountains and wide rivers (1.5% of the island\'s walkable land)',
      },
    ],
  },
};

test.describe('admin world reseed', { tag: '@g2' }, () => {
  test('previews a candidate seed on the world map, then commits it behind two confirmations', async ({
    page,
    adminAuth,
  }) => {
    await adminAuth.login();
    await page.route('**/api/v1/admin/worlds', (route: Route) => route.fulfill({ json: [WORLD] }));

    let previewBody: unknown = null;
    await page.route('**/api/v1/admin/worlds/*/preview-seed', (route: Route) => {
      previewBody = route.request().postDataJSON();
      route.fulfill({ json: PREVIEW });
    });

    let reseedBody: unknown = null;
    await page.route('**/api/v1/admin/worlds/*/reseed', (route: Route) => {
      reseedBody = route.request().postDataJSON();
      route.fulfill({
        json: {
          world: { ...WORLD, playerCount: 0 },
          seed: PREVIEW.seed,
          islandCount: PREVIEW.islandCount,
          deletedSettlements: 1,
        },
      });
    });

    // Reached through the real admin UI, not a direct goto: the link from the
    // worlds list is the entry point the issue asks for.
    await page.goto('/admin/worlds');
    await page.getByRole('link', { name: 'Reseed map…' }).click();
    await page.waitForURL('**/admin/worlds/world-1/reseed');
    await expect(page.getByRole('heading', { name: /Reseed/ })).toBeVisible();

    // Nothing to commit before a map has been looked at.
    await expect(page.locator('#confirm-name')).toHaveCount(0);

    await page.locator('#seed').fill(String(PREVIEW.seed));
    await page.getByRole('button', { name: 'Preview seed' }).click();

    await expect(page.getByTestId('preview-summary')).toContainText('2 islands');
    // The generation form is pre-filled from the world's current values (see
    // AdminWorldReseedView's resetGenerationToCurrent), so an untouched
    // preview request sends them back unchanged.
    expect(previewBody).toEqual({ seed: PREVIEW.seed, generation: WORLD.generation });

    // The real renderer mounted and drew a frame — same signal every other
    // map-bearing spec waits on.
    await waitForMapReady(page);

    // The candidate's world review sits beside the map; a finding centres the map on its hex.
    await expect(page.getByTestId('world-review')).toContainText('1 warnings');
    await page.getByTestId('review-finding').first().click();
    await expect(page.getByTestId('review-finding').first()).toHaveClass(/selected/);

    const canvas = page.locator('.map-panel canvas');
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);

    // Wrong name: still refused, however hard the button is clicked.
    const commit = page.getByRole('button', { name: 'Reseed world' });
    await page.locator('#confirm-name').fill('midgard');
    await expect(commit).toBeDisabled();

    await page.locator('#confirm-name').fill(WORLD.name);
    await expect(commit).toBeEnabled();

    page.once('dialog', (dialog) => {
      expect(dialog.message()).toContain(WORLD.name);
      void dialog.accept();
    });
    await commit.click();

    await expect(page.getByTestId('reseed-done')).toContainText('1 settlement(s) deleted');
    expect(reseedBody).toEqual({
      confirmWorldName: WORLD.name,
      seed: PREVIEW.seed,
      generation: WORLD.generation,
    });
  });
});
