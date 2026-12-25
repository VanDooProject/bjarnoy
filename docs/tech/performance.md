# Performance: tile art, memory and frame rate

The map's cost is dominated by one thing: tile art. It ships as WebP atlas
pages, and a WebP is only small on the wire. Once the browser decodes a page
for the GPU it is plain RGBA, 4 bytes per pixel, so every 2048 × 2048 page
costs **16 MiB** of memory, however well it compressed. This doc says what
loads when, what it costs, and the settings that decide it.

The rules for new code that follow from these measurements are in `docs/tech/performance-rules.md`.

## What the atlases cost

Measured from the vendored `bg_assets_hextile` atlas (pinned at `c70ef8f`):

| Category | Pages | Download (WebP) | Manifest JSON | Decoded (GPU/RAM) | Loaded |
| --- | ---: | ---: | ---: | ---: | --- |
| `terrain` | 3 | 4.0 MB | 0.20 MB | 48 MiB | always, first (landing page, map) |
| `buildings-static` | 11 | 10.6 MB | 0.68 MB | 176 MiB | settlement view |
| `buildings-anim` | 47 | 46.5 MB | 6.12 MB | **752 MiB** | only while animations are on, and only the pages of the clips the map draws (see "Animations load on demand") |
| `wasted-terrain` | 2 | 2.9 MB | 0.11 MB | 32 MiB | once the world's endboss has triggered |
| `wasted-buildings-static` | 3 | 1.9 MB | 0.10 MB | 32 MiB | same |
| `wasted-buildings-anim` | 10 | 3.8 MB | 0.85 MB | 160 MiB | same, and only once the wasted pack is revealed |
| `frozen-terrain` | 2 | 2.1 MB | 0.09 MB | 32 MiB | worlds with `FrozenIslesEnabled` |
| `showcase` | 68 | 31.9 MB | 0.88 MB | 1088 MiB | docs pages only, never the game |

A player on a normal world, with animations off, holds terrain plus static
buildings: about **224 MiB**. Loading every animation page would add 752 MiB
on top (912 MiB with the wasted pack), which is why animations load on
demand (below) and why they are the setting this doc is mostly about.
The animation rows are re-measured on the current pin (`3176303`); the other
rows are from `c70ef8f`.

Every animated clip also has a static frame in the static/terrain atlases,
so turning animations off never leaves a building without art: the map just
draws the static frame.

### Where the savings came from

