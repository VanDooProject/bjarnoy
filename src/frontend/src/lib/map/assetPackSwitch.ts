// Switches the running game to another asset pack (assetPack.ts) without a page load: the wanted pack changed (assetPackFollower.ts).
//
// The order is what keeps a map from ever drawing a freed texture: the new pack becomes the active one and the tile art is forgotten, every
// mounted map loads the new art and swaps to it while the old stays on screen, and only when all of them have is the old pack freed.
// HTML art (docs, ring menu, building modal) looks its frames up in the manifests, which are loaded before the switch.
import { unloadInactiveAtlasPages, warmUpAtlas } from './atlas';
import { activateAssetPack, loadAssetPackManifests } from './atlasManifests';
import { activeAssetPack, type AssetPack } from './assetPack';
import { forgetTileArt } from './textures';

/** What draws tile art and has to load it again after a switch: resolves once it holds no texture of the old pack any more. */
export type ReloadArt = () => Promise<void>;

const consumers = new Set<ReloadArt>();

/** Registers a mounted map; returns the function that unregisters it. */
export function onAssetPackSwitch(reload: ReloadArt): () => void {
  consumers.add(reload);
  return () => consumers.delete(reload);
}

let latest = 0;

/** Switches to `pack`. A later call takes over from one still running. When art fails to load, the maps keep the art they have. */
export async function switchAssetPack(pack: AssetPack): Promise<void> {
  const mine = ++latest;
  await loadAssetPackManifests(pack);
  if (mine !== latest || pack === activeAssetPack()) return;
  activateAssetPack(pack);
  forgetTileArt();
  const failed = (await Promise.allSettled([...consumers].map((reload) => reload()))).filter((r) => r.status === 'rejected');
  if (mine !== latest) return;
  // A map that could not load the new pack still draws the old one.
  if (failed.length > 0) throw failed[0].reason;
  await unloadInactiveAtlasPages();
  await warmUpAtlas();
}
