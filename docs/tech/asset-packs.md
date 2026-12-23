# Asset packs

The tiles can be drawn from more than one asset pack. There are two: `default`, and `snow`, the same tiles in winter. It is look only:
no rule reads it.

## Who decides the pack

An admin sets it per world (`/admin/worlds`, "Landscape"): `assetPack` with the instants `assetPackFrom` and `assetPackUntil`, stored on
the world and carried by the public and the admin world responses. The world is drawn in `assetPack` while now is in [from, until); no
`from` means at once, no `until` means no end, and outside that window it is the default pack. The instants are wall-clock time, not game
time.

The player can only revert: Settings → Graphics → Landscape is "As in the world" (`world`, the default) or "Standard" (`default`), stored
on the device (`bjarnoy.assetPack`).

`lib/map/assetPack.ts` holds both. `wantedAssetPack(schedule, setting, now)` is the pack to draw, `nextAssetPackChange` the next instant at
which that answer can change. The schedule of the world in play is also stored on the device (`bjarnoy.worldAssetPack`), so the next page
load starts in the right pack; without a world, and in demo mode, it is the default pack.

`followAssetPack` (`lib/map/assetPackFollower.ts`, started in `main.ts`) switches when the wanted pack changes and arms one timer for the
next instant, on the server's clock (`serverNow`). Nothing polls.

The world store sets the schedule when it joins a world. While the map is open, the push stream's `resync`, which every saved admin
setting broadcasts to the world, makes it read the world again.

## Where a pack comes from

Each pack is a folder of atlas pages in `bg_assets_hextile`, packed by 3D_assets (its README, "Asset packs"):

| pack | folder |
|---|---|
| `default` | `atlas/` |
| `snow` | `atlas-snow/` |

A pack has the default pack's frame names, frame sizes and clips. It holds **whole categories**: when `atlas-snow/` has any page of
`terrain`, every `terrain` frame is in there. A category it has no page of (the wasted lands, the frozen isles, the units) is drawn from
`atlas/`. The two are never mixed inside one category, because page numbers mean different pages in each. `assetPackPages`
(`lib/map/atlasManifests.ts`) and `mergeAssetPackIndex` (`lib/map/atlasIndex.ts`) are that rule.

Not to be confused with `ATLAS_PACKS` in `atlas.ts` (`wasted`, `frozen`, `peak`): those are parts of the world with categories of their own,
inside each asset pack.

The water masks (`build/waterDryMasks.ts`) are computed from `atlas/` only and serve every pack: a pack may not change where a tile's water is.

## Switching

`wantedAssetPack` is what should be drawn, `activeAssetPack()` what the game draws from. `switchAssetPack`
(`lib/map/assetPackSwitch.ts`) makes the second follow the first without a page load:

1. fetch the new pack's manifests for every category in use, so no art lookup comes up empty;
2. make the pack active (`activateAssetPack`) and forget all built tile art (`forgetTileArt`);
3. every mounted map loads the new ground, the buildings it has asked for and the wasted, frozen or peak art it shows, and swaps all of it in
   one rebuild (`HexMapRenderer.reloadArt`). Until then it shows the old art. Clips follow as on a first load;
4. free the pages of the old pack (`unloadInactiveAtlasPages`) and warm the network for the new one.

Step 4 waits for every map: a page freed while a sprite still shows it crashes the renderer. If the new art does not load, the maps keep the
old art and nothing is freed. During step 3 both packs' pages of the view are in GPU memory.

## Drifts

The snow tiles' flat ground is nearly plain on purpose: a tile's picture is on the map hundreds of times, and whatever stands out in it
repeats as a pattern. The relief of the snow is drawn here instead, over all tiles at once (`lib/map/snowDrifts.ts`):

- One field of wind drifts, crests across the wind and softer waves between them, with the shade they have under a low light from the
  left. Wind and light are the ones the tile art is painted with (3D_assets, `theme_snow.py`: `WIND`, `LIGHT`).
- It is worked out once, on the GPU, into a 1536 x 1536 single channel texture that repeats after 20 tile widths. Nothing invalidates
  it: it depends on neither the world nor the camera.
- A filter on the ground sprites (`terrainBase`) lays it on whatever the art shows as snow: bright pixels with next to no colour. Water,
  bare sand, moss and earth keep theirs, so a drift runs over a river's bank and stops at the water without the map knowing where that is.
- They belong to open ground and fade out towards every hex with something standing on it: a building, a wall, a camp, trees, a
  mountain (`standsOnGround` in `HexMapRenderer.ts`). Such a hex has none, and they are back at full strength in the middle of the next
  one. `planTerrainEntries` lists those hexes with the art it picks, and `SnowDrifts.setSheltered` keeps them in a 256 x 256 texture,
  one texel a hex, that is read with linear filtering. It is uploaded only when the list changed, which also shades the ground again.
- The art of such a hex has a soft shadow all over its ground, which ends at the hex's edge: a grey hexagon in the white. The same
  filter carries it on into the open hexes around it (`SHELTER_SHADOW`, the median darkness of the snow pack's own shadows at the edge)
  and lets it fade out there.
- Settlement view only, and only while the snow art is on the map: `HexMapRenderer.setWinter` turns it on in the step that swaps the art,
  as it does with the ice.

The filter sits inside the ground's cached layer ([`performance.md`](performance.md) "Cached layers"), so it runs when the ground is shaded
again and not every frame.

## Adding a pack

- 3D_assets: a theme (its README, "Asset packs"), rendered and packed into `atlas-<name>/`.
- `ASSET_PACKS` in `lib/map/assetPack.ts`.
- The folder in the globs of `atlasManifests.ts`, `atlasIndex.ts` and `atlas.ts` (a glob has to be a literal).
- What the map draws itself to match the art: the world map's ground (`WORLD_ASSET_PACK_FILL` in `HexMapRenderer.ts`), the bog borders
  (`BOG_EDGE_COLORS` in `bogEdge.ts`), the sea (`WaterLayer.setIce`: the snow pack's ice along the coast,
  [`water-shader.md`](../design/water-shader.md) §4.4f) and the relief of flat ground ("Drifts" above).
- `AssetPack` and `AssetPacks` (the wire names) in the backend's `Bjarnoy.Domain.World`.
- Its name in `adminWorlds.assetPacks`, English and German. The admin form's date labels say "Snow from/until"; reword them.