- **Parts-only animation frames** (3D_assets#92): an animation frame used to
  be the whole building re-rendered per frame. It is now only the moving
  parts, drawn over one `_rest` image of the building with those parts
  hidden. Across all tiles: 48 → 27 pages, 62 → 30 MB download,
  805 → 453 MiB decoded. The giant volcano gained nothing, because its cone
  meshes are tagged as animated; splitting the lava faces into their own
  meshes would fix that.
- **Packs by family** (3D_assets#93, bjarnoy#299): the wasted and frozen
  art live in their own `wasted-*`/`frozen-*` categories and load only when
  the world actually has them (see "Packs" below).
- **Animations on auto** (see below): the anim categories are not loaded at
  all until the device has shown it can afford them.
- **Animations load on demand** (see "Animations load on demand"): once they
  are on, only the pages of the clips the map draws are loaded, and the anim
  webp pages are never prefetched in the background.

### Mipmaps

Every atlas page is uploaded with GPU mipmaps (`enableAtlasMipmaps` in `atlas.ts`). Zoomed out, a tile is drawn at a third of
its art size or less; without mipmaps each screen pixel reads one texel of the full-size page, which aliases and costs fill:
20 ms against 8.5 ms GPU per frame at zoom 0.38 on the 2026-12-12 test machine ("Rendering baseline" below). No change at
zoom 0.81. The mip chain adds a third to each page's GPU memory (the "Decoded" column above, times 4/3).

Mipmaps need the atlas packed for them (`3D_assets` `build_atlas.py`, default since VanDooProject/3D_assets#236):

- an 8 px gutter between cells, so mip levels down to 2–3 (zoom 0.22) don't pull a neighbouring cell's pixels into a sprite's
  edge;
- base cells grown 4 px past their hex (edge bleed), so neighbouring ground tiles overlap. Without it the hex's soft edge
  widens in the smaller mip levels and the tile behind shows through as a thin grey seam.

The water and river masks are cut to the base tile without that bleed (`unbledBaseTrim`, `ATLAS_BASE_EDGE_BLEED = 4` in
`dryMaskCore.ts`, mirroring `build_atlas.py`'s `DEFAULT_EDGE_BLEED`; the manifest doesn't record it). Cut to the grown trim,
the river flow solved over a larger cell and the bend seams kinked (`riverSeam.test.ts` (j) 20.8° against a 20° limit).

Measured 2026-12-14 on the re-packed art (bg_assets_hextile a283e35), same machine and harness as the 2026-12-12 baseline
(Intel UHD, Edge, 1440x900, DPR 1, 10 s windows), A with mipmaps, B with `enableAtlasMipmaps` emptied:

| Scene | A drawn/s | A GPU med/p95 ms | A GPU ms/s | B drawn/s | B GPU med/p95 ms | B GPU ms/s |
|---|---:|---:|---:|---:|---:|---:|
| Settlement idle, zoom 0.381 | 11.8 | 22.6/38.5 | 302 | 12.2 | 31.8/48.8 | 391 |
| Drag pan 5 s | 30.6 | 17.1/43.3 | 583 | 25.8 | 23.2/59.8 | 662 |
| Wheel zoom 10 s | 28.4 | 22.0/44.9 | 613 | 28.6 | 21.7/50.9 | 666 |
| World idle, zoom 0.38 | 9.8 | 23.2/24.0 | 209 | 9.8 | 23.4/24.3 | 213 |

- Load time is unchanged (settlement click to first frames 4.47 s in both; page open to map ready 9.9 against 9.2 s, one run).
- Pixi texture memory (estimated as w×h×4, plus a third for mipmapped textures) settles at 410 against 340 MB, and 679 against
  542 MB after drag, zoom and world.
- No grey seams between ground tiles in A. Small sprites (rocks, tufts) are slightly softer than in B.
- The world map hardly changes: its default view draws little atlas art.

## Packs

`build_atlas.py` splits the art into a core pack and one pack per family
(`CONFIG["packs"]`), each with its own `terrain`/`buildings-static`/
`buildings-anim` categories. The map loads a pack only once the world
reveals it:

- **core**: always.
- **wasted**: once the world's endboss has triggered
  (`WorldModel.isWastedRevealed`, from the world's `endbossTriggered`).
  `HexMapRenderer.maybeLoadWastedPack` runs from every rebuild, so a reveal
  mid-session loads it too.
- **frozen**: worlds with the `FrozenIslesEnabled` flag, set per world in
  the admin UI (`HexMapRenderer.maybeLoadFrozenPack`). Nothing generates
  frozen terrain yet; the flag is where the planned northern frozen isles
  (with their ground treasures) will hang off.

Showcase renders are docs art and never load in the game.

## Animations: auto, on, off

The setting is **per device** (localStorage `bjarnoy.animations`), not per
account: the same player may want animations on a desktop and not on a
phone. It is in the Settings dialog (Graphics →
Building animations), open to anonymous players too, next to a line saying what it currently resolves to and
why. Water motion, fog drift and menu animations sit beside it (localStorage
`bjarnoy.motion.water|fog|hud`): each is Auto/On/Off, where Auto follows the
device's own "reduce motion" setting (shown at the top of the section) and Off
freezes water/fog in place rather than hiding them.

| Setting | Result |
| --- | --- |
| **Auto** (default) | Off at first. Enabled only once the map has run at ≥ 30 fps for 10 s *without* animations. Turned off again if it then drops below 30 fps for 5 s, and stays off for the rest of the page session. Off outright under reduced motion or data saver. |
| **On** | Always on, on this device, even with reduced motion or data saver: the player chose it explicitly. |
| **Off** | Always off. |

Why these rules:

- **Measure without animations first.** The question auto answers is "can
  this device afford 304 MiB more and the per-frame clip updates?". A device
  that barely holds 30 fps on the static map can't, so it never starts
  loading them.
- **10 s sustained, averaged over 1 s buckets.** One long frame (a GC, a
  rebuild after a pan) is not the device being slow, so single hitches don't
  restart the window; a second that averages under 30 fps does. The bar is
  the same 30 fps that turns animations off again, and the window is short,
  so a normal desktop gets there instead of losing the streak to an
  occasional slow second (55 fps for 30 s rarely finished on real hardware).
- **Shown live.** Under "Building animations" the Graphics settings show the
  last second's fps and how many of the 10 s are collected
  (`animationPreference.progress`).
- **Latch off.** Animations themselves cost frames. Without the latch, a
  device on the edge would load them, drop below 30, unload, recover, load
  again, and pay the download and decode each time.
- **Measured on the map, in both modes.** The renderer feeds the governor
  every Pixi tick (`animationPreference.feedFrame`), on the world map as well
  as in a settlement: it is judging the device's general frame cost, so a
  session that starts on the world map arrives at its first settlement with
  the measurement already under way.
- **Reduced motion and data saver** (`prefers-reduced-motion: reduce`,
  `navigator.connection.saveData`) mean no animations and no anim download
  in auto. The Settings dialog shows which one is
  why.

### Animations load on demand

Turning animations on does not load the anim categories. The clips of
`buildings-anim`/`wasted-buildings-anim` are spread over many pages (47 and 10
today, 752 MiB and 160 MiB decoded), but one family in one orientation sits on
a handful of them. After each rebuild the settlement view collects the
*units* it just drew (`family/orientation`, e.g. `forest_taiga/SE`:
`animUnitFor`, and for giants the family and orientation of the drawn giant
art) and asks `requestAnimUnits` for the units it has not asked for yet.
`atlas.ts` maps each unit to the pages whose manifest `clips` block carries
it (`animUnitPages`; a billboard clip with orientation `*` adds its pages to
every orientation of its family) and loads just those (`loadAtlasPages`),
page by page: each page that lands is merged into the map's textures and
the map rebuilds. Panning to ground with new units loads only their pages.

- A clip's frames and its rest image are always on one page, so a page is
  complete in itself. A loaded page also carries the clips of other units
  that share it; they play too.
- Pages stay loaded until animations are turned off; nothing is evicted while
  they may still be on screen. Pages are cached per page, so a page is loaded
  once whether it was requested alone or as part of its category.
- The anim webp pages are not prefetched in the background any more
  (`isPrefetchedCategory` is false for `buildings-anim` and
  `*-buildings-anim`); the manifests still are, they are small.
- Once the wasted pack is revealed, every unit requested so far (and each
  later one) is also asked of `wasted-buildings-anim`.
- The intro's "animations" progress row counts the pages requested so far, so
  its total grows as the map asks for more.
- Measured 2026-12-12 (demo world, fresh settlement, animations On, three
  pans): 12 `buildings-anim` pages requested (192 MiB decoded), against all 47
  (752 MiB) plus the 10 `wasted-buildings-anim` pages the background prefetch
  downloaded before. Ten of the twelve are forest sway (mixed, taiga, birch),
  which nearly every view has.
- One loader serves every map on the page (the landing page's founding
  preview and the settlement view are two). A request for a unit whose pages
  another map already loaded hands out the loaded clips once, and a request
  for pages another map is still loading waits for them and hands them out
  too; otherwise the second map would never get its clips.
- Run 7 (2026-12-13, Intel UHD, Edge, 1440 × 900, demo settlement, animations
  On, 10 s after the settlement is drawn), main → this change: 216 → 171 atlas
  pages requested (155.5 → 118.3 MB downloaded), of which `buildings-anim`
  57 → 12 (50.3 → 13.0 MB); a pan added no pages on either; settlement click
  to drawn 4.2 s on both; Pixi's managed textures (w × h × 4) 461 → 277 MB.
  The 122 showcase pages (59 MB) load in the background on both. That build
  still had the bug above (no clip played); the fix changes which caller gets
  the clips, not which pages load.

Turning animations off (by setting, or auto dropping them) releases the
anim pages' textures (`unloadAtlasCategory`, `Assets.unload` for the pages
that were loaded), so the memory really comes back rather than just stopping
playback. The code is in
`src/frontend/src/lib/perf/animationPreference.ts` (setting, governor,
resolution), `HexMapRenderer.setAnimationsEnabled`/`requestDrawnAnimUnits`/
`syncAnimationAtlases` (load and unload) and `components/settings/AnimationPreferences.vue` (shown
in the Settings dialog, `components/settings/SettingsModal.vue` →
`components/settings/DeviceSettings.vue`).

Docs pages (the tile docs, the wasted lands page) play their own clips with
`useAnimationClock`: frozen under Off, and under reduced motion unless the
setting is On. They don't run the fps governor.

## Redraws and motion rates

The map draws a frame only when something visible changed (`renderOnChange.ts`): a camera move, hover, markers, a
texture or a shader uniform. Its motion steps at capped rates, each a `MotionClock`:

| Motion | Steps per second |
| --- | ---: |
| Shared step: building clips, sea, river flow, the world map's wave squiggles, lake gusts, fog drift, while a building clip plays (`CLIP_MOTION_STEP_MS`) | 12 |
| The same step while no building clip plays: animations off, the world map, no animated building in view (`SLOW_MOTION_STEP_MS`) | 10 |
| The fog's reveal cross-fade (`MOTION_STEP_MS`) | 30 |

Every step that changes something on screen redraws the whole map, so the rate of the motion that is always on decides how often
an untouched map redraws. One step for all of it means a redraw carries every kind of motion at once instead of the clips and the
water each forcing their own. 12 fps is a multiple of the clips' common 6, 4 and 12 fps, and while clips play they advance by whole
steps (`wholeSteps`), so a 6 fps clip changes frame on exactly every second step. Without clips the step drops to 10 fps: all of
the slow motion moves slowly (the river's ripples at 0.4 periods per second, the lake gust once every 2.7 s, the forest it follows
steps at 6 fps), so 10 steps a second read as smooth. A frame drawn for another reason (a pan, a hover) still draws it as of its
last step.

Measured 2026-12-12 (same machine and method as "Rendering baseline" below, settlement at zoom 0.38, idle, 20 s windows), clips at
30 fps and water at 10 against the shared step:

| View | Redraws/s before → after | GPU busy ms/s before → after |
| --- | ---: | ---: |
| Settlement, animations on | 17.7 → 11.5 | 526 → 357 |
| Settlement, animations off | 9.8 → 9.8 | 311 → 301 |
| World map | 14.1 → 13.9 | 290 → 289 |

A drawn frame costs the same (about 31 ms GPU on that machine); the saving is entirely fewer frames. With the clips on the 30 fps
grid, about 1 clip frame in 10 came early (133 ms instead of 167); on the shared step 6 fps clips hold for 167 ms.

## Cached layers

The settlement view is fill-bound, and most of what is drawn is static between camera moves. A `LayerCache` (`layerCache.ts`) shades a
group of nodes into one texture that covers the viewport plus a 10% margin on each side, and every frame that does not need new pixels
draws that texture as one sprite in the group's layer slot. There are three, in this order (bottom to top; world mode has none of the
ground and top caches and keeps its own order):

| Cache | Nodes | Slot | On when | Debug flag (Water debug panel) | Texture sampling |
|---|---|---|---|---|---|
| ground | `terrainBase`, bog edge fringe, troop figures' greyed grounds | `ground` | settlement mode | `groundCache`, "Cached ground texture" | linear |
| water | bog lake gust, sea mesh, river flow mesh | `water` | always | `waterCache`, "Cached water texture" | nearest |
| top | `realmWash`, `borders`, `terrainTop` (troop figures and their greyed tops among its tops) | `top` | settlement mode | `topCache`, "Cached buildings texture" | linear |

Between the ground and the water sits the hover outline; above the top cache the reach wash, mill reach, pinned highlight and build
ghost stay live, as do the fog filter, the mist and the markers.

- A cache is shaded again when its output can have changed: Pixi reports a pending change in one of its nodes (a texture swap, a
  sprite's visibility or alpha, a Graphics redraw), a shader or mask it watches changed (a uniform, a bound texture), `invalidate()` (a
  resize, a mode switch, a mask redrawn in place), a pan past the margin, and a zoom: while zooming at most 10 times a second (the old
  texture is shown stretched in between), and once more when the zoom settles.
- Every other frame (a hover change, a fog drift step, a pan inside the margin) draws the textures: one texture copy each.
- The top cache stays on while building clips play. In the demo settlement at 1440 × 900, 142 clips are in view (141 of them the
  trees' shared-clock wind sway), all at 6 fps on the shared 12 fps step: every clip changes its frame on the same steps, every second
  one. So the texture is shaded 6 times a second and drawn as is on the 6 steps between, instead of every top sprite being drawn 12
  times a second. (Drawing only the animated sprites live over a cache of the rest does not work here: a sprite in front of an animated
  one has to be drawn after it, and that chain covered 836 of the 1238 top sprites.)
- With a flag off (or in world mode for ground and top) the nodes sit in the slot, in the world container, and are drawn directly.
- The caches' textures are multisampled when the canvas is (`antialiasPreference`), so vector strokes (borders, bog edges) keep their
  edges; the water texture has none.
- Memory: one RGBA texture of (w+2m)(h+2m)·DPR²·4 bytes per cache, three in all, about 30 MB each on a 1440x900 screen at 2x (more with
  multisampling).
- `HexMapRenderer` exposes `waterShadeCount`, `groundShadeCount` and `topShadeCount` for benchmarks.

### Bog edges cut out of the lake mask

The bog lake gust used to sit under the bog edge fringe (`bogEdges`), because the fringe paints moss over a lake tile's rim and the lake
mask is baked from the tile art alone. That kept the gust out of the water cache. Now `refreshBogLake` draws the lake wet masks and then
erases the fringe (both halves, peat rims and moss) from the same render texture (`MaskRenderTarget.cut`: `blendMode: 'erase'`, no
clear, the transform the mask was drawn with), so the gust is the first mesh in the water cache. It runs from `rebuildAll` after
`rebuildBogEdges`, so it follows both changes of lake entries and of bog edges.

### Measurements

- Water cache alone, measured on the 2026-12-12 baseline machine (Intel UHD, 1440 × 900, DPR 1, GPU timer query, one 10 s window each),
  cache on vs off on the same build with default settings: world map idle 23.1 → 11.9 ms GPU per drawn frame, settlement idle
  36.5 → 29.3 ms; the water was shaded 9–11 times a second. With water motion Off: world idle 8.8 ms, settlement idle 25.9 ms, with no
  shades while the camera stands still.
- All three caches, run 7 (2026-12-13, same machine, Edge, 10 s windows, the drag 5 s; top cache on while clips play), all on vs all off
  vs only the top cache off:

  | Scene | All on: drawn/s, GPU median/p95 ms, GPU ms/s | All off | Top cache off | Shades/s ground / top / water (all on) |
  |---|---|---|---|---|
  | settlement idle, animations On | 11.8, 32.6/56.5, 399 | 11.8, 34.3/57.8, 411 | 11.8, 30.9/41.4, 356 | 0 / 5.8 / 11.8 |
  | settlement idle, animations Off | 9.9, 37.7/47.0, 354 | 9.8, 43.4/53.4, 378 | 9.8, 31.6/52.2, 315 | 0 / 0 / 9.9 |
  | drag pan | 40.9, 9.9/41.5, 737 | 25.5, 29.7/46.1, 790 | 35.8, 18.6/36.0, 768 | 3.7 / 10.4 / 15.4 |
  | wheel zoom | 41.6, 10.7/38.8, 724 | 34.3, 20.8/35.9, 747 | 34.9, 21.4/41.9, 741 | 4.3 / 10.3 / 17.2 |
  | world map idle | 13.0, 28.8/61.0, 388 | 12.3, 28.6/46.6, 352 | 13.1, 27.8/57.3, 367 | 0 / 0 / 9.8 |

  A moving camera is where the caches pay: a drag draws 41 instead of 25 frames a second at a third of the GPU time per frame, a zoom
  42 instead of 34 at half; the top cache carries most of it. Idle, the water is shaded on every drawn frame and the top cache 6 times
  a second with the clips playing, and the three variants lie within the run's noise (one repeated base window in the same run moved
  from 22.5 to 15.8 ms); "top off" came out lowest in all three idle rows, which is not explained yet. The world map has no ground or
  top cache.
- Visual parity (software renderer, flags on vs off, fog off, water clock frozen): mean difference below 0.3 of 255 per channel, from 8-bit
  rounding of the extra render pass; stroke edges (realm border, river banks) differ by up to 40 on a few hundred pixels (multisample
  resolve pattern), nothing else above 10.

## Hidden tabs and covered maps

The Pixi ticker stops when the tab is hidden (`document.hidden`) and starts
again when it is visible, so a background tab doesn't render, advance clips
or rebuild. A tab that is visible but not focused (another window in front,
a second monitor) keeps rendering and animating: that is a player watching
the map.

The ticker also stops while a phone-size route modal (profile, reports,
leaderboards, ...) covers the whole screen with an opaque panel, and starts
again when it closes (`useMapCover` -> `HexMapRenderer.setCovered`). A desktop
modal leaves the map visible behind its backdrop and keeps it running.

The fps governor ignores frames while hidden and restarts its current
window when the tab comes back, so neither the throttled frames a browser
gives background tabs nor the long first frame after returning count
against the device.

## Compression on the wire

The WebP pages are already compressed; gzip does nothing for them. The JSON
manifests are highly compressible (`buildings-anim-0.json`: 137 KB → 8 KB
gzipped), and the API serves the built frontend through `MapStaticAssets`,
which precompresses static assets with gzip and brotli at publish time
(`deploy/Dockerfile` copies `dist/` into `wwwroot` before `dotnet publish`
for exactly this reason).

## World generation

In a live world the client computes only the per-hex terrain itself (`terrainAt`/`generateTile`: sea, sand, grass,
forest, mountain, plus each hex's look) from the world seed and its generation constants. Everything built per island
(rivers, bogs, giants, camps, endgame sites) is generated once by the server when the world is created, stored, and
sent with the world's island endpoints (see "Island data on the wire" below). The cost of those passes lands on world creation, not on the player's device.
Per-hex terrain costs about 1 µs per hex on a desktop CPU (spine chains and groves, measured 2026-11-01; 0.6 µs before).

Demo mode is a dev tool, not a target for performance work. It has no server, so it runs the per-island passes on the
client when you land; a large island can take seconds there, and that is accepted.

### Island data on the wire

A large world (radius 4000, about 1,300 islands) has about 550,000 bog tiles, 230,000 river tiles and 300,000 start
positions: 77 MB of JSON if one response carries them all, which is what `GET /worlds/{id}/islands` used to do on every
call (reading every island's bog, river and start columns from the database, materializing about a million objects and
serializing them again). Under many simultaneous landing-page loads that saturated the database, the connection pool and
the garbage collector, and even a login took seconds.

These parts only change when a world is reseeded, so they are served from memory instead:

- `/islands` keeps only labels, giants, camps, walls and towers (about 0.3 MB at that size) and does not read the big
  columns.
- `/terrain-chunks` (river and bog tiles) is cut into 64-island chunks, each serialized and gzipped once per world and
  sent as the stored bytes with an `ETag` (a chunk request still reads the world row by primary key, nothing from the islands); the client reads the manifest and then all chunks in parallel. The 77 MB of
  tiles and plots shrink to about 4.6 MB on the wire (3.6 MB of terrain, 1 MB of start positions), and a revisit costs
  `304`s.
- `/start-positions` is the same for the founding plots. The player client does not need them (it founds on the plots the
  plot suggestion offers), so it never fetches them.
- The river index that army orders, field battles and bridge placement ask for is cached per world too, instead of reading
  all river tiles for every order. The cache also keeps which river hexes lie on wasted islands, so a bridge placement
  does not read any island row either.

### World generation benchmark (measured 2026-12-15)

Two tools time the generator per seed, generation version and radius and print Markdown:

- server: `dotnet run -c Release --project tools/Bjarnoy.WorldGenBench -- --seeds 1 --versions 1,2 --radii 1000,2000,4000`
  (from `src/backend`). `WorldGenerator` fills a `WorldGenerationProfile` when it is given one: wall time per stage, CPU time
  per phase summed over the generation threads, and each island's build time (`--slowest N` lists the slowest). Without a
  profile it measures nothing.
- client: `npx tsx ../../scripts/worldgen-preview/bench.ts --seeds 1 --versions 1,2 --radii 1000,2000,4000` (from
  `src/frontend`). Single thread: island shapes, all peak plans, the landmass scan and terrain per hex over every land hex, and
  the per-island passes (rivers and bogs, giants, camps and whale roads) on `--sample N` islands, given per 1,000 hexes.

Both use the default generation constants, which are what the deployed worlds use; the deployed worlds are seed 114469760
(Milfgard, version 1) and seed 676522584 (NewPeaks, version 2), both radius 4000. The server tool reproduces their island
counts (1,261 + 83 and 1,119 + 106, as the API lists). Machine: a 4-vCPU cloud sandbox, no GPU, .NET 10, Node 22; the server
generates on 3 threads. A desktop is faster; compare rows with each other, not with a player's device.

Server, `WorldGenerator.Generate` (s; "cpu" columns summed over threads):

| world | v | radius | islands | land hexes | total | landmass scan | island passes | peak plans cpu | rivers+bogs cpu | camps cpu | start positions cpu | allocated |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| seed 1 | 1 | 1000 | 53+6 | 0.18 M | 3.5 | 1.0 | 2.2 | - | 4.5 | 0.5 | 0.8 | 1.0 GB |
| seed 1 | 1 | 2000 | 263+38 | 1.04 M | 12.4 | 6.6 | 5.1 | - | 9.3 | 1.9 | 2.2 | 5.8 GB |
| seed 1 | 1 | 4000 | 1,315+103 | 5.06 M | 51.8 | 27.9 | 22.2 | - | 40.6 | 10.7 | 8.6 | 27.4 GB |
| Milfgard | 1 | 4000 | 1,261+83 | 5.26 M | 56.6 | 29.1 | 25.6 | - | 46.6 | 11.9 | 9.9 | 28.8 GB |
| seed 1 | 2 | 1000 | 53+6 | 0.18 M | 3.1 | 2.0 | 0.8 | 3.3 | 1.6 | 0.4 | 0.2 | 1.5 GB |
| seed 1 | 2 | 2000 | 263+38 | 1.04 M | 14.2 | 9.3 | 4.1 | 14.7 | 8.2 | 1.8 | 1.5 | 9.4 GB |
| seed 1 | 2 | 4000 | 1,315+103 | 5.06 M | 79.7 | 41.8 | 36.2 | 68.6 | 88.5 | 8.9 | 7.0 | 57.1 GB |
| NewPeaks | 2 | 4000 | 1,119+106 | 5.19 M | 99.3 | 41.4 | 56.2 | 67.5 | 134.7 | 9.1 | 7.7 | 69.3 GB |

"Landmass scan" is green plus wasted (`FindLandmasses`); on version 2 it includes building the peak plans (one per island
shape: 546 on NewPeaks, against 1,119 green landmasses, because one shape's land can break into several landmasses, which share its plan).
"Island passes" is green plus wasted `BuildIslands`. Giants, whale roads, endgame sites and naming are under 6 s CPU each.

Client, single thread (ms unless noted; per-island passes on 20 islands):

| world | v | radius | island shapes | peak plans (count, all, slowest) | landmass scan | terrain µs/hex | rivers+bogs ms/1k hex | giants ms/1k hex | camps ms/1k hex |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| seed 1 | 1 | 1000 | 5 | - | 651 | 1.80 | 53.5 | 12.0 | 5.3 |
| seed 1 | 1 | 4000 | 26 | - | 26,287 | 2.09 | 88.7 | 20.3 | 7.1 |
| Milfgard | 1 | 4000 | 47 | - | 26,791 | 1.87 | 80.9 | 16.6 | 6.9 |
| seed 1 | 2 | 1000 | 1 | 22, 1,281, 147 | 609 | 1.54 | 46.1 | 1.5 | 5.4 |
| seed 1 | 2 | 4000 | 18 | 516, 36,011, 308 | 26,110 | 1.50 | 57.5 | 5.5 | 6.4 |
| NewPeaks | 2 | 4000 | 30 | 546, 32,895, 295 | 23,644 | 1.44 | 60.8 | 0.7 | 6.5 |

Reading:

- **Server, where the time goes.** About half is the landmass scan (terrain of every land hex, 5 M at radius 4000, plus the
  flood fill), the rest the island passes, of which rivers and bogs are most. Time grows with the land, not the radius squared
  (radius 2000 to 4000: 5× the land, 4–6× the time).
- **Version 2 tail.** A version-2 world's island passes are set by a few small islands, not by the big ones: on NewPeaks island
  904 (3,258 hexes) takes 46 s, 539 (1,270 hexes) 21 s and 1081 (1,147 hexes) 13 s, while no version-1 island takes over
  1.4 s. All of it is the bog guarantee's spawn search (`BogGenerator.GuaranteeSpawn` → `TrySpawnSite`): when no site fits
  (`guaranteeMissed`), it tries up to 80 anchors × spring candidates × lake mouths × 4 exits, and every traced river
  recomputes the island's whole drainage (`Drainage`). The islands run in parallel, so island 904 alone holds the green
  island stage at 56 s. Profiled on the client port (same algorithm), 99.7 % of island 904's 28 s is in `trySpawnSite`.
- **Allocation.** 29 GB per version-1 and 57–69 GB per version-2 world at radius 4000: the GC runs throughout.
- **Client, live world.** What the client generates itself is island shapes (tens of ms), peak plans and terrain. A peak plan
  costs about 60 ms (up to 300 ms) here, all 546 of NewPeaks 33 s; terrain about 1.5–2 µs per hex. So the client must build
  peak plans and terrain per island and only when an island is needed, never for the whole world.
- **Client, demo mode.** The per-island passes cost about 50–90 ms per 1,000 hexes for rivers and bogs; version-1 giant
  placement is 12–20 ms per 1,000 hexes (version 2 under 6).
- Not measured: world creation beyond `Generate` (storing islands, cutting and gzipping the terrain chunks).

## API under load (measured 2026-12-13)

Measured with the load benchmark (`scripts/load-bench`, branch `perf/load-benchmark`, `--no-browser`): 20 simulated players
polling the live read set every 4 s, then one burst of 60 `POST /settlements/{id}/builds` per settlement within 3 s. Release
API and a fresh `postgres:18-alpine` per run, in a 4-core Linux cloud sandbox. Absolute numbers are not comparable with the
desktop runs; compare the rows with each other. The idle phase after a fresh start varies a lot between runs (cold per-world
caches), so a single run's `players` row is a rough figure.

| Build | `players` p50 / p95 | `players` 5xx | API CPU (`players`) | Burst: accepted / 409 / 5xx / timed out | Burst done in |
| --- | ---: | ---: | ---: | ---: | ---: |
| `main` (`5f9c770`) | 536 ms / 15.4 s | 7 | 76 % | 0 / 0 / 245 / 955 of 1,200 | 32 s (client timeout) |
| + fog encode, camp, giant and endgame-site fixes (#1018) | 106 ms / 1.3 s | 0 | 73 % | 10 / 1 / 597 / 592 of 1,200 | 32 s (client timeout) |
| + terrain sampler cache and per-settlement write gate (#1019) | 37 ms / 127 ms | 0 | 19 % | 345 / 912 / 3 / 0 of 1,260 | 12.7 s |

The 409s in the last row are the game's own answers (876 `AlreadyQueuedOnHex`: the bench fires all 60 builds at the same
few hexes; 30 `TerrainNotAllowed`; 6 `NotEnoughResources`), not lost write races.

### What was hot, and why

CPU-profiled with `dotnet-trace` (sampled, 60 s across the `players` phase and the burst) plus `pg_stat_statements` and the
Npgsql/ASP.NET counters (`dotnet-counters`):

- **Terrain sampler per request** (37 % of API CPU on `main`, 57 % once the fog encode was gone): every settlement load built a
  fresh `TerrainSampler`, so every island's mountain peak plan was computed again on every request
  (`SettlementEntity.ToDomain` → `TerrainSampler.MountainAt` → `PeakRule`). Fixed in #1019: the samplers are kept per world
  next to the bog overlay (`WorldTerrain`), cleared on reseed.
- **Fog PNG encode** (about 19 %): `SKBitmap.SetPixel` creates and disposes an `SKCanvas` per pixel, and each canvas takes
  SkiaSharp's process-wide handle-dictionary write lock, so concurrent fog-overview and fog-chunk encodes queued on that lock.
  `FogMaskPngEncoder` now fills one byte buffer and encodes it once: same PNG bytes, a 1024 × 1024 encode 1.5 s → 0.5 s
  alone and 9.4 s → 0.6 s wall with four in parallel.
- **Whole-world reads on every build**: a build order read and parsed every island's river tiles (#1019 uses the cached river
  index), every island's camp list, every camp state and the whole world's realm (all settlements with their buildings) to
  check one hex for a guarded camp, every island's giants and every wasted island's Utgard walls and Jötun towers. The last
  two were the two most expensive statements during a burst. The camp layout (`WorldCamps`), giants (`WorldGiants`) and
  endgame sites (`WorldEndgameSites`) are now cached per world like the rivers, and the camp state and realm are only read
  when a camp stands on the build hex.
- **Connection pool under a burst**: with 1,200 build requests in flight every one of them waits for the 100-connection
  Npgsql pool once per query, so all of them reach the 15 s pool timeout or the client's 30 s timeout instead of most
  finishing. That stays the case as long as each build holds a connection for long reads; with the reads above gone and
  #1019's per-settlement write gate, the burst finishes in 12.7 s with 3 errors. On `main` the pool (100) plus the push
  listener and sender also exceed Postgres's default `max_connections` (100), which shows as `53300: sorry, too many clients`.

## Rendering baseline (measured 2026-11-26)

One machine, four framings, one set of numbers to compare later changes
against. These are not a benchmark of a player's device: they are the first
reading on a known setup, so a later reading can say "this got worse" rather
than "this feels slow". Everything below was measured, not estimated; where
the measurement could not separate an effect from the frame clock's own
wobble, it says so.

### Setup

| | |
| --- | --- |
| Machine | Windows 11, 4 logical cores |
| Browser | Chromium 152 (desktop app's in-app browser), WebGL 2 via ANGLE on Intel UHD Graphics (D3D11) |
| Viewport | 1296 × 841 CSS px, device pixel ratio 1 |
| Build | Vite dev server from `src/frontend` (`npx vite --port 5183 --strictPort`), demo mode, `?debug=1` |
| Settings | Defaults: building animations on Auto (not enabled), no motion overrides set |
| Framings | Default settlement (z=0.34), settlement zoomed out (z=0.09), world default (z=0.22), world at the zoom-out clamp (z=0.05); atlas and water mask loaded, camera held still |

The path to the settlement scene was the same one
`scripts/screenshot-helpers/flow.mjs` walks: open `/?debug=1`, press "Go to the
map", click the biased plot on the canvas, then the Settlement tab. The debug
hooks installed for demo mode
(`main.ts`) expose the same counters the perf panels read:
`window.__fogPerf` (`fogPerfStats`), `window.__waterPerf` (`waterPerfStats`),
`window.__fogDebug`, `window.__waterDebug` and `window.__settlementRenderer`.

What those counters cover: Pixi's `Application` is created in
`src/frontend/src/lib/map/HexMapRenderer.ts:2828-2839` and its ticker at `:2981`;
the per-frame pass is at `:3031-3106`, with water/river/bog updates at
`:3085-3087` and fog at `:3094-3104`. The shaders are GLSL strings in TS, not
files: `water/waterShader.ts`, `water/riverShader.ts`,
`water/bogLakeShader.ts` and `fog/fogShader.ts` (one field pass into a render
texture, then two composite quads), sharing `shaderNoise.ts`. Draw order comes
from `worldLayerOrder` (`:1940`); in settlement mode water sits between the
terrain and the borders. A camera move calls `rebuildAll()` (`:4398-4482`),
which writes `fogPerfStats`; `maybeBakeWaterMask()` (`:4499`) writes
`waterPerfStats`. The toggles used in the A/B rows live in
`water/waterDebug.ts:18-131` and `HexMapRenderer.ts:302-354`.

Frame intervals came from `sampleFrames` in
`src/frontend/src/lib/map/water/perfSweep.ts` — the same sampler behind
WaterPerfPanel's **Measure breakdown** button: median plus median absolute
deviation (MAD), discarding the first two frames after a state change. The A/B
rows came from that module's `runPerfSweep`, with WaterPerfPanel's own subject
list; the alternating on/off blocks below repeat the same A/B to check for
machine drift. Rebuild numbers are `rebuildAll()` called repeatedly (ten times
for the default framing, eight for the others) and `__fogPerf` read afterwards;
this is the work a camera pan triggers, measured without waiting on a drag. A browser performance trace and a JS CPU profile
cover ~10 s each, and 60 frames had their WebGL calls counted by wrapping the
context's draw/program/buffer methods from the console.

The heavy framings need one more distinction. `framePacing.ts` deliberately
caps the ticker once a smoothed frame exceeds 50 ms, so what a player sees at
settlement z=0.09 or world z=0.05 is roughly one second between frames even
though the render itself costs 53 ms or 118 ms. To measure the render cost I
called the detach handle returned by `attachFramePacing` from the console, set
`ticker.maxFPS = 0` and `ticker.minFPS = 10`, and reattached the pacer
afterwards. Those unpaced numbers are the ones in the framing table; the paced
interval is listed beside them.

### Steady frame

| Measurement | Value |
| --- | ---: |
| Median frame interval | 43.3–44.7 ms (22–23 fps) across several 6–10 s windows |
| MAD of those intervals | 6.5–7.3 ms |
| `drawElements` per frame | 43 |
| `useProgram` per frame | 32 |
| `bufferSubData` per frame | 4.3 |
| Shader compiles during the window | 0 (7 Pixi `GlProgram`s cached) |
| JS heap in use | ~91 MB (Chrome `performance.memory`; atlas textures live on the GPU, outside this number) |

The frame is not display-paced at this size: 43 ms is well past the 16.7 ms
vsync floor, so an effect switched off has room to show up in the interval. The
CPU profile of the same window is mostly idle (~6.9 s of 8.6 s sampled), with
Pixi's render pipeline taking most of the rest (`addRenderable` ~246 ms,
`packQuadAttributes` ~119 ms, `collectRenderablesSimple` ~114 ms sampled self
time); the renderer's own tick is single-digit milliseconds in total. This is
a GPU/fill-rate-bound frame, not a JavaScript-bound one. Those three functions
are Pixi's ordinary sprite batching, not the fog filter: in the dev server
they sit in Vite's pre-bundled chunk `Filter-<hash>.js`, which holds Pixi's
whole render pipeline, hence the misleading file name in the profile. See
"Fog dark tier filter" below for the on/off measurement.

### Rebuild (camera move)

Ten consecutive `rebuildAll()` calls took 35.9 ms the first time and 12.2–19.6
ms after that (mean ~15 ms). The last `__fogPerf` reading for this scene:

| Phase | ms |
| --- | ---: |
| Terrain (1,048 hexes drawn of 1,087 walked) | 7.9–11.5 |
| Borders (19 bordered hexes) | 1.4–2.2 |
| Bog edges | 0.5–1.0 |
| Markers | 0.1–0.7 |
| **Total** | **10.6–14.3** |

The viewport covers 2,332 hexes; 1,087 of them are walked after the scan clip.
The fog mask fetch took 67.4 ms once (demo mode's in-memory mask; live mode
uses the cached `/fog-mask` response). The water mask was 260 × 198 texels
(51,480), baked on the worker in 135.8 ms; the first bake during load took
435.8 ms. Three bakes happened in the session, all during load/navigation —
the counter stayed put while the camera was still, as it should.

### Layer A/B

The built-in sweep's baseline was 45.9 ms with 0.55 ms drift between its first
and last baseline. Every sample's MAD was about 10 ms, so only a row clearing
that noise is resolved:

| Subject switched off | Frame with it off | Delta | Verdict |
| --- | ---: | ---: | --- |
| Water layer, all of it | 32.5 ms | −13.4 ms | resolved (noise ±10.0) |
| Fog, both tiers | 38.7 ms | −7.2 ms | < noise (±10.0) |
| Surface pattern (nested) | 42.9 ms | −3.0 ms | < noise (±10.0) |
| Coarse net (nested) | 41.5 ms | −4.4 ms | < noise (±10.3) |
| Fine net (nested) | 42.6 ms | −3.3 ms | < noise (±10.0) |
| Shadow pools (nested) | 47.5 ms | not resolved | negative delta |
| Shoreline foam (nested) | 45.4 ms | −0.5 ms | < noise (±10.6) |
| Wave squiggles (world map) | 42.7 ms | −3.2 ms | < noise (±10.0) |

As in the panel, the rows are separate A/Bs against the same baseline: they do
not add up, and the nested rows are already inside the whole-water row.

Running water and fog as alternating on/off blocks (2.5 s per block, twice
each) gave a more consistent answer: water 47.2 ms on → 40.3 ms off, a **6.9 ms**
cost (the two pairs gave 6.5 and 7.4); fog 44.7 → 39.4, **5.3 ms** (pairs 6.1
and 4.4). The machine got faster over the run in both cases, which is why the
pairwise deltas matter more than the raw on/off medians. The individual shader
effects stay inside the noise: water is one fragment shader with each effect
behind a uniform, fog is a field pass into a render texture plus two cheap
composite quads, and river flow has its own mesh. Which effect dominates is
not knowable from the frame clock on this machine; a timer query would be
needed, and this codebase does not have one (hence the missing GPU-time rows
in the perf panels).

### Other framings

The same A/B was repeated at the other framings. `zoomBy` clamps to 0.05–4
(`HexMapRenderer.ts:3880`, `:2717`); 0.09 is still settlement because the
default 0.34 already sits below the 0.4 world-exit threshold
(`zoomTransition.ts:54`), so a single zoom-out step never crosses it.

| Framing | Unpaced frame, median / MAD | Paced interval | Draws / programs per render | Rebuild |
| --- | ---: | ---: | ---: | ---: |
| Settlement, default z=0.34 | 43–45 ms / 6.5–7.3 ms | same (pacer off) | 43 / 32 | 12–20 ms (first 35.9) |
| Settlement, z=0.09 | 52.8 / 10.5 ms | 1,037 ms (MAD 16.4) | ~43 / ~32 | 7.6–31.4 ms |
| World, default z=0.22 | 34.3 / 1.9 ms | same (pacer off) | 9.3 / 7.3 | 4.5–14.3 ms |
| World, z=0.05 | 118.2 / 15.4 ms | 1,038 ms (MAD 10.5) | 8.7 / 6.7 | 4.2–22.4 ms |

Rebuild ranges are eight `rebuildAll()` calls per extra framing; the default
settlement row is the ten-call series above.

Layer costs at the three extra framings, from 6 s on/off blocks with the pacer
detached:

| Framing | All on | Water off | Fog off | Both off | Reading |
| --- | ---: | ---: | ---: | ---: | --- |
| Settlement, z=0.09 | 52.8 | 34.2 | 50.5 | 33.7 | water −18.6 (resolved), fog −2.3 (< MAD) |
| World, default z=0.22 | 34.3 | 33.9 | 34.1 | 34.0 | all inside MAD 1.2–1.9 |
| World, z=0.05 | 118.2 | 34.0 | 117.8 | 34.0 | water −84.2 (resolved), fog −0.4 |

The scene counters show why. At settlement z=0.09 the viewport covers 19,980
hexes; the fog rebuild still walks 1,087 (1,048 drawn) in 18.2 ms, and the water
mask is 804 × 548 texels, baked on the worker in 186.6 ms when the zoom changed.
At world default only 711 terrain hexes are drawn out of the same 1,087 walked,
with 96 waves drawn and 476 culled; fog rebuild is 4.8 ms and the 364 × 263
mask baked in 72.6 ms. At world z=0.05 the viewport covers 52,819 hexes but fog
still draws 711 terrain hexes and no waves, rebuild is 11.7 ms, and the mask
grows to 1,028 × 688 at 359.7 ms to bake. The walked count is set by the scan
clip, not the viewport; zooming out grows the viewport count and the water mask.

### Component profiling

To go below the whole-layer rows I toggled one layer or one debug flag at a
time (`layersByName()`, `waterDebugFlags`, `fogDebugFlags`), twice per subject
(on → off → on → off, 2.5 s per block), with the pacer detached as above. Each
entry is the mean of the two on-minus-off median differences; the pair values
show whether the two runs agreed. Block MADs were 1.9–19.0 ms, so these are
screening measurements, not GPU timings: a negative or sub-MAD delta is
unresolved, not a saving.

At the default settlement framing, after a fresh 260 × 198 mask bake (73.2 ms
on the worker), nothing individual cleared the noise:

| Subject off | Mean Δ (ms) |
| --- | ---: |
| Water layer | +1.1 |
| River flow | +0.7 |
| Bog lakes | −0.4 |
| Terrain base | +1.4 |
| Terrain flat | −0.4 |
| Terrain top | +0.5 |
| Bog edges | −0.4 |
| Rivers | 0.0 |
| Borders | +0.6 |
| Waves | +0.3 |
| Fog, both tiers | +0.8 |

This run's steady frame was ~35 ms, notably faster than the 43–45 ms of the
first baseline session, and the fresh mask baked in 73.2 ms rather than 135.8
ms. The two sessions are both recorded; deltas under the noise are not averaged
across them.

At settlement z=0.09 the whole water layer was +19.4 ms (54.0 → 34.6 ms) after
a fresh 800 × 548 bake (241.8 ms). Its sub-effects were:

| Subject off | Mean Δ | Pair deltas |
| --- | ---: | --- |
| Surface pattern (`midWaterWaves`) | +3.1 | 4.5, 1.7 |
| Coarse caustics | +7.8 | 11.6, 3.9 |
| Fine caustics | +1.7 | 1.2, 2.2 |
| Shadow pools | +3.0 | 1.3, 4.7 |
| Shoreline foam | −0.8 | −1.6, 0.0 |
| River flow | +0.9 | 0.2, 1.7 |

The fog parts at the same framing, with both tiers' whole-layer delta still
under the noise, were: `maskUnknown` 0.0 (0.8, −0.7), `maskOutOfSight` +1.1
(0.0, 2.1), `warp` +3.1 (1.1, 5.1), `drift` +3.2 (4.6, 1.8), `realmBorders`
+3.7 (3.0, 4.3) and `terrainCull` −0.7 (−1.7, 0.4). Coarse caustics is the
largest water row and realm borders the largest fog row, but their own pairs
disagree by 7.7 ms and 1.3 ms respectively, so neither is resolved.

At world z=0.05 the whole water layer was +80.7 ms (114.6 → 33.9 ms) after a
fresh 1,028 × 688 bake (303.3 ms). Switching its visible effects off hardly
moved the frame: `seaBody` +3.5 (−0.1, 7.0), `shorelineFoam` +2.1 (5.0, −0.8),
`legacyWaveSquiggles` −4.9 (−4.0, −5.9). That is the shape
`docs/design/water-shader.md` predicts: the cost is drawing and blending one
full-viewport water mesh, not the fragment maths inside it. The bake cost is a
worker-side camera-move cost (73.2 / 241.8 / 303.3 ms for the three mask sizes
above), not a per-frame cost.

### Trace and caveats

The 10 s trace recorded 15,494 events: 5,848 `RunTask` (2,651 ms total, max
171.9 ms), 862 `FireAnimationFrame` (1,959 ms total), one long task of 121.9 ms
from the forced rebuilds inside the window, 217 `Commit`, 6 `Paint` (1.3 ms)
and 3 `RasterTask` (1.7 ms). The renderer-process trace does not include the
GPU's shader time; event durations overlap and must not be summed.

Caveats that would change how these numbers are read:

- Dev build, not a production bundle; demo mode's fog mask is generated in
  memory rather than fetched from the API.
- One desktop, one window size, one day's machine load. Compare like with like
  (same viewport, same framing, same settings) before calling a number a
  regression.
- The extra framings' off blocks were single 6 s windows, not repeated
  alternating pairs; treat sub-5 ms deltas there as unresolved.
- No per-effect GPU timing exists, and a full heap snapshot could not be
  exported (over the 5 MiB capture limit), so neither is part of this baseline.
- The older figures in `docs/design/water-shader.md` come from a software
  rasteriser at 1440×900 (~550 ms/frame). They explain why the mesh and the
  river split exist, but are not comparable with the GPU numbers here.

To repeat: start the Vite server, open `/?debug=1`, reach the default
settlement view as above, wait for the bakes to settle, then read
`__fogPerf`/`__waterPerf` and click **Measure breakdown** in the water perf
panel (or call `sampleFrames`/`runPerfSweep` from the console). For the other
framings, zoom with `zoomBy` (or load a camera hash such as
`#world&q=61&r=-2&z=0.22`) and wait for the new water bake before sampling.
Keep the camera still during a sweep, report the MAD and baseline drift with
every result, and say whether the pacer was attached.

### Fog dark tier filter (measured 2026-11-27)

The dark tier (`fog/FogDesaturateFilter.ts`) is a Pixi filter on
`underFogLayer`: the world is drawn into one canvas-sized render target and
drawn back through `FOG_DESATURATE_FRAGMENT`. Moving that maths into a
composite quad over what is already drawn, without the render target, was
checked and rejected:

- It cannot be exact. A blend computes `dst · factor + src` per channel,
  with factors that cannot depend on the drawn colour. The shader's
  desaturation mixes each pixel toward its own luminance, which combines
  all three channels, and the bright-tone pull (knee at 0.45) is
  non-linear. The closest a blend can get is a per-channel affine
  `dst · M + A` (a multiply pass and an add pass). Least-squares fitted to
  the default settlement's pixels, it differs from the filter by ~6/255 on
  average where the dark tier is set (95th percentile 12–13, desktop and
  phone, settlement and world). Snow turns lilac, and the tier gets lighter
  and flatter, most of all on the world map.
- An exact version without Pixi's filter would copy the canvas into a
  texture and draw a full-screen quad from it. That is the same GPU work as
  the render target, so it is not worth it.
- The filter costs no measurable CPU. Default settlement framing,
  1296 × 841, headless Chromium, dark tier (`maskOutOfSight`) on vs off in
  6 s blocks, two rounds, from the JS sampling profiler: 0.35 / 0.41 ms of
  JS per frame on, 0.33 / 0.40 ms off. Its cost is GPU fill (one extra
  canvas-sized target and one draw back), which the component A/B above
  already puts under the noise (`maskOutOfSight` +1.1 ms).

So the filter stays. Its look was tuned in the same change instead (greying ramp 1.5, darken 0.50; `map-fog-v2.md`), which
adds one `pow` per pixel and no pass. The fog's 5–7 ms in the layer A/B is both tiers plus
the field pass, not this filter alone.

## Load baseline: backend, database and frames under many players (measured 2026-12-13)

`scripts/load-bench` (see its README) runs the Release API against a fresh Postgres 18 with the built frontend in `wwwroot`,
like `deploy/Dockerfile`. It sets up N simulated players (premium, +20 queue slots, founded, 1e6 of each resource) and runs
these phases: polling only, then two **build bursts** (every settlement fires 60 `POST /settlements/{id}/builds` within 3 s),
then recovery. One real browser (Edge, headed, real GPU) sits on a settlement and records frame times. Simulated players act
like today's client:

- They hold the push stream (`GET /worlds/{id}/events`) and refetch what `startEventStream()` refetches per event.
- They poll what the browser still polls.
- Each player has 6 sockets (a browser's per-host limit) and its own client address.

### Setup

- **Machine:** the same desktop as the rendering baseline above: Windows 11, Intel N100 (4 logical cores), 16 GB, UHD
  Graphics (ANGLE D3D11), Node 22.
- **Database:** Postgres 18.3 from the EnterpriseDB Windows binaries on the same machine (`stack.ps1 -PgBin`; Docker
  Desktop had no WSL). `max_connections` 100, `pg_stat_statements` preloaded.
- **Host is not idle.** The desktop sits at **63–68 % CPU before the benchmark starts** (Reolink, Steam, Firefox). Bursts
  take it to 92–100 %. So every number here is relative: past 10 players the host, not the API or Postgres, is the limit.
  The report's "Machine CPU" column is there to show this.
- **World:** the default world (Kettil Sea, 1,317 islands), fresh for each sweep. The 10/50/100 player runs follow one
  another on the same database.
- **Art:** vendored at its pin `3176303`.

### Before and after

"main" is `5f9c770e`, which already has the push channel (#972, #973). "Fixed" is main plus PR 1018 (fog PNG encode, camp
check on the build hex, giants and endgame sites cached) plus PR 1019 (terrain samplers and river index cached, one order
at a time per settlement). "Answered" means the generator got a response within its 30 s timeout. A 409 such as
`AlreadyQueuedOnHex` counts as an answer: the generator's targets overlap on purpose.

| Players | | Builds answered | Builds accepted (202) | Burst first→last response | API CPU in bursts (cores, mean / max) | Machine CPU in bursts |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 10 | main | 33 / 1,320 (2.5 %) | 33 | 16–30 s | 1.8 / 2.6 | 97–99 % |
| 10 | fixed | **1,080 / 1,080 (100 %)** | 296 | 9–11 s | 0.4 / 1.1 | 82–85 % |
| 50 | main | 0 / 6,000 | 0 | all time out | 1.4 / 2.7 | 92–93 % |
| 50 | fixed | 2,811 / 5,880 (48 %) | 1,607 | 30–34 s | 0.5 / 1.2 | 91–97 % |
| 100 | main | 2 / 11,400 | 0 | all time out | 1.6 / 2.6 | 91–99 % |
| 100 | fixed | 4,360 / 11,760 (37 %) | 3,210 | 33–34 s | 0.6 / 1.2 | 90–93 % |

The API uses a quarter to a third of the CPU it used before. With main, 10 players' bursts already saturated it,
and its requests ran out the clock before any of them answered.

Reads while players only poll and listen (`GET /settlements/{id}` p50 / p95, ms):

| Players | main | fixed |
| ---: | ---: | ---: |
| 10 | 140 / 167 | 122 / 148 |
| 50 | 603 / 716 | 717 / 829 |
| 100 | 1,366 / 2,151 | 1,161 / 1,299 |

Without bursts the load is light (push instead of polling), so these reads are mostly the busy host's scheduling. On an
idle host one read is 18 ms after the fixes, down from 200–640 ms (below).

**Frames.** The browser player held 60 fps in every phase of every run (median 17.0 ms, p95 ≤ 17.8 ms). During bursts the
p99 rose to at most 34 ms with a few long tasks, and recovery was back at p99 17.6 ms. The load is a backend matter; the map
itself keeps up.

**Before the push channel.** The same scenario on the polling client (`afaad917`, every player polling 18 URLs every 4 s) gave
these settlement read p50s: 0.6 s at 10 players, 12 s at 50, 25 s at 100. Its bursts were 0–5 % answered. The terrain
sampler fix alone took the 50 player read to 2 s.

### What the profile showed, and what was fixed

The data came from `dotnet-trace` (`dotnet-sampled-thread-time`) of the API under load, `pg_stat_statements` over a whole
sweep, and `dotnet-counters`.

- **Peak plans rebuilt per request (PR 1019).** Every request built a new `TerrainSampler`, so each settlement read and
  build order re-ran the mountain peak plan of the islands it touched. That was 64 % of API CPU. Samplers are now kept per
  world, which took one build from 770 ms to 65 ms and one settlement read from 200–640 ms to 18 ms (idle host).
- **Every island's rivers per build order.** Before PR 1019, each build order read every island's `RiverTiles`: 56.8 % of
  all Postgres time on main, 1.4 s mean, up to 6 s. The fix reads the cached river index instead. The camp check had the
  same shape (10.3 %, 0.3 s mean) and is fixed by PR 1018.
- **Plot suggestion read every island (fix on `claude/project-thread-0kw8zh`).** `GET /worlds/{id}/plot-suggestion` loaded
  and tracked every green island with every column. With the two above gone, it was **94.8 % of all Postgres time**: 2.2 s
  mean, 4.7 s max. Every visitor on the landing page and every founding pays this. It now reads id, centre and foundable
  start positions once per world.
- **Fog overview PNG (PR 1018).** `SKBitmap.SetPixel` per texel took 1.25 s for a player's 502 × 1002 overview. Writing the
  pixel buffer directly takes 26 ms and gives byte-identical output.
- **Write races in bursts (PR 1019).** 60 orders on one settlement within 3 s raced on its version. 44 of 60 lost three times
  and got 409 "modified concurrently" after triple the work. `SettlementWriteGate` now queues orders (not reads) per
  settlement in each instance. The version check still covers other instances.

### Still open

- **Connection pool against `max_connections`.** Npgsql's default pool is 100, the same as Postgres's
  `max_connections`. Under the bursts the pool filled every slot, and the extra connections (push listener, `psql`) were
  refused with `53300 too many clients`. Those refusals were the only 5xx in the runs. The deployed connection string
  (`deploy/docker-compose.yaml`) sets no `Maximum Pool Size`. A smaller pool was also a little faster here, with no 5xx:
  50 players, the fixes, build latency p50 in the first burst:

  | Maximum Pool Size | Build p50 | Postgres connections (max) |
  | ---: | ---: | ---: |
  | 100 (default) | 12.6 s | 95 |
  | 30 | 9.6 s | 33 |
  | 12 | 8.8 s | 15 |

  Too small fails the other way: with 12 and the old polling client, requests waited out the pool's 15 s timeout. Something
  like 30–40 per app instance, kept well under `max_connections` across all instances, is the likely fit.
- **Trade broadcast fan-out.** A longhouse that appears or changes level broadcasts `trade` to the whole world, unthrottled
  (unlike `worldSettlements`, 5 s, and `camps`, 30 s). Each player then refetches three trade reads. With 100 players,
  admin queue completions produced 19,012 `trade` events, about 190 per player, and 18,000 refetches in one run. Real play
  completes longhouses less often, but the cost grows with players × longhouses.
- **A busy host.** The numbers here are relative. A clean server (or this desktop with the other programs closed) would move
  the 50 and 100 player rows a long way.

Raw `summary.md` / `results.json` of every run are in `C:\Users\user\bjarnoy-bench\results\` on the desktop (`base-*` is the
polling client, `main-*` and `fixed-*` the table above, `pool-*` the pool sizes). Re-run with
`powershell -File scripts\load-bench\stack.ps1 -PgBin …` and `node scripts/load-bench/run.mjs --users N --bursts 2 --channel msedge`.

## Load baseline at scale (measured 2026-12-14)

This is the same desktop and harness as the 2026-12-13 load baseline (Postgres 18.3 native, headed Edge on one settlement).
It ran on `main` at `e8ad783` with art `a283e35`. That build has every backend change since 12-13:

- #1018 – #1021: the hot paths, terrain samplers and write gate, the founding island cache, and a pool of 30.
- #1023: trade broadcasts throttled.
- #1025, #1026: one account read per request, and user activity written in batches.
- #1029 – #1032 and #1036 – #1045: claims per island, the stored linked realm, fog chunks kept per world, and the
  `placed_buildings` indexes.
- #1035: island-scoped push and reads.

The scenario is the one from #1035, scaled by player count and run back to back on one stack. Each run gets a fresh
world:

```
node scripts/load-bench/run.mjs --users N --new-worlds 1 --order-every 20 --bursts 1 --burst 10 \
  --phase-seconds 60 --setup-concurrency 16 --channel msedge
```

Every player sends one build order every 20 s while playing. Then each settlement fires 10 orders within 3 s (the
burst), the admin completes every queue (settle), and the run ends with 60 s of recovery. Players that find the world
full are skipped. `pg_stat_statements` was reset before each run.

**The host is the limit.** Before load the desktop sits at about 63 % CPU from other programs, which leaves roughly
1.5 of its 4 cores. From 300 players up the machine is at 96–100 % in every phase. So the 300 and 1000 rows measure
the machine, not the server.

### Steady build orders (one per player every 20 s)

| Players (founded) | Answered | p50 | p95 | Within 1 s | Within 5 s | 5xx |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 (95) | 282 / 282 | 40 ms | 5.2 s | 85 % | 95 % | 0 |
| 300 (282) | 843 / 843 | 8.5 s | 23.7 s | 7 % | 31 % | 0 |
| 1000 (941) | 950 / 2,814 | 17.3 s | 28.5 s | 0 % | 0 % | 0 |

At 1000 players the other 1,864 orders hit the generator's 30 s timeout.

### Burst, settle and resources

| Players | Burst accepted | Burst timed out | Burst first→last | Settle phase | Machine CPU (playing / burst) | API cores (mean) | Postgres cores (mean) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 656 / 950 | 0 | 8.7 s | 30 s, 0 failed | 78 % / 92 % | 0.6 / 0.9 | 0.5 / 0.9 |
| 300 | 1,490 / 2,820 | 462 | 32.2 s | 58 s, 0 failed | 99 % / 100 % | 1.4 / 1.2 | 1.1 / 1.0 |
| 1000 | 187 / 9,410 | 9,214 | 16.5 s | 153 s, 0 failed | 99 % / 100 % | 1.2 / 1.2 | 1.0 / 0.9 |

- **Burst rejections:** the rest of the burst's answers are 409s from the game itself, almost all `AlreadyQueuedOnHex`,
  because the generator aims every settlement's ten orders at a few hexes. There were no 5xx in any run.
- **Admin step:** every `queue/complete` returned 200 in every run.
- **Frames:** the browser held 60 fps in every phase of every run. The median was 17.0 ms and p95 ≤ 17.7 ms. During
  bursts p99 stayed at or below 28 ms, with a few long tasks.
- **Push at 300 players:** 4,798 `worldSettlements` events and 23,164 refetches, with no `trade` events. At 1000 players:
  8,509 and 50,896.

### Against the same run on #1035 (2026-12-14 morning)

That run was `perf/build-order-cost` at `debfa2b`, with #1038 and #1040 merged in locally. It was the same desktop,
scenario and pool. More players got a plot this time (95 / 282 / 941 against 76 / 222 / 709), so these runs carried
more load.

| Players | Steady p50, #1035 → main | Within 1 s | Steady answered | Burst accepted |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 40 ms → 40 ms | 87 % → 85 % | 225 / 225 → 282 / 282 | 523 / 760 → 656 / 950, done in 19.2 s → 8.7 s |
| 300 | 6.9 s → 8.5 s | 21 % → 7 % | 663 / 663 → 843 / 843 | 1,234 / 2,220 → 1,490 / 2,820 |
| 1000 | 21 s → 17.3 s | 0 % → 0 % | 838 / 2,113 → 950 / 2,814 | 306 / 7,090 → 187 / 9,410 |

The admin step got faster and more reliable. The settle phase took 40 / 44 / 101 s on #1035 and 30 / 58 / 153 s now,
with three times the queues at 1000. On #1035, 14 queue completions at 100 players returned 409; none fail now.

### Database

Postgres is no longer where the time goes. Over the whole 1000-player run it spent about 77 s executing statements in
total, about 1 core on average. On 12-13, one statement (the plot suggestion reading every island) cost 2.2 s per call.

The top statement in every run is `GetSpawnCapacityAsync` without a world filter: every green island of every world,
with start positions and river tiles. It took 26–46 % of the remaining Postgres time: 45–84 calls, 130–450 ms each.
Only `GET /admin/worlds` calls it, which the bench polls while a new world generates. It is bench traffic, not
player traffic, but every admin page load pays it, and it grows with the number of worlds.

Next on the list, each 2–11 %:

- `DISCARD ALL` from connection resets: 590k calls at 1000 players.
- Founding inserts.
- `realm_claim_coverage` inserts.
- A `count(*)` of a world's settlements: 16k calls, 5.2 M blocks read at 1000 players.

### Reading

- **Player-facing latency:** at 100 players the server answers 85 % of orders within 1 s on a busy 4-core desktop.
  From 300 players up it queues on CPU. In these runs about 1.2–1.4 cores go to the API and 1 to Postgres, out of
  the roughly 1.5 cores left free.
- **The next server-side gains:** the per-player push fan-out (refetches grow faster than players: 10k at 100, 23k at
  300, 51k at 1000), the settlement count per request, and the admin world list.

Raw summaries, `results.json` and the `pg_stat_statements` tables are in `C:\Users\user\bjarnoy-bench\results\`
(`mainline-u*`) on the desktop.

## Server profile under load (measured 2026-12-25)

`main` at `23a3bde` against the build of the previous baseline (`e8ad783`), server only, plus a CPU profile, connection setting A/B
runs, runs with marching armies and a code review. No code was changed for it.

**Not comparable with the 12-14 table above.** This ran in a cloud sandbox (4 vCPU Xeon 2.1 GHz, 15.7 GB, Postgres 18 in Docker,
no browser), so the old build was measured again on the same machine. API, Postgres and load generator share the four cores.

```
node scripts/load-bench/run.mjs --users N --new-worlds 1 --order-every 20 --bursts 1 --burst 10 \
  --phase-seconds 60 --setup-concurrency 16 --no-browser
```

### Results

| Players (ready) | Build | All routes p50 / p95 (players phase) | Steady orders p50 / p95 | Orders within 1 s | Burst: first to last response | Machine CPU mean (players / burst) | Timeouts (30 s) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 (95) | 12-14 | 43 ms / 4.5 s | 24 ms / 2.1 s | 93 % | 9.5 s | 26 % / 49 % | 0 |
| 100 (95) | `main` | 58 ms / 5.1 s | 25 ms / 3.6 s | 90 % | 10.4 s | 29 % / 51 % | 0 |
| 300 (285) | 12-14 | 2.1 s / 11.9 s | 44 ms / 12.5 s | 63 % | 24.6 s | 66 % / 85 % | 0 |
| 300 (286) | `main` | 2.0 s / 12.4 s | 43 ms / 13.0 s | 63 % | 25.3 s | 67 % / 86 % | 0 |
| 1000 (948) | `main` | 15.0 s / 28.3 s | 21.5 s / 28.0 s | 0 % | 5,595 of 9,480 orders timed out | 96 % / 98 % | 21,015 |

- **No regression and no gain since 12-14.** One run per cell, so single-digit percentages mean nothing. The old build was not
  run at 1000 players, where `main` has no CPU left.
- **No 5xx in any run.**
- **Most of the latency is the connect storm.** All players connect at once, every stream starts with a `resync`, and a `resync`
  refetches 20 routes. At 300 players about 1,400 queries wait for the 30 pool connections for about 20 s. A server restart
  or deploy does the same to real clients: the client's reconnect was not measured here, but it gets the same `resync`.
- When nothing happens the server is idle (recovery p50 4 ms at 1000 players).

### Queries per request

One request at a time, 20 players, no other load (`DISCARD ALL` not counted; a few scheduler queries are in the numbers):

| Route | Queries | p50 |
| --- | ---: | ---: |
| `/worlds/{id}/renown` | 14.6 | 16 ms |
| `/worlds/{id}/own-build-orders` | 14.5 | 18 ms |
| `/worlds/{id}/armies` (no army in the field) | 13.6 | 25 ms |
| `/settlements/{id}` | 13.3 | 21 ms |
| `/worlds/{id}/settlements` | 12.3 | 22 ms |
| `/worlds/{id}/rival-buildings` | 10.8 | 12 ms |
| `/worlds/{id}/claim-holders` | 10.7 | 18 ms |
| `/worlds/{id}/camps` | 10.2 | 13 ms |
| `/worlds/{id}/fog-chunks` / `fog-overview` | 8.2 / 7.0 | 11 ms |
| trade board / mine / shipments | 5.2 / 3.3 / 3.2 | 5–9 ms |
| the other seven | 1.0–1.4 | 2–4 ms |

**One `resync` is 135 queries per player.** Single queries are fast (0.02–0.9 ms); their number is the load. Two things
repeat most:

- `ExploredAreaService.GetAsync` (world row, viewer, guild, settlements with buildings, armies, realms) runs again in each of
  the fog, settlements, rival buildings, camps, claim holders and armies reads.
- The whole world row is read about once per request (48,000 reads in one 300 player run).

### Connection settings, A/B

300 players, 40 s phases, same database, the API restarted per run:

| Connection string extra | All routes p50 (players) | Burst: first to last | Settle phase | Postgres CPU (players / burst, % of a core) | Postgres memory |
| --- | ---: | ---: | ---: | ---: | ---: |
| none | 3.5 s | 22.3 s | 48 s | 127 / 143 | 207 MB |
| none, repeated at the end | 3.3 s | 22.2 s | 52 s | 132 / 135 | 249 MB |
| `No Reset On Close=true` | 3.6 s | 21.1 s | 48 s | 131 / 130 | 225 MB |
| `Max Auto Prepare=200` | 2.5 s | 16.7 s | 36 s | 87 / 87 | 417 MB |
| both | 2.0 s | 16.5 s | 31 s | 72 / 83 | 393 MB |

Nothing is prepared today, so Postgres parses and plans every query again. With automatic preparation the burst finishes about 25 %
sooner and Postgres uses 35–45 % less CPU, for about 200 MB more Postgres memory (30 connections). `DISCARD ALL` looks bad in
`pg_stat_statements` (up to 10 % of the time), but removing it alone gains nothing measurable.

### Marching armies

The load bench never sends an army, so none of the earlier baselines covers this. About 100 players, armies on long marches:

| Armies in the field in the world | `GET /worlds/{id}/armies` p50, one at a time |
| ---: | ---: |
| 0 | 19 ms |
| 198 | 89 ms |
| 489 | 180 ms |

- Dispatching took 337 ms p50 (673 ms p95) with 8 orders at a time.
- During the dispatches the most expensive query was `SELECT "UtgardWalls"` of every wasted island: 7–9 ms, run for every dispatch
  attempt, 14.1 s of Postgres time for 291 armies (about 1,200 more attempts were refused). The second was the read of every travelling army of the world.

### Generation version 3

New worlds still default to version 2. 100 players on a radius 4000 world of each version, one army each:

- World creation 205 s (v3) and 244 s (v2), one run each. The v3 run also had the start-up work described below on top.
- The first `/tiles` windows are slower on v3: 171 ms p50 and 2.4 s max, against 89 ms and 199 ms. The water of an island is computed
  on its first touch.
- After that the reads are within a few milliseconds of each other.

### Findings, by expected effect

1. **No prepared statements** (`DatabaseServiceCollectionExtensions.WithDefaultPoolSize`). See the A/B table. A default in the
   connection string, next to the pool size.
2. **135 queries per `resync`, sent by everyone at once.** Share the explored area and the world row between requests (short cache,
   dropped by the same events that nudge the client), and spread the clients' first refetch after a reconnect over a few seconds.
3. **Army cost grows with players × armies.** Settling one army loads every travelling army of the world with its units, tracked
   (`FieldBattleService.TryResolveAsync`), and an armies read settles each own army. `ForeignArmyService.GetAsync` then loads all of them
   again and filters by sight in memory. Limit both to the area of the route or of the sight.
4. **Utgard walls read whole-world per dispatch** (`WorldPalisades.TimelineAsync`). It ignores the `area` it is given for this query.
   The walls hardly ever change: cache them per world.
5. **Peak plans are computed again after every restart.** The due schedulers' first scan resolves the claims of every settled island,
   and each one needs its mountain peak plan (about 120 ms per island shape on this machine, 82 % of the API's CPU in that phase). With
   seven worlds and about 1,600 settled islands one core was busy for more than three minutes after the start. One 300 player world
   (about 235 settled islands) should take around 30 s (calculated, not measured). Several samplers per world (claim ground, map, water
   locator) each keep their own plans. Share one sampler's plans, or store them.
6. **Reads that settle race each other.** `GET`s settle a settlement but do not enter `SettlementWriteGate`. When orders come due, parallel
   reads insert the same building and all but one fail on `IX_placed_buildings_SettlementId_Q_R` and run again: about 10 per A/B run and
   655 in the profiled, slower run. In the 300 player sweep 4 `GET /settlements/{id}` answered 409.
7. **Report lists have no limit.** The battle, camp, army and field report lists load the player's whole history with all lines, sort it in
   memory and are all refetched on every report. Not measured: the bench has no reports. The cost grows for as long as a world runs.
8. **Admin world list** (`WorldService.GetSpawnCapacityAsync`). Still a whole-world read for every world: 238 ms p50 with 2 worlds, 2.1 s with 6.
   It is 5–11 % of the Postgres time here only because the bench polls it during setup; the admin page polls it only while a world is
   being created. Low priority.
9. **Version 3: one global lock per hex lookup** (`IslandWaterSource.GetOrAdd`). 8 % of the profile samples wait on it while eight players at a time loaded
   tiles and dispatched armies. A lock-free read before the lock is enough. Only matters once version 3 is the default.

From the code review only, not measured: `SightScanner` and `ArmyDueSource` rescan the whole world for one owner's change;
`PlayerRealms.ResolveIslandPartsAsync` lets parallel readers resolve the same island at the same time; `FoundAsync` loads and tracks
the whole island row, rivers and bogs included.

## Intro smoke (measured 2026-12-12)

The landing intro's smoke columns were a flat colour masked by the rising fog texture, masked again by the swaying
puffs. Both masks have moving content, so Chrome re-rasters both mask regions on the CPU every frame. They are now
drawn into one small canvas per layer (`src/frontend/src/intro/smokeCanvas.ts`, `IntroSmoke.vue`): puffs as alpha,
the texture kept where they are (`source-in`), then tinted (`source-atop`); half the screen resolution, at most
0.5 canvas px per scene unit (the texture's own), at most 30 redraws a second. The picture is the same (screenshots
at a fixed animation time differ only in the loading button).

Headless Chromium (software raster), 5 s of tracing, summed thread time in ms:

| Scene, window | Raster before | Raster after | Main frame before | Main frame after |
|---|---|---|---|---|
| Hall behind the landing page, 1440×900 @1 | 9322 | 31 | 727 | 1326 |
| Hall behind the landing page, 412×915 @2.6 | 9422 | 19 | 964 | 1811 |
| Sending beat, 1440×900 @1 | 2214 | 1036 | 618 | 1213 |
| Sending beat, 412×915 @2.6 | 7065 | 2806 | 2310 | 3464 |

The main-frame time that comes back is mostly `Commit` (the canvas bitmaps handed to the compositor), which software
compositing pays in copies; on a GPU it is a texture handoff. The sending beat keeps its other masks (the horizon and
shore fog bands), which is the raster left there.

Run 7 (2026-12-13, Intel UHD, headed Edge, 1440 × 900, DPR 1, 5 s CDP traces, sums in ms):

| Scene, build | fps | RasterTask | Commit | GPU process tasks | style, layout, paint, layerize | rAF scripts |
|---|---|---|---|---|---|---|
| landing page, main | 53.7 | 151.1 | 97.0 | 2888 | 953 | 702 |
| landing page, canvas | 59.0 | 1.4 | 109.1 | 238 | 644 | 618 |
| sending beat, main | 44.1 | 192.5 | 153.4 | 2850 | 1856 | 1308 |
| sending beat, canvas | 48.6 | 196.7 | 176.6 | 2325 | 1879 | 1453 |

With GPU raster the masks' cost shows up in the GPU process, which does a tenth of the work on the landing page with the canvas. The
sending beat's raster is its other layers (thousands of small tasks), unchanged; its GPU process work drops 18%. The intro has no WebGL
context, so the GPU timer query does not apply.

## Fog out of view

The fog costs about 5 ms GPU per frame even when no hex in view has any fog. While the view provably has none, the renderer skips all three fog passes: the dark tier's full-screen desaturate filter on `underFogLayer`, the white mist mesh, and the fog field re-render for the drift (`fogField.update`). `fogField.tick` (CPU only) keeps running.

- Condition (`HexMapRenderer.fogInView`): fog coverage exists, no founding reveal cross-fade is running (`fogField.revealing`), no raw/effective mask debug view is on, and `FogCoverage.allFogFreeIn` holds for the visible rect widened by one hex on each side. A hex counts as fog-free when its mask texel and every texel within 2 hex steps lie inside the mask window with R and G both 0 (a raw 0 is alpha 0 in the shader, live army vision only lowers the mask). Anything outside the window, overview-only ground included, counts as fog.
- With alpha 0 the desaturate filter is the identity, so no pixel changes. The result is cached per camera, viewport, coverage object and reveal state.
- When fog comes back into view the field is invalidated and re-renders in full on that frame, because the drift advanced while it was skipped.
- Debug: the fog debug panel flag "Skip fog when none is in view" (`fogDebugFlags.skipOutOfView`, default on) turns it off for comparison; `HexMapRenderer.fogSkipped` reports the state.

Measured in run 7 (2026-12-13, Intel UHD, Edge, 1440 × 900, DPR 1, settlement idle, animations On, 10 s windows):

| Build, scene | drawn/s | GPU median / p95 per frame | GPU ms/s |
|---|---|---|---|
| base, home zoomed in (no fog on screen) | 11.8 | 22.5 / 26.0 (a repeat: 15.8 / 26.0) | 224 (200) |
| this change, same view, skip on | 11.8 | 17.5 / 25.9 | 216 |
| this change, same view, skip off | 11.7 | 17.8 / 26.1 | 212 |
| this change, same view, `allFogFreeIn` forced true | 11.7 | 8.9 / 9.1 | 99 |
| base, default view (fog on screen) | 11.7 | 31.1 / 42.4 (32.7 / 47.6) | 361 (383) |
| this change, default view, skip on | 11.7 | 29.9 / 43.8 | 355 |
| this change, default view, skip off | 11.8 | 31.4 / 48.8 | 388 |

The demo world's vision is only a few hexes, so no real camera position there has a fog-free view: even at the zoom-in limit on the
longhouse `allFogFreeIn` is false. The forced row runs the real skip path on a view without fog on screen and shows what it saves
there: about half the GPU time. With fog in view nothing changes, as intended.

## Rendering baseline (measured 2026-12-12)

The same desktop as the 2026-11-26 baseline, measured again after the map started drawing only on change and the fog target
became screen-sized, this time with GPU time per frame instead of frame intervals alone.

### Setup

| | |
| --- | --- |
| Machine | Windows 11, Intel UHD Graphics (0x46D1), driver 32.0.101.7088 |
| Browser | Edge 158, headed, driven by Playwright; WebGL 2 via ANGLE (Direct3D 11) |
| Viewport | 1440 × 900 CSS px, device pixel ratio 1 |
| Build | Production build (`vite build` + `vite preview`) of `main` at about 07:00 CET (after `ef4f46f`; no rendering change since), demo mode, `?debug=1`, art `ca75daf` |
| Settings | Defaults (building animations on Auto), or water motion Off (`bjarnoy.motion.water` = `off`) |

Each row is one 10 s window. Settlement is the default settlement view after the art loaded. World is the same island zoomed out
until the view switched to the world map (z = 0.38), with `idleDrift` off. The drag is a scripted mouse drag back and forth
(±250 px, 40 steps per leg), which also triggers rebuilds. GPU time comes from `EXT_disjoint_timer_query_webgl2` wrapped
around every `app.renderer.render` call, summed per tick; there were no disjoint events.

### Results

| Settings | Scene | Frames drawn per 10 s | Frame interval, median / p95 (ms) | GPU per drawn frame, median / p95 (ms) | GPU busy (ms per s) |
| --- | --- | ---: | ---: | ---: | ---: |
| Default | Settlement, idle | 214 | 33.9 / 56.2 | 32.8 / 47.5 | 733 |
| Default | Settlement, drag | 203 | 34.0 / 101.5 | 37.0 / 56.3 | 751 |
| Default | World, idle | 291 | 17.0 / 34.3 | 22.2 / 35.1 | 676 |
| Default | World, drag | 293 | 33.9 / 51.3 | 22.3 / 37.1 | 691 |
| Water motion Off | Settlement, idle | 216 | 33.8 / 66.9 | 31.9 / 47.4 | 727 |
| Water motion Off | Settlement, drag | 206 | 33.8 / 101.4 | 36.8 / 54.0 | 741 |
| Water motion Off | World, idle | 292 | 17.0 / 34.3 | 21.2 / 34.9 | 678 |
| Water motion Off | World, drag | 292 | 33.9 / 51.5 | 22.5 / 36.8 | 683 |

### Reading

- The settlement view is GPU-bound on this machine: about 32–37 ms of GPU per drawn frame, the GPU busy 70–75 % of the time,
  about 21 frames drawn per second even while nothing is touched. Idle does not mean cheap: fog drift and the other 30 fps
  motion keep asking for frames, and each one pays the whole stage.
- The world map costs about 22 ms per frame and draws about 29 frames per second when idle.
- Water motion Off changes nothing: the frozen water is still shaded on every drawn frame.
- The frame-interval median flips between about 34 and 50 ms from run to run (frame pacer state), so compare GPU time,
  not intervals.
- Single windows: treat differences under about 5 % as noise.

The measuring script is not in the repo; it lives with the run's raw numbers on the measuring machine.

## Rendering baseline (measured 2026-12-14)

The same desktop, browser, viewport and harness as the 2026-12-12 baseline (Intel UHD, headed Edge 158, 1440 × 900, DPR 1,
production build, GPU timer query, one 10 s window per row, drag 5 s, animation windows 20 s), on `main` at `2d31330` with art
`a283e35`. That build has every change since 12-12: water, lake and fog motion at 10 fps on one shared clip step, the water
texture cache folded into the cached layers (ground, water, top), fog skipped out of view, animation pages loaded on demand,
mip-mapped atlas pages, the intro smoke canvas and the paused landing arrow.

### Against the 2026-12-12 baseline

| Settings | Scene | drawn/s | GPU med/p95 ms | GPU ms/s |
| --- | --- | ---: | ---: | ---: |
| Defaults | Settlement idle | 21.4 → 12.4 | 32.8/47.5 → 31.7/43.6 | 733 → 409 |
| Defaults | Settlement drag | 20.3 → 48.6 | 37.0/56.3 → 9.1/32.1 | 751 → 744 |
| Defaults | World idle | 29.1 → 9.9 | 22.2/35.1 → 39.1/55.2 | 676 → 375 |
| Defaults | World drag | 29.3 → 55.6 | 22.3/37.1 → 6.0/24.7 | 691 → 498 |
| Water Off | Settlement idle | 21.6 → 12.4 | 31.9/47.4 → 27.4/40.1 | 727 → 367 |
| Water Off | Settlement drag | 20.6 → 46.6 | 36.8/54.0 → 9.5/32.9 | 741 → 750 |
| Water Off | World idle | 29.2 → 9.9 | 21.2/34.9 → 11.2/21.6 | 678 → 128 |
| Water Off | World drag | 29.2 → 55.9 | 22.5/36.8 → 6.2/15.3 | 683 → 410 |

Idle GPU time is down by about 45 %. A drag draws 2.4 times as many frames for the same GPU time. Building clips step every
167 ms in 98.9 % of intervals; the single 83 ms steps of the earlier runs are gone.

| Window (20 s) | drawn/s | GPU med/p95 ms | GPU ms/s |
| --- | ---: | ---: | ---: |
| Settlement idle, animations On (before the shared step → now) | 17.7 → 11.8 | 30.8/46.6 → 32.5/46.6 | 526 → 387 |
| Settlement idle, animations Off | 9.8 → 9.8 | 30.8/44.4 → 36.7/46.3 | 311 → 344 |
| World, animations Auto | 14.1 → 9.8 | 23.1/30.7 → 38.7/58.4 | 290 → 377 |

### Zoom, caches and fog

| Scene | Mipmaps on: drawn/s, med/p95 ms, ms/s | Mipmaps off: drawn/s, med/p95 ms, ms/s |
| --- | --- | --- |
| Settlement z 0.381 | 11.8, 33.7/47.1, 394 | 9.8, 36.0/46.3, 302 |
| Settlement z 0.78 | 11.9, 31.7/41.6, 366 | 9.8, 30.3/39.5, 304 |
| World z 0.37 | 9.8, 39.1/55.5, 367 | 9.8, 34.7/56.2, 354 |

The world map can't be held at z 0.81: past about 0.6 it switches back to the settlement view.

| Cached layers | Settlement idle, anims On | Settlement idle, anims Off | Drag | Wheel zoom | World idle |
| --- | ---: | ---: | ---: | ---: | ---: |
| On (GPU ms/s) | 351 | 260 | 691 | 674 | 397 |
| Off (GPU ms/s) | 380 | 374 | 782 | 702 | 221 |

On the world map the water cache costs more than drawing the water directly (397 against 221 ms/s, median 41 against 19 ms);
run 7 on the cache branch pointed the same way (388 against 352). World idle reads 335–397 ms/s in every window of this run,
and the same on `2d5734e` before the coastal realm tint, so the tint is not the cause.

Fog in the zoomed home view (z 3.88): 248 ms/s with the out-of-view skip, 247 without; the skip never triggers in the demo
island. Forced on, it costs 157 ms/s.

### Load and memory

| | 2026-12-12 `main` | 2026-12-14 |
| --- | ---: | ---: |
| WebP pages loaded after the settlement opens | 216 / 155.5 MB | 178 / 118.9 MB |
| Page open → map ready | 19.8 s (cold disk) | 5.0–6.6 s |
| Settlement click → first frames | 4.2 s | 3.9–4.35 s |
| JS heap settled / after a pan | 74 / 61 MB | 81 / 61 MB |
| Pixi texture estimate settled / after a pan | 461 / 435 MB | 678 / 651 MB |

Texture memory grew by the mip chains and the cached-layer render textures (an estimate, w × h × 4 plus a third when
mip-mapped, not a driver reading).

### Landing and intro

| Intro trace (5 s, ms) | fps | Raster | Commit | GPU tasks | Style, layout, paint | rAF scripts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Landing idle, 12-12 → now | 53.7 → 58.9 | 151 → 0.8 | 97 → 92 | 2888 → 196 | 953 → 792 | 702 → 650 |
| „The sending", 12-12 → now | 44.1 → 40.7 | 193 → 334 | 153 → 240 | 2850 → 1756 | 1856 → 2316 | 1308 → 822 |

Over 20 s of landing (3 runs): steady 58–60 fps from 4 s (before: dips to 28–35 fps at 4–5 s and 7–9 s, then 45–55), 10–13
frames over 50 ms (before 12–15). The largest are the main entry (470–518 ms at 0.35 s), the main import (363–378 ms at 1.5 s)
and the atlas worker plus first map frame (260–283 ms at 3.2 s). First contentful paint 688–844 ms. No animation pages
download during the intro any more; the showcase sets and the frozen and wasted packs (131 pages, 67 MB) still do, from about
9 s. `screenPxPerUnit` in the landing's per-frame layout takes 0.45–0.88 s of self time over 20 s.

## Landing load behind the intro (measured 2026-12-13)

The landing intro plays while the founding-preview map behind it loads its terrain and building pages; the intro exits once
they are in. The page bytes of the other categories are warmed into the HTTP cache in the same window (`startBackgroundAtlasLoad`,
fetch only, no decode). Pixi decodes atlas pages in a worker (`createImageBitmap`); the GPU upload happens at the map's first draw.

Desktop (Intel UHD, Edge, 1440 × 900, cold cache, demo build, 3 runs of 20 s each), main at 3a83854: 12–16 long animation frames over 50 ms in the first
20 s, about 2.1 s together. The large ones:

| When | Length | What |
|---|---|---|
| ~0.4 s | ~450 ms | the intro's first style and layout (no script) |
| ~4 s | 340–375 ms | `LandingView` setup; ~200 ms of it is the demo world (`buildDemoModel`), demo mode only |
| ~5 s | 120–150 ms | the map's WebGL context (`createContext`) |
| ~7.5–9.5 s | 300–345 ms | the map's first draw: shader compiles (~half), page uploads (~70 ms), scene build |

After about 10 s the landing holds 45–53 fps, limited by the intro's painting; the smoke canvas (PR 1015) takes it to 59.

- The guidance arrow's placement loop (`GuidancePointer`) measured layout every frame behind the intro: 1.0–1.5 s self time per 20 s.
  It now does nothing while the intro is mounted. Fps on the desktop did not change (45–53 either way).
- Uploading each page to the GPU as it arrives (instead of at the first draw) was tried and dropped: it uploaded pages the landing
  never draws (all animation pages), `uploadImageWebGL2` went from 65–75 ms to 490–575 ms, and the first-draw frame stayed at
  330–350 ms because uploads are a small part of it.

## Atlas lookups on the docs pages (measured 2026-12-16)

The docs pages look their art up synchronously (`findAtlasFrame`, `findAtlasClip`) inside their templates, and re-render after
every manifest batch (`atlasManifestVersion`, 17 batches on the tech tree page). Each lookup used to scan every manifest fetched so
far (`pagesForIndex`, plus `categorySearchOrder` for `showcase`), 334 once all are in, and a clip looks up each of its frames on its
own. A CPU profile of the tech tree page after load had 4.6 s of 6.1 s in `pagesForIndex` alone. Both scans are now cached per
category on the live index and cleared when the manifest version changes.

`/docs/tech-tree`, production build, headless shell, `taskset -c 0,1`, CPU throttling by CDP; long tasks from navigation until
2 s without one, 3 runs each:

| | Busy (long tasks) | Longest task | Quiet after |
|---|---|---|---|
| before, 1× | 10.5–12.2 s | 1.15–1.27 s | 11.7–13.6 s |
| after, 1× | 1.6–2.1 s | 0.30–0.36 s | 3.3–3.6 s |
| before, 4× slower | 43.3–49.9 s | 3.9–4.9 s | 45.8–52.1 s |
| after, 4× slower | 5.2–6.6 s | 1.0–1.5 s | 7.6–9.0 s |

This is what made `docs.spec.ts`'s "tech tree page scrolls" fail on a slow runner: its first `scrollTop` read after the wheel
did not come back within the 5 s poll (at 6× throttling locally, the same error). After the change it passes at 6× and 8×.

## Draw calls in the top layer (measured 2026-12-16)

In the settlement view, each hex's front realm-border edges are their own `Graphics` in `terrainTop`, sorted by depth between the
toppings. A hex's two strokes come to 280–610 vertices. That is over Pixi's `'auto'` batching limit of 200 vertices, so each
one used to draw on its own and ended the sprite batch before and after it. They are now created with `batchMode: 'batch'` and
go into the same batch as the sprites around them.

The test island was a demo settlement raised to Longhouse 25, with 89 buildings of 20 types at their top level on every free
hex of its claim and animations on. The production build ran in a headless shell (SwiftShader, `MAX_TEXTURE_IMAGE_UNITS` 32).
Draw calls were counted by wrapping `drawElements`/`drawArrays`, rendering `terrainTop` on its own:

| | Draw calls per top-layer shade |
|---|---:|
| before | 43 |
| after | 2 |

The top cache shades this layer on every pan past the margin, on zoom steps, and 6 times a second while building clips play. The
image is unchanged: same view, before against after. 21 hexes with front edges were in view. The count scales with the length
of the visible front border, so an island with neighbours shows more of them. Timing is not given: the software renderer here does
not say what a draw call costs on a real GPU.

The same run put the ground layer (`terrainBase`, 1 422 sprites over 11 pages) at 1 draw call. The top layer has 1 604 sprites
over 37 pages, and with the borders batched it draws in 2.

## Building art per family (atlas bundles, measured 2026-12-19)

The art packer packs the three core building categories (`buildings-level1`, `buildings-static`, `buildings-anim`) per building
family: no page holds two families' art, and `atlas/atlas-index.json` lists which pages a family is on, which pages carry each of
its levels, and which pages carry a clip (family, orientation, level). The map loads building art from that index instead of
loading the two static categories whole.

Measured with a Playwright run against `vite preview` (1440×900, headless Chromium, `maxTextures` 32) on the demo island at
Longhouse 25 with 89 buildings, all at their top level ("developed") or all at level 1 ("early"). GPU memory is the sum over
`renderer.texture.managedTextures`; draw calls are WebGL calls while only the buildings layer (`terrainTop`) renders. The bundled
atlas was a local pack of the same art (`build_atlas.py` bundle mode over renders read back out of the shipped pages), not the
maintainer's shipped pack.

| | today's atlas | bundled atlas |
|---|---|---|
| developed island: GPU total | 974 MiB | 733 MiB |
| developed: building art (level 1 / static / anim) | 651 MiB (43 / 139 / 469) | 410 MiB (29 / 103 / 278) |
| developed: building pages loaded (level 1 / static / anim) | 2 / 7 / 22 | 24 / 23 / 32 |
| early island: GPU total | 862 MiB | 635 MiB |
| early: building art (level 1 / static / anim) | 539 MiB (107 / 21 / 411) | 311 MiB (28 / 3 / 280) |
| draw calls, buildings layer | 2 | 4 |

Terrain (192 MiB) and everything else (132 MiB) are the same in both. The extra draw calls come from more, smaller pages: a
view's building pages no longer fit in one 16-texture batch.

What loads when:

- **Index and manifests.** The index is fetched once. A page's manifest is fetched when that page is asked for (`loadAtlasPages`),
  not with the rest of its category. The page names are still globbed, so page counts need no fetch; `atlas-index.json` is not a
  page and is left out of that glob.
- **Static art, per family.** `rebuildTerrain` collects the art families of the hexes it draws from the tiles alone
  (`staticFamilyFor`), so a family is asked for before any of its art is loaded. `requestDrawnFamilies` runs right after it and asks
  the static family loader (`staticFamilyLoader.ts`) for the families no earlier call asked for: their `buildings-level1` pages
  first (every building shows some art as early as possible), then their `buildings-static` pages, one page at a time. After each
  page the result built from everything loaded so far is merged into the map's textures, and the map redraws only if that changes
  what it draws. Aliases the index lists for a family that sit on no loaded page are resolved against their target category.
- **First view.** The loading phases stay terrain, buildings, ready. The buildings phase counts the pages of the first request (the
  families the first view draws) and ends when it is done or failed. The world map draws no tile art and requests none; a switch to
  the settlement view asks like any other view. The background warm-up of the remaining pages starts after that first request.
- **Panning.** Ground with other buildings asks for those families only; nothing is released while panning.
- **Animation.** A unit is a family in one orientation at one art level (`family/orientation/level`). Its pages come from the index's
  clips: a clip serves a unit of the same family when its orientation is the unit's, `*` or null, and its level is the unit's or
  null. The level is the art index the renderer resolved, which is only final once the family's static pages are all in, so a unit
  is not asked for while its family is still loading. The static pools the clips are resolved against are the terrain atlas and the
  static family loader's current result, classified again only when that result changed. The wasted pack's animation pages are not
  bundled and keep the manifest scan, which ignores the level.
- **Settlement switch.** After the first rebuild of the new view once the camera has settled, the families it does not draw are
  released: their entries leave the map's textures, then their pages are destroyed (`releaseStaticFamilies`; pages belong to one
  family, so this is exact), and the animation pages no remaining unit needs are destroyed with them.
- **Not changed.** The docs pages and the showcase read art through the manifests and CSS images, not through these loaders.

## Possible next steps

- A small showcase thumbnail atlas (one camera, 200 × 300) for in-game UI,
  keeping the full-size showcase for docs pages and a lightbox.
- Split the giant volcano's lava faces into their own meshes so its frames
  become parts-only too.
- GPU-compressed textures (KTX2/Basis) would cut the decoded size itself
  (roughly 4–8×), at the cost of a transcoder and some quality; not started.
