# Wind drifts on snow and sand

The flat ground of the snow and sand tiles is nearly plain on purpose: a tile's picture is on the map hundreds of times, and whatever
stands out in it repeats as a pattern. Its relief is drawn by the map instead, over all tiles at once (`lib/map/windDrifts.ts`), in the
settlement view of every world and with every asset pack.

- One field of wind drifts: crests across the wind and softer waves between them, with the shade they have under a low light from the
  left. Wind and light are the ones the tile art is painted with (3D_assets, `theme_snow.py`: `WIND`, `LIGHT`).
- It is worked out once, on the GPU, into a 1536 x 1536 single channel texture that repeats after 20 tile widths: first the heights, then
  their shade. Nothing invalidates it: it depends on neither the world nor the camera.
- A filter on the ground sprites (`terrainBase`) lays it on whatever the art shows as snow (bright, next to no colour) or as sand (bright
  and yellow). Water, grass, moss, earth and lava keep theirs, so a drift runs over a river's bank and stops at the water without the
  map knowing where that is.
- Sand gets the same field at half the size (`DUNE_SCALE`), as dunes: a beach is only a few hexes wide.
- Drifts belong to open ground and fade out towards every hex with something standing on it: a building, a wall, a camp, trees, a
  mountain (`standsOnGround` in `HexMapRenderer.ts`). Such a hex has none, and they are back at full strength in the middle of the next
  one. `planTerrainEntries` lists those hexes with the art it picks, and `WindDrifts.setSheltered` keeps them in a 256 x 256 texture,
  one texel a hex, that is read with linear filtering. It is uploaded only when the list changed, which also shades the ground again.
- The art of such a hex has a soft shadow all over its ground, which ends at the hex's edge: on snow a grey hexagon in the white. The same
  filter carries it on into the open snow around it (`SHELTER_SHADOW`, the median darkness of the snow pack's own shadows at the edge)
  and lets it fade out there.

The filter sits inside the ground's cached layer ([`performance.md`](performance.md) "Cached layers"), so it runs when the ground is shaded
again and not every frame.
