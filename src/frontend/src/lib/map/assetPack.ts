// Which asset pack the game draws its tiles from: the player's per-device setting ("Landscape", Settings → Graphics) and
// the pack that is in use.
//
// An asset pack is a whole look for the tile art. `default` is the art in `bg_assets_hextile/atlas/`; every other pack is
// a folder next to it (`atlas-snow/`: the same tiles in winter), packed by 3D_assets (README, "Asset packs"). A pack has
// the same frame names, sizes and clips as the default one and holds whole atlas categories: a category it has no pages
// for (the wasted lands, the units) is drawn from the default pack. Not to be confused with atlas.ts' `ATLAS_PACKS`
// (wasted, frozen, peak), which are parts of the world split into categories of their own, inside each asset pack.
//
// Free of Pixi, like atlasManifests.ts, which resolves a category to the active pack's pages.
import { createChoicePreference } from '../perf/choicePreference';

export const ASSET_PACKS = ['default', 'snow'] as const;
export type AssetPack = (typeof ASSET_PACKS)[number];

/** What the player picked. The map follows it through `switchAssetPack` (assetPackSwitch.ts), started from main.ts. */
export const assetPackPreference = createChoicePreference<AssetPack>('bjarnoy.assetPack', ASSET_PACKS, 'default');

let active: AssetPack = assetPackPreference.setting;

/** The pack every art lookup resolves to: the setting at page load, then whatever `switchAssetPack` last switched to. */
export function activeAssetPack(): AssetPack {
  return active;
}

/** Only for atlasManifests.ts' `activateAssetPack`, which swaps the manifests in the same step. */
export function setActiveAssetPack(pack: AssetPack): void {
  active = pack;
}
