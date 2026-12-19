# River generation

Design doc for the fourth and last of [issue #24](https://github.com/VanDooProject/bjarnoy/issues/24)'s
"generation rules" — the first three (coastal water, tile orientation, tile variants) shipped in
[PR #25](https://github.com/VanDooProject/bjarnoy/pull/25); this is the follow-up that adds rivers on top of
that branch. Agreed with the project owner before implementation; this doc is that agreement written down,
not a proposal.

The issue's own rules, restated as the constraints below satisfy them:

- rivers start on high elevation and funnel down to the coast
- rivers can merge via a Y tile, capped at two inflows, starting from a spring tile
- there is also a river bend tile
- rivers should not be shorter than 2 tiles
- river density should be limited — roughly one river per set of at least two mountain tiles

## Why this can't be a pure per-tile function

Terrain, coastal-water, orientation and variant (PR #25) are all pure functions of `(coord, seed)`: a hex
decides its own answer by sampling only its six neighbours, which is why the client can derive tiles it was
never sent — no map, no flood-fill. A river breaks that: whether a tile carries a river, which way it flows,
and whether it's a confluence all depend on the *whole path* from a spring to the coast, and on what other
rivers on the same island are doing. So river generation lives in `WorldGenerator.Generate()`, computed per
island right after the flood-fill — the same place `StartPositions` is already computed, for the same reason
(it needs the island's full tile set). It is **not** mirrored in the frontend's `worldGenerator.ts` in this
pass; wiring rivers through the tile API so the client can render them is deliberately left for a follow-up,
to keep this PR to the generation algorithm itself.

## Elevation

Reused, not reinvented: `TerrainSampler.IslandDepthAt(HexCoord)` already returns a `double?` — `0` at an
island's centre, `1` at its shoreline, `null` at open sea — and it's already what decides where mountains
form (`depth < MountainThreshold`). So "high elevation" is *low* depth and "funnel down to the coast" is
*increasing* depth along the path. Candidates for a river's next step are always restricted to land tiles of
the same island; a `null`-depth (sea) neighbour is never a step target — reaching a tile adjacent to one is
the stop condition instead (the river mouth).

## Spring placement (density rule) — lava islands only; green islands: see "Streams, springs, merging and late widening"

1. Within an island, flood-fill its mountain tiles into connected clusters (mountain-to-mountain adjacency
   only).
2. A cluster qualifies for a spring only if it has **at least 2 mountain tiles**; an isolated single mountain
   tile never spawns a river.
3. Every qualifying cluster gets **exactly one spring attempt** — deterministically, the mountain tile with
   the highest seed-hash score in that cluster.

This is the density rule: nothing caps rivers per *island*, only per *mountain cluster*. An island with five
separate qualifying clusters can end up with five rivers; "don't overload the island" falls out of mountain
geography, not an arbitrary global cap. Also not a hard guarantee — see below.

## Routing (funnel-to-coast + meander)

Strict steepest-descent on a smooth, roughly radial depth field produces near-straight radial lines, which
doesn't read as a river. Instead, at each step from the current tile:

1. Candidates are same-island land neighbours, not yet visited by *this* river, whose depth is **not less
   than** the current tile's depth (never step back toward the mountain — this alone guarantees the walk
   terminates and can't loop, since depth never decreases and the tile set is finite).
2. Score each candidate as `depth + meanderWeight * seedHash(candidate)` (a deterministic per-tile noise
   term) and take the top-scoring one, tie-broken by coordinate for reproducibility.
3. Stop *before* stepping onto a tile once the current tile is already adjacent to non-island sea — that
   tile is the river's mouth.
4. If a tile has zero qualifying candidates before ever reaching the coast (a local depth pocket from two
   islands' overlapping influence, in principle), the walk stops there instead of looping — a dead end, not
   a bug.
5. Once a step already has an inflow direction (i.e. it's not the spring's own first step), a candidate that
   would turn 120° off "continuing straight ahead" is excluded before scoring. The tile art pack's bend
   asset is a single fixed curve, camera-rotated six ways, and rotation alone can only ever depict a
   straight continuation or a 60°-off-straight curve — never a sharp 120° one, in either handedness. Letting
   the walk take a 120° turn would produce a `Bend` tile no orientation could render correctly, so it's ruled
   out at generation time rather than rendered wrong. This never excludes "continue straight" or the direction
   back toward the previous tile (already excluded by the visited-tiles check).

Scoring against noise instead of always taking the strict argmax is what produces meander: the path wobbles
between the (now up to) 2-3 non-decreasing, non-sharp-turn neighbours available at most steps while still
making steady net progress to the coast, and naturally produces a mix of bend and straight tiles instead of
"mostly straight."

## Length filter

After tracing, a spring's path is discarded outright if it came out shorter than 2 tiles (dead end, or a
cluster already right at the coast). That cluster's one attempt is spent — no second attempt with a
different mountain tile in this pass.

## Collisions: merge two, drop the third — never reroute (lava islands only)

Each spring routes **independently**, with no awareness of other rivers' claimed tiles while walking — two
springs that happen to pass near each other without ever sharing a tile just render as two separate nearby
rivers, which is fine. Only *after* every spring has traced its full path is collision resolution applied,
processing paths in a deterministic priority order (by spring coordinate) and walking each one tile by tile:

- The first two paths to reach a given tile share it: that tile becomes a confluence (2 inflows, the Y
  asset), and **only the higher-priority path continues past it** — the lower-priority path's line ends at
  the confluence tile; it has "become" the surviving river from that point on, so nothing renders two
  diverging outflows from one Y tile.
- A third path reaching an already-full (2-inflow) tile stops there instead — its portion past that point is
  dropped, not just that one tile.
- If a path's surviving (possibly truncated-by-confluence) portion ends up shorter than 2 tiles as a result,
  it is dropped entirely, the same as a naturally-too-short river.

Deliberately not attempted: rerouting a path around a soon-to-collide tile to keep it independent. Two rivers
that are merely close but never share a tile stay separate on their own; forcing an artificial detour to avoid
a real convergence would read as two rivers running suspiciously parallel, which looks worse than an
occasional honest merge.

## Tile shape and orientation

Each surviving river tile's shape is derived from how many inflow directions it has and whether it has an
outflow, all expressed as the `TileOrientation` values from PR #25 (so this plugs directly into that PR's
`OrientationAt(coord, override)` hook):

| Inflows | Outflow | Shape | Notes |
|---|---|---|---|
| 0 | yes | Spring | the source tile of a path |
| 1 | no | Mouth | last tile before the coast |
| 1 | yes, opposite direction | Straight | flows through in one line |
| 1 | yes, any other direction | Bend | the direction change is what makes it a bend |
| 2 | yes | Confluence | the Y tile; the two inflow directions are the two rivers merging |

### Art pack orientation convention

The frontend picks one of the tile art pack's six `TileOrientation` files (`rivertile_{shape}_{E,NE,NW,W,SW,SE}_base.png`/`top`) per river tile (`riverOrientationOf` in `textures.ts`). Each file is the *same* physical asset, camera-rotated by 60° increments — not six independently-drawn pieces — but the filename index does **not** correspond to the screen edge of the same name. This was missed in an earlier pass at this doc (pixel-sampled the art in isolation, without checking the placement math), which produced a `bendOrientationOf` that still rendered every bend disconnected from its neighbours in the real client — caught only by comparing an actual in-game screenshot against what the fix was supposed to look like, not by any test. The corrected derivation below was pixel-sampled *against* `isoTopPoints`/`isoGridPosition` (`lib/hex/geometry.ts`) — the exact placement math `HexMapRenderer` uses — rather than against the art in isolation, and cross-checked by compositing real tiles end-to-end at their true relative screen positions before touching any code.

**The projection reflects.** `isoTopPoints(w, h)` returns six vertices in a fixed order; label the edge between vertex `i` and vertex `i+1` as polygon edge `i` (0..5). Computing `isoGridPosition`'s screen delta between a hex and each of its six axial neighbours (`neighbors()`'s direction order — `E`=0, `NE`=1, `NW`=2, `W`=3, `SW`=4, `SE`=5, matching `TILE_ORIENTATIONS`) and matching each delta's direction against the polygon's own edge-midpoint directions gives, for direction index `d`, its shared screen edge:

```
edge(d) = (3 - d) mod 6
```

Not `edge(d) = d`. E.g. direction `E` (0) shares polygon edge 3, not edge 0 — the isometric camera reflects the direction wheel across the projection, it doesn't just relabel it in place.

Pixel-sampling every `rivertile_*_base.png` against that corrected edge mapping (`is_blue` sampling along each of the six polygon edges, inset slightly toward the hex centre to avoid anti-aliasing) gives each family's *actual* rotation convention, expressed as which polygon edges filename index `D` touches:

- **Bend** and **Spring** share one convention: file `D` touches the edges *adjacent to* its own index, `D-1` and `D+1` (mod 6) — never edge `D` itself. `Spring`'s pond only has one outflow, so it touches just one of the two (`D-1`).
- **Straight**: file `D` touches `D+1` and `D+4` (mod 6) — an opposite pair, one edge-step rotated from the bend/spring convention. `Mouth` has no art of its own and can render with either this family or `Bend` — see below.

Converting touched edges back to directions via `edge(d)`'s own formula (it's self-inverse: `edge(edge(d)) = d`) gives, for each family, the set of directions a file numbered `D` actually renders:

- **Bend**/**Spring**: `{ (2-D) mod 6, (4-D) mod 6 }` (spring only ever needs the first).
- **Straight**: `{ (2-D) mod 6, (5-D) mod 6 }` — also an opposite pair, and note `D` and `D+3` always touch the *same* set (opposite-pair symmetry), so either end of a straight tile's flow can be solved the same way and still land on a valid (if not necessarily identical) file.

Solving each for the `D` a tile's actual direction(s) need:

- **Bend**: the tile's `(inDirections[0], outDirection)` pair is always 2 orientation-indices apart (see "Routing" above). Let `anchor` be whichever of the two the other is `+2` from (order-independent — the *pair* determines `anchor`, not which one is in vs out). The file to use is `D = (2 - anchor) mod 6`. See `bendOrientationOf` in `types.ts`.
- **Spring**: `D = (4 - outIndex) mod 6`. See `springOrientationOf`.
- **Straight**: `D = (2 - index) mod 6`, using whichever of `inDirections[0]`/`outDirection` is available (either gives a valid file for the same pair). See `straightOrientationOf`.
- **Mouth**: has no `outDirection` (it's the end of the walk) but still needs to flow visibly toward the sea. On green islands the generator guarantees the sea straight ahead of the inflow (a delta, see "Streams, springs, merging and late widening"); the rest of this bullet describes lava rivers, whose stop condition (`RiverGenerator.TracePath` breaks as soon as *any* neighbour is sea, regardless of angle) doesn't guarantee the sea sits opposite the inflow the way `Straight` assumes. A `RiverTile` carries no terrain, so the frontend looks the sea neighbour up itself — `WorldModel.seaFacingDirectionOf`, the first sea-terrain neighbour found, in `TILE_ORIENTATIONS` order — and `mouthOrientationOf` (`types.ts`) picks the family from the resulting angle: 3 apart (opposite) uses `Straight` via the rule above; 2 apart uses `Bend` via `bendOrientationOf(inDirection, seaDirection)`, the same as an ordinary mid-river turn; 1 apart (60°) now uses the `Bend60` hairpin family (`bend60OrientationOf`; before the stream PR it fell back to the inflow-opposite `Straight` file). (This was caught after the `Bend` fix shipped: a live screenshot showed a mouth tile visibly running into forest instead of the coast — island Jarlskar, seed `783131215`, tile `(-8,4)`, inflow `NE`, actual sea neighbour `SE` — a 60°, `Bend`-representable angle that the old inflow-opposite-only logic had no way to pick.)
- **Confluence** (`y_narrow`) — *superseded: the outflow edge below was corrected by the stream twins, see "Streams, springs, merging and late widening"; on an all-river tile the outflow cannot be measured*. Re-derived in a later pass, the same way as the other three. Pixel-sampling every `rivertile_y_narrow_*_base.png` found a consistent, rotation-stable pattern: file `D` touches a fixed opposite pair (edges `1+D` and `4+D`, a "trunk" running straight across the hex) plus a third edge (`5+D`, a "branch" joining the trunk right before it exits) — three touched edges, not a simple rotated pair or pair-adjacent-to-`D` the way Bend/Spring/Straight are. Converting through `edge(d) = (3-d) mod 6` gives `out = (5-D) mod 6` (the trunk's far, branch-adjacent end), `trunkIn = (2-D) mod 6`, `branchIn = (4-D) mod 6` — see `confluenceOrientationOf` in `types.ts`. Unlike an ordinary bend, a confluence's `(in1, in2, out)` angles aren't constrained to one fixed relative arrangement — two independently traced paths collide wherever they happen to (see "Collisions" above) — so most real confluences still don't match this one representable rotation; `confluenceOrientationOf` returns `null` for those, and `riverArtFor` falls back to the same untransformed `outDirection ?? inDirections[0]` as before, the same pattern `mouthOrientationOf` already uses for its own unrepresentable angle. Fully fixing every possible triple would still mean changing collision resolution itself, not just orientation selection.

"Opposite direction" means the inflow and outflow directions are 3 apart on the 6-direction wheel (`E`↔`W`,
`NE`↔`SW`, `NW`↔`SE`) — the geometric definition of "flows straight through this hex."

## Output shape

`GeneratedIsland` gains a `RiverTiles: IReadOnlyList<RiverTile>`, where

```csharp
public readonly record struct RiverTile(
    HexCoord Coord,
    RiverTileShape Shape,
    IReadOnlyList<TileOrientation> InDirections,
    TileOrientation? OutDirection);
```

Not wired through `GeneratedTile`/`TileResponse`/the frontend in this pass — see "why this can't be a pure
per-tile function" above. That wiring, plus the level-not-affecting-building-graphics bug and the missing
buildings from the rest of issue #24, are follow-ups.

## A river replaces the ground under it

A river tile sits on a hex whose seeded ground (grass, forest, sand, mountain) is still stored, but the river
replaces that ground: its art covers the whole hex, and the ground under it is only what the map would show
without the river. Every gameplay check on a river hex asks about the river (shape, width, variant), never about
the ground under it. The river buildings (Sawmill, Crop Mill, bridge) therefore accept every land ground
a river runs over (`RiverGround` in `BuildingCatalogue`: grass, forest, sand, mountain); the river gates them alone.

## Mountain shapes and spring-capable art

VanDooProject/3D_assets PR #36 split the single mountain render into four shapes — Cone, Table, Saddleback,
Corrie (`MountainShape` in the backend, mirrored in `worldGenerator.ts`'s `VARIANT_COUNTS.mountain = 4`) — and
added a `_spring` art cut (`hextile046_..._saddleback_spring`, `hextile047_..._corrie_spring`) for only two of
them: Cone and Table have no spring graphic at all.

`TerrainSampler.MountainShapeAt(coord)` is just `VariantAt(coord)` typed as the enum — the tile art pack has
no base/top split for mountains, so this, like grass/forest variants, is a seed-stable pure function of the
coordinate alone, independent of rivers.

Whether a given mountain hex *is* a spring is a whole-island question (see "why this can't be a pure per-tile
function" above) — `RiverTile.Shape == Spring` at that coordinate. `TerrainSampler.SpringMountainShapeAt(coord)`
(mirrored as `springMountainShapeAt` in `worldGenerator.ts`) answers a *different*, deliberately pure question:
if this coordinate turns out to be a spring, which of the two spring-capable shapes should it render as —
regardless of what `MountainShapeAt` would otherwise have picked. This is the same pattern `FishingHutOrientation`
already uses: a pure answer fed to an external override hook, not state threaded through generation. The
renderer is expected to call it only once it already knows (via the `RiverTile`) that a coordinate is a spring,
and to use its result — not `MountainShapeAt`'s — for that one tile's mountain family.

This intentionally does **not** restrict which mountain a river's spring lands on (`RiverGenerator.PickSpring`
is unchanged): a spring always renders with a spring-capable shape, even where `MountainShapeAt` would have
picked Cone or Table for that coordinate.

Update: the atlas now vendors all four `mountaintile_{cone,table,saddleback,corrie}` families (cone is just the
plain, unqualified `mountaintile` family) plus the two spring cuts, and `textures.ts`'s river rendering points
`RiverArtShape.spring` at `mountaintile_corrie_spring` (fixing the flat placeholder it used to render with) —
but that's a fixed choice, not `SpringMountainShapeAt`-driven variety between Corrie and Saddleback, and
ordinary (non-spring) mountain tiles still all render the single generic `mountaintile` family regardless of
`MountainShapeAt`. Wiring `KEY_FAMILY`/river rendering to actually consume `MountainShapeAt`/
`SpringMountainShapeAt` per-coordinate, so mountains read as a mix of all four shapes the way the generation
side already supports, remains the follow-up.

## Streams, springs, merging and late widening

Everything below applies to green islands; lava (wasted) rivers keep the older rules described above (one
spring per mountain cluster, independent walks, drop-on-collision, river width) and every lava tile is
`RiverWidth.River`. `RiverGenerator.cs` and `riverGenerator.ts` are byte-identical ports; the golden fixture
`src/shared/river-generation-golden.json` covers the smallest island that keeps rivers, a confluence, a bend60,
a widening straight, a stream confluence (smallwide Y), a river confluence, a stream-into-river confluence, a
widening right before a sea mouth and a lava stream.

### Data model

`RiverTile.Width`: `River` (0, what every stored tile before streams is), `Stream` (1: half width on every
edge), `Widen` (2: stream in, river out) and `RiverStream` (3: a confluence of one river and one stream
inflow, river out; wide-Y geometry only). Persisted as a sixth field of the `RiverTileListConverter` token
(older five-field rows parse as `River`), on the wire as `"width": "river" | "stream" | "widen" | "riverstream"`. A river
starts as a stream and widens once; what follows the widening tile is river.

### Drainage networks (green islands)

The first streams pass walked every spring down the island's radial depth field to its own nearest coast:
correct (no inland mouth, orientations verified) but tributaries hardly ever met a trunk (2 merges in 147
rivers, ~17 tiles long). Green islands now get a **drainage network** instead. Everything is in
`RiverGenerator.GenerateGreen` (`Drainage`, `TraceDrainage`, `SearchJunction`) and mirrored bit for bit in
`riverGenerator.ts`; all knobs are `WorldGenerationOptions` values (admin-tunable like the rest) and TS
constants of the same name.

1. **Outlets.** An island gets one river mouth for every 2 to 4 springs (springs / 3, at least one), so bigger islands get more mouths and most rivers still meet another before the sea. A river does not run along the coast: tiles next to the shore cost extra, and a river never runs beside another one except where it joins.
   `Kout = clamp(round(plannedSprings / SpringsPerOutlet), 1, MaxOutlets)` (3, 12), where `plannedSprings` is
   the same `K` step 3 uses (`RiverGenerator.PlannedSprings`). Before, `Kout` came from the land area
   (`landTiles / 2000`), which gave islands 2.5 outlets on average, so springs near the sea had to walk a long way
   along the shore to the next outlet. Candidates are
   coastal land tiles (touching sea) that have an interior neighbour to take flow from. Score = number of island
   tiles within hex radius 3 (bays score high, spits low) plus the `+59` hash. Farthest-point sampling: the
   first is the best score, each next maximises its distance to the outlets chosen (ties by score), stopping at
   `Kout` or when the best is closer than `MinOutletSpacing` (12, was 25: at 25 the count was not reached). A river ends on an outlet only **head-on**:
   the outlet is seeded only for arrivals whose direction has open sea (not island land, not bog water, see
   `Drainage.SeaAt`) straight ahead, so every sea mouth is a delta. A candidate no interior neighbour can reach
   head-on is not an outlet.
2. **Drainage field.** Dijkstra from all outlets over **(tile, arrival direction) states** of the island's
   interior tiles (an interior tile does not touch the sea; only outlets are coastal, but the interior tiles
   right behind the coast used to be the cheapest way along the island, so the field also pulls away from the
   shore). Entering tile `N` costs `1 + DrainageNoise * hash(+53) + ValleyNoise * valueNoise(+61,
   wavelength ValleyScale) + MountainCost` (if a mountain) `+ ShoreCost` (6) when `N` has a coastal neighbour
   (sea distance 2) or `ShoreCost * 0.5` when it is next to such a tile (sea distance 3): per-tile jitter plus a smooth valley field, so
   paths bend along coherent valleys instead of running ruler-straight, and go round ranges (`MountainCost`
   2) rather than across them. A turn costs `BendCost` (60 degrees, a Bend tile) or `SharpBendCost` (120
   degrees, Bend60); the 180 degree hairpin has no art and is not offered. The cheapest way on from a state is
   recomputed on demand by scanning the six outflows (`Drainage.BestOut`), which is exactly the value the
   Dijkstra stored, so no pointer array exists. The heap breaks ties on the state index, so both languages pop
   in the same order.
3. **Springs.** Candidates as before (range-edge mountain tiles of clusters of 2+, not touching the sea), now
   only those the field can drain. `K = clamp(round(landTiles / RiverTilesPerSpring), 1, MaxSpringsPerIsland)`
   (500, 24), farthest-point sampling with `MinSpringSpacing` 8; the first is the most inland candidate.
4. **Tracing and junctions.** Springs are processed longest drainage cost first (the longest becomes the
   trunk). A walk first runs `SearchJunction`: a Dijkstra over free interior tiles (turns priced, no hairpins)
   to an *approach* tile beside a plain one-inflow trunk tile, on a side its Y can be drawn from
   (`RiverConfluence.Classify`), priced as its own cost plus the trunk's remaining cost to its outlet. It joins
   when that total is at most the walk's own cost to an outlet plus `MergeSlack` (6) and the route itself costs
   at most `MergeReach` (20), so a tributary joins a nearby trunk unless that is much longer than running on
   alone. The route keeps clear of rivers: it may not enter a tile beside an earlier tile of the walk's own course (only the
   last two tiles may be touched, and only by the first route steps: the first tile touches the last one, a sharp bend the one
   before it) nor a tile beside an earlier river. The one exception is the final approach tile, which is beside the trunk it
   joins by definition, but it (and the spring) may touch only the trunk tile it joins and the trunk tiles right before and
   after it (a drawable Y needs that; the walk's own direct join onto a trunk tile is held to the same check); and the finished course (walk, route and the trunk tile after the join) must not touch itself more than two steps
   apart, else the route is rejected. So a junction never climbs back up alongside the trunk to reach a drawable Y. A junction into a river-width trunk (downstream of an earlier confluence) with the wide geometry
   gets `RiverStreamBonus` (3) off, because the river-stream Y needs no widening first.
   With no junction near, the walk follows the pointers; it never steps onto a tile beside its own earlier course (the next
   step may touch only the last two tiles, and a walk with no such step left is dropped) and never onto a tile beside an
   earlier river: with its next tile beside or onto one it searches again, and runs on alone when nothing is found. The walk's own pick of out-direction (`Drainage.CrowdedOut`, and `SteeredOut` when meandering) also pays
   `WalkCrowdingCost` (1) per earlier-river neighbour of the candidate tile (0 for an earlier river's own tile,
   which would be a join), so a river that runs on alone drifts off another one instead of running beside it;
   the static field, `BestOut` and the `naturalCost` the searches are priced on do not include it (higher values
   than about 2 made rivers wind labyrinths round a trunk: at 8, 48 antiparallel pairs per 1000 tiles);
   when its next tile is an earlier river's it joins if the Y is drawable, else searches, else searches once
   more without the slack (limit infinite, reach still `MergeReach`; right beside an earlier mouth the walk's own
   cost is about 0, so the slack-limited search would reject every junction upstream), else runs on
   alone (`SearchJunction` with `toMouth`: cheapest route to any free coastal tile, tiles beside earlier rivers
   never enter a tile beside an earlier river or beside the walk's own course, and a new mouth tile never has an earlier river beside it; reach `10 * MergeReach`, and the new mouth must be head-on too: sea straight
   ahead of the last step, and at least `MinMouthSpacing` (4) hexes from every existing sea mouth: every outlet
   of the drainage, used or not, and the last tile of every committed river that ends at the sea) and becomes a
   river of its own with a new mouth; if even that fails it is dropped and counted (`DroppedRivers`). Rivers
   spawned by bogs and valley streams trace through the same code with the committed rivers as claims, so the
   rule holds for them too.

   > A river never runs back beside itself or beside another river: apart from a sharp bend and the tile where it joins another river, no river tile touches another river tile further up or down the water's course.

   > Two river mouths are never close together: a river that can't join another one runs to its own mouth at least 4 hexes from every other mouth. Head-on coast is rarer than any coast, so the reach is 10x: at `3 * MergeReach`
   about 2% more rivers found none and were dropped.
5. Widths per "Width assignment" below.
6. **Mill space** is reported, not enforced: the preview statistics list the river-width Straight tiles (Crop
   Mill) per island with rivers (min and median), because the river buildings need River-width tiles.

A hex has exactly one way to draw a junction from each side, which is why a tributary on the "wrong" side of
a straight trunk cannot join it (no mirror of the narrow Y; the wide Y needs the trunk to bend 60 degrees):
the search looks along the trunk for a bend, and otherwise the tributary makes its own mouth.

Hash offsets used by the tracer on the island seed (`worldSeed + islandIndex * 104729`): `+41` spring
candidates, `+43` legacy meander, `+47` widening pick, `+53` per-tile drainage noise, `+59` outlet score, `+61`
valley noise, `+113` and `+127` the meander side and stretch lengths (see "Meanders and mountain entry").

Measured over seeds 1-8 at radius 1000 (`river-stats.ts`; "shore run" = a river with 6+ consecutive tiles at sea
distance 2 or less, "antiparallel" = adjacent tiles of different rivers, not linked by flow, with opposite
out-directions):

| | before | after |
|---|---|---|
| outlets per island with rivers | 2.5 | 3.0 |
| rivers with a shore run | 507 of 2 608 (19.4%) | 17 of 2 632 (0.6%) |
| antiparallel adjacent pairs (per 1000 river tiles) | 505 (6.7) | 313 (4.5) |
| merges per island | 5.4 | 5.0 |
| truncated + dropped (% of rivers) | 58 (2.2%) | 37 (1.4%) |
| median spring-to-end length (steps) | 31 | 27 |

The mouth spacing rule (`MinMouthSpacing` 4 plus the slack-free junction retry), same seeds:

| | before | after |
|---|---|---|
| sea-mouth pairs closer than 4 hexes | 180 | 0 |
| merges per island | 5.0 | 5.7 |
| truncated + dropped (% of rivers) | 37 (1.4%) | 35 (1.3%) |
| rivers with a shore run | 17 of 2 632 (0.6%) | 24 of 2 635 (0.9%) |
| antiparallel adjacent pairs (per 1000 river tiles) | 313 (4.5) | 607 (8.9) |
| parallel adjacent pairs (per 1000 river tiles) | 15.0 | 5.0 |

The rule "a river never runs back beside itself or beside another river" (hard: route and walk tiles may not touch the walk's own
earlier course or an earlier river, except at a junction), same seeds. Before it, 634 of the ~668 antiparallel pairs were a river
beside its own downstream course (junction routes climbing back up beside the trunk, and the run-alone route folding back along
the river; seed 1 had a 40 tile U-turn), only ~32 were two separate rivers:

| | before | after |
|---|---|---|
| antiparallel adjacent pairs (per 1000 river tiles) | 668 (9.8) | 6 (0.1) |
| parallel adjacent pairs (per 1000 river tiles) | 336 (4.9) | 142 (2.1) |
| rivers whose course touches itself more than 2 steps apart | 307 of 2 631 | 0 of 2 596 |
| rivers with a shore run | 29 of 2 631 (1.1%) | 29 of 2 596 (1.1%) |
| sea-mouth pairs closer than 4 hexes | 0 | 0 |
| merges per island | 5.7 | 5.2 |
| truncated + dropped (% of rivers) | 38 (1.4%) | 72 (2.7%) |
| valley streams carved / cut-off valleys | 1 of 2 | 1 of 2 |

Keeping new mouths and the walk's direct joins off other rivers (a new mouth tile may not have an earlier river beside it; the
walk's direct join and its spring pass the same "touch only the join" check as a junction route), same seeds:

| | before | after |
|---|---|---|
| antiparallel adjacent pairs (per 1000 river tiles) | 6 (0.1) | 9 (0.1) |
| parallel adjacent pairs (per 1000 river tiles) | 142 (2.1) | 170 (2.5) |
| rivers whose course touches itself more than 2 steps apart | 0 of 2 596 | 0 of 2 592 |
| rivers with a shore run | 29 of 2 596 (1.1%) | 29 of 2 592 (1.1%) |
| sea-mouth pairs closer than 4 hexes | 0 | 0 |
| merges per island | 5.2 | 5.1 |
| truncated + dropped (% of rivers) | 72 (2.7%) | 76 (2.9%) |
| valley streams carved / cut-off valleys | 1 of 2 | 1 of 2 |

Trying every exit target of a cut-off valley in order instead of only the nearest (generation version 1; seed 6 lost its valley
because the stream from the nearest exit boxed itself in between bogland and a river, the next exit carves), same seeds:

| | before | after |
|---|---|---|
| antiparallel adjacent pairs (per 1000 river tiles) | 9 (0.1) | 9 (0.1) |
| parallel adjacent pairs (per 1000 river tiles) | 170 (2.5) | 170 (2.5) |
| rivers whose course touches itself more than 2 steps apart | 0 of 2 592 | 0 of 2 593 |
| rivers with a shore run | 29 of 2 592 (1.1%) | 29 of 2 593 (1.1%) |
| sea-mouth pairs closer than 4 hexes | 0 | 0 |
| merges per island | 5.1 | 5.1 |
| truncated + dropped (% of rivers) | 76 (2.9%) | 76 (2.9%) |
| valley streams carved / cut-off valleys | 1 of 2 | 2 of 2 |

Acceptance (`scripts/worldgen-preview/river-stats.ts --seeds 1-8 --radius 1000`, and
`RiverStreamTests`): 0 inland mouths, under 3% of rivers with a shore run,
antiparallel pairs under 5.5 per 1000 river tiles, every confluence drawable, truncated + dropped under 5% of rivers, at
least one merge per island with 4+ rivers on average, hugging adjacencies under 3% of river tiles (river-width
Straight tiles per island are reported, not asserted), and no river course touching itself more than two steps apart
(`RiverStreamTests.A_river_never_runs_back_beside_its_own_course`).

### Meanders and mountain entry (green islands)

Cheapest-path tracing alone gives ruler-straight rivers (median spring-to-mouth sinuosity 1.07, path steps over hex
distance), and a mountain tile costs only `MountainCost` 2 over an average step of about 4.75, so a river that had left
its range often climbed into a second one (29% of spring walks on seeds 1-8). Two changes, both mirrored in
`riverGenerator.ts`:

1. **Mountain-entry cost.** `Drainage.Edge[tile * 6 + dir]` is `MountainEntryCost` (15) when the tile is not a
   mountain and its neighbour in `dir` is one, else 0. It is added wherever a step from a tile to a neighbour is
   priced: the backward Dijkstra (water flows `t -> node`, so `Edge[t * 6 + outDir]`), `BestOut`, the steered choice
   below and all three step sums of `SearchJunction`. Leaving a range stays cheap; only entering one costs.
2. **Arcs (meander steering).** The walk from a spring (`TraceDrainage`, every caller on green islands: springs,
   bog-spawned rivers, valley streams) no longer always takes `BestOut`'s direction. It keeps a `side` (+1 or -1,
   from `Hash2(spring, seed + 113)`) and cuts the run into stretches of `MeanderMinStretch`..`MeanderMaxStretch`
   (8..16) steps, each length drawn from `Hash2(spring.Q + stretch * 7, spring.R, seed + 127)`. Once past the spring, in
   the middle half of a stretch (`at >= len * 0.25 && at < len * 0.75`) the target is the natural direction turned
   by `side`; otherwise the natural direction. At the end of a stretch `side` flips, so the river arcs left then
   right. `Drainage.SteeredOut` picks the out-direction minimising the usual step price plus `steer`: 0 for the
   target, `MeanderSteer * 0.5` (8) for 60 degrees off it, else `MeanderSteer` (16); tiles already on the walk are
   skipped, the lowest direction wins ties, and with nothing left the natural direction is used. Everything else
   (junction searches, claims, merging, the `naturalCost` the searches are priced on) stays on the unsteered
   `BestOut`. 120 degree turns stay cheap (`SharpBendCost` 1): the art has Bend60 tiles for them.
   **Safety retry:** a steered walk that is dropped or shorter than `MinRiverLength` is traced again unsteered
   (`TraceDrainage` calls an inner walk with a `steer` flag; the `onPath` cleanup in its `finally` leaves the state clean).
   `MeanderSteer` 0 turns steering off.

Parameters (`WorldGenerationOptions`, TS constants of the same name in upper snake case): `MeanderSteer` 16,
`MeanderMinStretch` 8, `MeanderMaxStretch` 16, `MountainEntryCost` 15. Lava (wasted) islands do not use the drainage tracer and are
unchanged (their river tiles for seeds 1-20 are byte-identical before and after).

Measured over seeds 1-8 (`RiverStreamTests`, spring walks down the finished tiles):

| | before | after | on chain mountains, groves and the denser bogs | bound |
|---|---|---|---|---|
| median sinuosity | 1.07 | 1.32 | 1.28 | >= 1.2 |
| spring walks re-entering mountains after leaving them | 29% | 11.3% | 9.5% (241 of 2 550) | < 15% |
| truncated + dropped rivers | 2.4% | 2.4% | 4.4% | < 5% |

The last column is the green-island terrain PR (chain mountains and grove forests, 1 500 land tiles per bog site, and the bog gap fill that was removed later), measured on
2026-11-02 with `river-stats.ts --seeds 1-8 --radius 1000` against `origin/main` before it (482 islands in both):

| | main | head |
|---|---|---|
| islands with rivers | 320 | 300 |
| springs / river paths | 2 801 / 2 765 | 2 681 / 2 650 |
| rivers per island with rivers | 8.6 | 8.8 |
| outlets per island | 2.6 | 2.5 |
| merges per island / islands with 4+ rivers | 4.9 / 188 | 5.4 / 186 |
| truncated / dropped (% of rivers) | 27 / 38 (2.4%) | 101 / 15 (4.4%) |
| median spring-to-end length (steps) | 35 | 24 |
| river-tile shares: river / widened / stream | 30.0% / 2.0% / 68.1% | 58.8% / 2.2% / 39.0% |
| parallel adjacent pairs per 1 000 river tiles | 15.0 | 16.7 |
| inland mouths as `river-stats.ts` counts them | 271 | 1 079 |

The terrain change alone already gives 300 islands with rivers and 2 650 paths (the bog changes leave them as they are). The "inland mouths"
that `river-stats.ts` counts (a river end that is not beside the sea) follow the number of bogs: 271 with 302 bogs on main, 1 079 with 1 635
on head. They are paths that end at a bog creek, not broken mouths: `bog-stats.ts`, which leaves out the ends that run into a bog, counts 0
on both. Spring-to-end lengths shrink and the river share of the tiles grows in step. The share of truncated and dropped rivers is close
to its 5% bound.

### Width assignment

After tracing, the tiles form a forest flowing to the mouths. In topological order (springs first):

1. Every tile is a stream at first.
2. A confluence whose two inflows both arrive as streams is `Widen` (the smallwide Y); everything below is
   river.
3. A stream branch reaching a river branch at a confluence with the wide-Y geometry (inflows at `o+2` and
   `o+4`) needs no widening: the tile is `RiverStream`, drawn with `rivertile_riverstream_ywide` (see below).
   Otherwise (narrow geometry), and at a sea mouth, the branch that must arrive at river width **widens on a Straight tile**: with `L` the length of that stream run (spring to the
   tile before the requirement), one Straight tile with index `>= ceil(L/2)` (and `>= 1`, never the spring) is
   chosen uniformly by the `+47` hash of the requirement tile. Never in the first half. That tile is `Widen`,
   everything below it up to the requirement is river.
4. If the second half has no Straight tile: at a confluence the stream branch is **truncated** (dropped up to
   where it would join; the confluence carries on as a plain river tile); at a sea mouth the widening falls back
   to the Straight tile nearest the mouth upstream (`TryWidenNearest`, index `>= 1`, so it may sit in the first
   half; the mouth tile itself never widens); a mouth run with no Straight tile at all drops its whole river.
   `RiverStats` counts both; the tests assert < 5% of rivers.
5. A green-island sea mouth is always river width with a single inflow and the sea straight ahead of it, so it
   renders as `rivertile_delta` (below). `RiverStreamTests` and the golden suites assert it on both sides.

The variant roll (`TerrainSampler.RiverVariantAt`) applies to stream tiles too (meander and loop families;
a stream has no gravel-bar island, so an `island` roll draws plain), and never to `Widen` tiles. The river
buildings (Sawmill, Crop Mill, and the planned Hammer Forge) need **River**-width tiles: their art is river
width. `BuildingCatalogue` shape gating is unchanged, but `SettlementService.RiverShapeAtAsync` reports a
shape only for `River` tiles, and the frontend (`riverBuildingAllowedHere`, `riverBuildingArtFor`) does the same.

### Art conventions of the stream set

Pixel-measured exactly like the river families above (water width along each polygon edge of every `*_base`
frame, against `edge(d) = (3 - d) mod 6`; stream width is half the river's on the same edge):

| Family | File `D` touches | Ends |
|---|---|---|
| `rivertile_small_bend180` (+ `_meander`) | `D+1`, `D+4` | stream, same as `rivertile` (river) |
| `rivertile_small_bend120` (+ `_meander`) | `D-1`, `D+1` | same as `rivertile_bend` |
| `rivertile_small_bend60` (+ `_loop`) | `D`, `D+1` | same as `rivertile_bend60` |
| `rivertile_smallwide_bend180_island` | `D+1`, `D+4` | **stream at `D+1`**, river at `D+4` |
| `rivertile_smallwide_y_narrow` | `1+D`, `4+D`, `5+D` | **river at `1+D`**, streams at `4+D`, `5+D` |
| `rivertile_smallwide_ywide` | `1+D`, `3+D`, `5+D` | **river at `1+D`**, streams at `3+D`, `5+D` |
| `rivertile_delta` | `D+1`, `D+4` | river in at `D+1`, **sea at `D+4`** |
| `rivertile_riverstream_ywide` (**not yet in the atlas**) | `1+D`, `3+D`, `5+D` (the ywide edge set) | two river arms, one stream arm; symmetric, so the stream may join from either side |

So the stream families take the river families' orientation helpers unchanged. For the asymmetric ones the
file for a tile whose upstream flow arrives from direction `i` is `D = (2 - i) mod 6`
(`widenStraightOrientationOf`, `deltaOrientationOf`; the far end is the river / sea).

**The Y's outflow.** On an all-river Y tile every touched edge has the same width, so an earlier pass could
not tell which edge is the outflow and assumed the narrow Y's outflow was edge `4+D`. The stream twins settle
it: the river edge is `1+D`, i.e. outflow `o = (2 - D) mod 6`, the two tributaries at `o+2` and `o+3` (narrow:
60 degrees apart, "two tributaries running nearly parallel", matching the asset docs' `E`, `SE` streams and `W`
river) or at `o+2` and `o+4` (wide: 120 degrees each way). `confluenceOrientationOf` /
`confluenceWideOrientationOf` now use that for the river Y as well, so both widths share one predicate
(`confluenceKind`, C# `RiverConfluence.Classify`), checked on both sides against
`src/shared/confluence-representability.json` (12 of the 90 `(out, inflow pair)` rows are drawable; the mirror
image of the narrow Y has no art).

**Mouths** now also render the hairpin: a sea neighbour adjacent to the inflow direction uses `bend60` (the
old "1 apart falls back to straight" note above is obsolete). `mouthSeaDirection` picks among several sea
neighbours the one straight ahead, then a 60-degree turn, then the hairpin, which is the same "sea opposite the
inflow" test the generator uses to end a green-island river (a lava mouth may still need the bend and hairpin).

**Stream into river: `rivertile_smallwide_bend120_tributary`** (bg_assets_hextile `edba233`). The `ywide` geometry
with two river arms and one stream arm: a stream joins a river from either side, the river bending 60 degrees at
the junction (river at `s+2` and `s+4` for a stream arriving from `s`). The generator produces it as
`RiverWidth.RiverStream` (wire `"riverstream"`, classified by `RiverConfluence.Classify(inA, aIsRiver, inB,
bIsRiver, out)` as `RiverStreamWide`) and stores the **stream inflow first** in `InDirections`, so the renderer
knows which arm is the stream. Pixel-measured against `isoTopPoints`: file D carries the stream on polygon edge
`D+3` and the river on `D+1`/`D+5`, so with `edge(d) = (3-d) mod 6` the file for a stream arriving from `s` is
`D = (6 - s) mod 6` (`tributaryOrientationOf`, tested for all six directions in `types.test.ts`).

The spring art (`mountaintile_corrie_spring`, `_saddleback_spring`) hands over at stream width already.

### Valley streams (green islands)

Land armies cannot cross mountains or wide rivers, and a stream is walkable at a flat cost whatever lies under it
(the movement rules previewed in `scripts/worldgen-preview/`, "The pathing preview"). A valley closed in by mountains
alone is then cut off, and no ship or bridge can reach it. Decided: **every mountain-enclosed valley of at least
`ValleyMinHexes` (100) hexes gets a stream that starts inside it and runs out through the mountains**; smaller
valleys stay lost. `RiverGenerator.Valleys.cs` (`CarveValleyStreams`) and `carveValleyStreams` in `riverGenerator.ts`
are byte-identical ports; the pass runs per island in the generator's own island order, after the island's rivers and
bogs are final (including the width pass) and before giants, camps and start positions.

1. **Walkable regions.** Flood-fill the island's walkable land: land that is not mountain (bog moss included), plus every
   river tile that is not wide. A tile is **wide** when at least two of its arms are river width (`IsWideRiver`, the
   twin of the preview's `isWideRiverTile`: an in-arm is river width when the upstream tile flows out as river, a lake or
   creek upstream feeds a river tile at river width; the out-arm, and a mouth's sea side, when the tile itself does). Sea
   and lakes are not walkable. Regions are found in (q, r) order; the largest is the main region.
2. **Candidates.** A non-main region of at least 100 hexes whose every non-walkable border hex is a mountain: no sea,
   lake or wide river on its border. Carved largest first, then by lowest (q, r) of the region. Each candidate is looked
   up again when its turn comes: one an earlier stream already connected is counted (`ValleysJoined`) and left alone.
3. **The path.** Over mountain hexes only, from a valley hex to the nearest reachable hex (the main region, which by then
   includes every valley connected before): shortest first, then the lowest target (q, r), then the lowest start (q, r);
   the path itself follows the lowest direction index at every step, so no hash-set order is involved (a forward layer
   search, run until it is exhausted, lists every target with its length, a backward one from the target the way in).
   The targets are tried in that order (fewest mountain hexes, then target (q, r)); when a stream from one does not fit
   (points 4 and 5), the next target is tried, and the first that fits is carved. The target is plain land (off the
   bogland, not on the coast) or a plain one-inflow river tile (never a spring, mouth, confluence, wide tile or a tile a
   bog creek feeds or takes) at which `RiverConfluence` can draw the Y. A mountain hex on the path has no river beside it,
   except the last, which has exactly one - its target - and a start hex has none.
4. **The stream.** Into a river: the path becomes a tributary (`merged`, like any trace that ends on a trunk). Onto plain
   land: the drainage tracer carries on from the target (`TraceDrainage` with the arrival direction, on a drainage that
   blocks the bogland, the new hexes and their neighbours) to a river, a lake or the sea. The spring is the valley hex and
   flows towards the mountains.
5. **Skipped (and counted) when it does not fit:** the trace fails (`ValleySkippedTrace`); the layout is wrong
   (`ValleySkippedLayout`: a hex twice, on the bogland, a run beside itself - a sharp bend (a Bend60 tile), where a hex touches the one two steps on, is fine - or beside a river it does not drain into -
   adjacent tiles must reach the same mouth, the preview's "parallel runs" measure); the width pass drops or changes
   what it should keep (`ValleySkippedWidths`: every old river tile and the whole stream must survive, so no truncated
   branch); it breaks a map rule (`ValleySkippedRules`: `BogRules` R1-R12 may not get worse); or it cuts land off
   (`ValleySkippedCutsOff`: the valley must be reachable and no still-walkable hex that was reachable may stop being so, which
   a stream widening to river at a new confluence can do to the land beside it). With no path at all
   there is `ValleySkippedNoPath`. These checks decide per target: the valley is skipped, and left as it was, only when no
   target fits, and it is then counted once, under the reason its best (first) target failed.

Measured on seeds 1-8 at radius 1000 (`pathing-cutoff.ts`): 14 mountain-only valleys of 100+ hexes (and none other
qualifies, wide-river valleys are excluded by the decision), 12 carved, 2 skipped (one trace without a drawable
junction, one that would have widened the trunk it joins and cut a bank off); cut-off land 8,190 hexes (0.92 % of
walkable) before, 6,300 (0.71 %) after. Every carve there ran from the valley over 1-3 mountain hexes to plain land and on
by the drainage tracer. `RiverStats.ValleyCandidates`, `ValleyStreams`, `ValleyStreamsIntoRivers`, `ValleysJoined` and the
`ValleySkipped*` counters report it (the preview prints them). Tests: `ValleyStreamTests` / `valleyStreams.test.ts` on a
hand-built island (a ring of mountains round a 127 hex valley gets exactly one stream out that ends in the sea; one
meeting a river on the far side joins it; a 99 hex valley is left alone; a wide river on the border makes it no candidate;
determinism) and the `green_island_valley_stream` scenario of the shared golden fixture.

### Rivers on generation version 2 (green islands)

On a version-2 green island (`GenerationVersion >= 2`) the peak plan (`PeakPlan`: spring slots, gorges, every mountain hex)
shapes the drainage; version 1 is untouched (`RiverGenerator.PeakRules`, `riverGenerator.ts` `PeakRules`):

- **Springs** come from the plan's spring slots (the slots whose cell is a tile of the island, ordered by (q, r)) instead of
  the range-edge candidates. `PickSprings` (K, spacing, farthest-point sampling, the +41 hash) runs on them unchanged.
- **Mountains are closed to water**: every mountain hex except the gorge cells is blocked in every drainage built for the island
  (the main one and the bog through-river and spawn ones), as the bog ring is: water never flows into it. `MountainCost` and
  `MountainEntryCost` therefore never apply. Closed ranges cut an island into basins, so the main drainage gives every basin an
  outlet (`outletPerBasin`), as the spawn drainage does.
- **A spring cell** is a blocked tile the river starts on: its only way out is its slot edge (its own neighbour entries
  are cut down to that edge), and the tile is a `Spring` with that out direction.
- **A gorge cell** is not blocked, but water arriving across one gorge edge leaves by the other, and enters only across a
  gorge edge (`Drainage.AllowedOut`, consulted in the field, `BestOut`/`CrowdedOut`/`SteeredOut` and the junction search); a
  tributary never joins on a gorge tile. A gorge hex costs `GorgeCost` (2.5) more.
- **What a course touches** is measured over the island as it lies (`Drainage.Adjacent`), not over the flow graph: a spring
  tile touches all six neighbours (not just its slot edge) and a closed mountain still counts as a neighbour. So the walk's
  own-course rule ("a river never runs back beside its own course"), the junction search's, `ClaimedAround`, `Crowding` and
  `TouchesOnlyJoin` all see the spring tile and an earlier river's spring.
- **Keeping off the ranges**: an interior tile beside a closed mountain costs `RangeSideCost` (10) more, and a widening goes
  below the stream run's last tile beside a range when the run's second half has a Straight tile there (else the usual
  second half). River-width water beside a range closes the land between them to walkers (mountains and wide rivers are
  impassable): on seeds 1-8 at radius 1000 every walkable hex cut off on version 2 was closed in by a river-width tile beside a
  mountain.
- **No coast runs**: a course never runs `ShoreRunLimit` (6) tiles in a row within two hexes of the sea (over the island,
  any terrain), followed on down the trunk it joins. `PickSprings` passes over a slot whose plain cheapest way to its outlet
  (`Drainage.ShoreRun`) has such a run, so another slot gets the river; a traced course that still has one is not taken
  (the steered walk falls back to the plain one, and a plain one with a run is dropped). Closed ranges a hex or two in from
  the coast otherwise leave strips where the only way on runs along the sea.
- **Valley streams**: the candidates are counted (`ValleyCandidates`) but nothing is carved; the peak rule's pass guarantee
  leaves none.
- **Spring looks**: `Result.SpringLooks` / `RiversAndBogs.springLooks` map every spring tile that starts a river in the output
  to its slot (its look); `GeneratedIsland.PeakSprings` / `WorldModel.getPeakSpring` carry it to the peak renderer.

Cross-language parity: `src/shared/river-generation-v2-golden.json` (`RiverGenerationV2GoldenTests`,
`riverGenerator.v2.golden.test.ts`), default preset (the compact preset switches the bog guarantee's `BogReach` off, which the
frontend has no switch for).

### Rivers and bogs on generation version 3 (green islands)

Version 3 keeps version 2's terrain and peak mountains and replaces how rivers and bogs are made (`V3Water`, twin `v3Water.ts`). They are
not stored: the server computes an island's water on its first request, keeps it in memory and sends it in the island payload. The
TypeScript twin gives the same output and is used in demo mode.

- **Bogs first, spread over the island**: bog sites are placed before any river, farthest from each other, at least 10 hexes apart and
  at least 3 hexes from the beach. Each is a lake of 3–6 hexes in an irregular ring of moss.
- **Springs**: one per 170 land hexes, only on the peak plan's spring slots, leaving by the slot edge, at least 6 hexes apart, the most
  inland first.
- **One pass, upstream first**: springs and lakes are taken in order of their distance from the sea, highest first. Each is routed once,
  by path cost, to a free lake inlet, a join with an existing river, or a new mouth. A lake inlet counts cheaper and a new mouth dearer,
  so rivers merge and pass through lakes.
- **About one delta per 2–4 springs**: a river ends in the sea with at most 4 springs above it. Only the last way out of a basin closed
  in by mountains may take more.
- **Through lakes**: a lake that receives a river drains from its own outlet, which is held from its first inlet on. A river enters a
  lake only while the lake can still drain. Inlets and outlets are straight creeks through the moss, padded with moss where the bog is
  thin.
- **No straight rivers**: each route is the cheapest path, then straight runs are bent one or two hexes sideways in alternating 60°
  turns.
- **Off the coast and the bog edge**: rivers keep off the beach, the bog edge and other rivers, unless they join one.
- **Mountains**: closed to water except gorges, which a river crosses straight.
- **Widths**: a spring starts as a stream. It widens on the first straight tile at 30% of its run (spring to where it joins, enters a bog
  or reaches the sea) that is not a gorge, not beside a mountain, and has no gorge below it, so it stays a stream through a mountain
  pass. Only where no tile qualifies, the fallbacks apply: a stream widens on the straight tile before a bog creek, two streams meeting
  widen at the confluence, and a stream that reaches the sea on its own widens on the straight tile nearest its mouth. Below a widening
  or a creek, water is river width.
- **Lakes**: still lakes (no river), sinks (a river ends in the lake) and spring lakes (a river starts at the lake) are kept, so R8 of
  the bog rules doesn't apply to them.

### Mountain ranges and forest patches (terrain)

Green islands: `terrainAt`/`TerrainAt` ask `mountainAt`/`MountainAt`, which dispatches on the world's mountain generation
version (see [world generation rules](./world-generation-rules.md#generation-version-and-mountain-style)).
Version 1, the only one so far, makes a hex mountain when `mountainV1At`/`MountainV1At` says so (depth at most 0.8): a chain
along the island's spine (`spineAt`: arc length `s`, signed distance `d`, half-width `w` in the coast-warped island
space), with passes where a 1D width profile drops, a rough rim, a second parallel chain on islands wider than 26 and
tapered spur arms off the massifs. Every other hex is forest when the grove field (`groveForestAt`: round groves on a
jittered 9.5 hex grid, blended with a warped noise) beats 0.43, else grass. Both use only `+ - * /` and `sqrt` (no
trigonometry) and the seed salts 601..633, so the C# and TypeScript twins agree bit for bit. Wasted terrain keeps the
plain `mountainThreshold`/`mountainRockiness`/`forestRockiness` noise rule.

## Bigger islands, more rivers

Rivers only exist on islands with a qualifying (2+ tile) mountain cluster (see "Spring placement" above; green islands now place several springs per island, see the streams section), so
bigger islands mean more inland area for mountains, and therefore more islands with rivers, without any change
to the river algorithm itself. Islands have grown twice: the original circles (2.4-5.6 hexes) were doubled,
then reshaped; with island shape v3 (below) a typical island is ~150 hexes across (5k-15k tiles), so nearly
every island of the default world has several rivers. The default `WorldGenerationOptions.Radius` is 4000
(raised from 90; it may be raised to 5000, see `WorldGenerationOptions.MaxRadius`).

## Island shape v3: spine, width and fractal coast

Every island is a *bent spine of vertices with a width each* plus a few satellite islets, measured against a
warped, noisy distance field. `TerrainSampler.IslandShapeAt` builds a cell's shape (cached per cell),
`TerrainSampler.IslandDepthAt`/`WastedDepthAt` measure a hex against the islands around it, and
`worldGenerator.ts` mirrors both bit for bit (`islandShapeAt`, `closestIsland`). Only `+ - * /`,
`Math.Sqrt`, `Math.Floor` and comparisons are used - no `Math.Hypot`, trigonometry or `pow` - in a fixed
evaluation order, so .NET and JS agree on every double; `src/shared/island-shape-golden.json` (generated by
`scripts/regen-goldens/island-shape-golden.ts` from the TypeScript) is asserted exactly by
`IslandShapeGoldenTests` and `islandShape.golden.test.ts`.

Islands sit on a grid of `IslandCellSize` cells (default 150; 260 before the island-density change, see
[`world-generation-rules.md`](./world-generation-rules.md#island-density)) in odd-q offset space. Per cell, all seed-hashed
off the cell's own coordinates:

1. **Presence**: `hash < IslandChance` (default 0.8).
2. **Size class**: A (small, `hash < IslandSmallShare` = 0.3), C (large, `hash > 1 - IslandLargeShare` = 0.07)
   or B. Widths scale by 0.55 / 1 / 1.6. Roughly: B ~150 hexes across (5k-15k tiles), A ~80 (1.5k-7k), C ~250
   (15k-40k). A large island clears the eight cells around it; of two neighbouring large ones the higher
   `+307` roll wins and the loser is demoted to B. (Evaluated exactly like the frontend: a large cell demoted
   by one large neighbour and then meeting another is suppressed, which is a quirk kept for parity.)
3. **Centre**: the cell centre plus a jitter of +-0.275 cells (`+11`, `+13`).
4. **Width** `IslandMinWidth..IslandMaxWidth` (21-40) times the class scale; **segment count**
   `IslandMinSegments..IslandMaxSegments` (5-9); **elongation** `IslandMinElongation..IslandMaxElongation`
   (5-8 half-widths of total spine length).
5. **Spine**: a random direction, then per step a rotation by `tan(half angle)` `t` (rational rotation
   `((1-t^2)/(1+t^2), 2t/(1+t^2))`, no trig): the island's bend `IslandMinBend..IslandMaxBend` (0.12-0.35,
   random sign) times a per-step wobble `0.5..1.5`. Crescents and Cs come from the bend; the spine is centred
   on the island centre. Per-vertex width is the tapered width (tips `1 - 0.5 f^2`) times a `0.6..1` jitter.
6. **Islets**: up to 5 discs, 0.3-0.7 of a vertex's width in radius, 1.6-3.2 widths off a random vertex.
7. **Reach clamp**: the farthest land can get from the centre (`spine offset + width * noise factor`, islets
   included) must fit `IslandMaxReach` (305); a bigger island is scaled down uniformly (never cut).
   `IslandShape.ClampFactor` records it. A hex scans `ScanSpan` rings of cells around its own - the fewest
   with `(span + 0.5 - 0.55/2) * cellSize >= IslandMaxReach + warps` (2, a 5x5 block, at 150-hex cells) - so
   the clamp is also what keeps an island inside the block that scans it. A legacy world (`IslandMaxReach` 0)
   keeps the old one-ring budget `(1.5 - 0.55/2) * cellSize - warps` and a 3x3 scan.
8. **World edge**: if the hex distance of the rounded centre plus `1.42 * (reach + warps)` exceeds the world
   radius the cell holds **no island**. An island is never clipped by the edge; it is not generated. This makes
   the pure terrain function depend on the world radius, which is why the radius travels with the generation
   constants (`WorldGenerationResponse.WorldRadius`).
9. **Min gap**: the island is not generated either if its nominal coast (spine segments as capsules at the
   wider of their two vertex widths, islets as discs; no noise) comes within `IslandMinGap` (24) hexes of the
   nominal coast of a neighbour **candidate** (steps 1-7, ignoring the edge and this rule) that outranks it:
   larger class first, then the higher `+307` roll. Segment distance is the minimum of the four
   point-to-segment distances, or 0 when the segments cross (sign test). Cells up to `GapSpan` rings away are
   checked, the last ring whose centres can still be within `2 * IslandMaxReach + IslandMinGap` (4 at the
   defaults). `IslandMinGap` 0 (legacy worlds) switches the rule off.

A hex only measures the islands its cell's scan block holds whose land box overlaps that cell (cached per cell,
`TerrainSampler.IslandsNear` / `islandsNear`; same answer as measuring the whole block, since an island cannot make
a hex outside its box land), and a cell with none skips the warp below entirely - which is why sampling the
denser 5x5 scan is cheaper per hex than the old 3x3 one was (2.5 s against 6.2 s for the preview tool's seed-1
window). A hex that does have islands near first gets a **two-octave domain warp** (amplitude `IslandCoastWarp` = 9.5 / wavelength
`IslandCoastWarpScale` = 42, plus a fixed 3.8 / 11.4 octave) for fjords, bays and headlands, then its depth into
each island in reach is the minimum over spine segments of `distance / interpolated width` (islets:
`distance / radius`), plus **three octaves of shoreline noise** (`IslandCoastNoise` = 1.0 at wavelength
`IslandCoastNoiseScale` = 49, then 0.7x at /2.5 and 0.45x at /6.25). Land is depth <= 1; the beach is
`BeachThreshold` (0.9), mountains need depth < `MountainThreshold` and rockiness above `MountainRockiness`
(unchanged rules). Wasted islands use the same shape under their own seed offset (`+1000003`), with
`IslandChance * 0.1` and never on a green island's cell.

### Cell-based generation

`WorldGenerator.Generate` never samples the sea. It enumerates the cells whose island survives the edge rule,
scans each island's tight land-possible box at stride 2 (even column, even row) for land, and flood-fills every
landmass it finds once (a global visited set, so touching islands are one landmass). Landmasses are ordered by
their lowest (Q, R) tile for stable island indices; those under `MinimumIslandTiles` are dropped; rivers, giants
and start positions are computed per island in parallel (results land in per-island slots, so ordering is
deterministic). Reference timings on a 4-core sandbox (seed 11): radius 1000 ~2 s (32 islands, 150k land hexes),
radius 4000 ~45 s (762 landmasses, 2.75M land hexes) before the island-density change; at the denser
default, ~34 s against ~22 s for the legacy settings in the same run (1462 landmasses, 5.0M land hexes). Only a landmass narrower than the stride in both
directions could slip between scan samples; `IslandGenerationTests` compares the result with a brute-force scan
of every hex.

### Guardrails in `WorldGenerationOptions.Validate()`

Range checks on every knob (cell size 16-4096, chance in (0, 1], width 2-200, segments 1-24, elongation 0-20,
bend 0-1, warp 0-60 / scale 2-400, noise 0-3 / scale 2-400, shares >= 0 and summing to at most 1, radius
1-5000, each min <= max), plus:

- **Warp fold-safety**: `1.5 * (warp / warpScale + warp2 / warpScale2) < 1`, covering both warp octaves -
  otherwise the warp could fold the sample space onto itself and detach slivers of land.
- **Room for the warps**: the reach budget (`IslandMaxReach`, or on a legacy world
  `(1.5 - 0.275) * cellSize - (warp + warp2)`) must be positive.
- **Bounded scan**: `ScanSpan` must be at most 3 (a 7x7 block), so a small cell size cannot make every hex scan
  dozens of cells; `IslandMaxReach` is 0-2000 and `IslandMinGap` 0-400.

There is no reach-budget rejection any more: the clamp shrinks a too-big island instead.

### Admin-tunable

`IslandCellSize`, `IslandChance`, `IslandMaxReach`, `IslandMinGap`, `IslandMin/MaxWidth`, `IslandMin/MaxSegments`, `IslandMin/MaxElongation`,
`IslandMin/MaxBend`, `IslandCoastWarp`/`Scale`, `IslandCoastNoise`/`Scale`, `IslandSmallShare`,
`IslandLargeShare`, plus the beach/mountain thresholds and rockiness and `GenerationVersion`, are persisted per world (`WorldEntity`
columns), sent to the client in `WorldGenerationResponse` and overridable in the admin reseed form and lab.
`GenerationVersion` (1 = the mountain rule above; the only version this build accepts) defaults to
`GenerationVersions.NewWorldDefault` / `GENERATION_VERSION_NEW_WORLD_DEFAULT` for a new world; the migration set every
existing world to 1. It changes only through a reseed. `MountainStyle` (`singleTile` | `peak`, art only) is a world
setting, not a generation knob: the admin world settings change it without a reseed, and `WorldResponse` carries it.
Everything else (taper, width scales, second warp octave, octave weights, islet parameters, class scales,
jitter 0.55) is a code constant mirrored on both sides (`IslandShapeConstants` / `ISLAND_SHAPE`).
`WorldGenerationOptions.Compact` (and `COMPACT_GENERATION` in TS) is the same shape at test/dev scale.

### Hash-offset registry

Every random draw hashes `(cellCol, cellRow, seed + offset)`; a fixed offset picks an independent noise stream.
Two draws sharing an offset would correlate, so add new ones from the unused numbers. In use (`seed` is the
world seed, or `seed + 1000003` for wasted islands):

| Offset | Purpose |
|---|---|
| `+0` (bare `seed`) | whether a cell holds an island (`IslandChance`) |
| `+11`, `+13` | island centre jitter, column / row |
| `+17` | island width |
| `+19` | segment count |
| `+23`, `+47` | spine start direction x / y |
| `+53`, `+71` | coarse coast warp, column / row axis (`ValueNoise.Sample`) |
| `+59` | spine bend (sign and size) |
| `+61` | spine elongation |
| `+83`, `+89` | fine coast warp, column / row axis (`ValueNoise.Sample`) |
| `+97`, `+101`, `+103` | shoreline noise octaves 1-3 (`ValueNoise.Sample`) |
| `+200 + k` (`k` = 0..23) | per-vertex width jitter |
| `+300` | islet count |
| `+301` | size class (A/B/C) |
| `+307` | tie-break between neighbouring large islands |
| `+310 + i` .. `+350 + i` (`i` = 0..4) | islet vertex, direction x / y (`+320`, `+330`), distance (`+340`), radius (`+350`) |
| `+400 + k` (`k` = 1..23) | per-step bend wobble |

Other per-hex properties keep their own offsets (`+2` rockiness, `+29` orientation, `+31` variant, `+37`
spring shape, `+41` soil, `+67` river variant); `+201`..`+223` and `+400`.. overlap none of them because those
draws use the hex coordinates, not the cell's. A new cell-hashed parameter should avoid `200-223`, `300-359`
and `400-423`.

The green-island mountain rules hash hex coordinates on the world seed too: version 1 (`TerrainSampler`, see "Mountain ranges and
forest patches") uses the odd offsets `+601`..`+633`; version 2, the peak rule (`scripts/mountain-gen-v2/peak_rule.py`,
`PeakRule.cs`, `peakRule.ts`), the odd offsets `+701`..`+725` (as `Hash2Int`, the roll in [0, 100000)):

| Offset | Peak rule draw |
|---|---|
| `+701` | order of a range's core candidates |
| `+703`, `+705` | core piece and core rotation tried first |
| `+707` | arm length (pieces) |
| `+709`, `+711` | an arm opening with a summit, and its size |
| `+713` | summit size on a main way |
| `+715` | piece score jitter (keyed on hex, piece and rotation) |
| `+717`, `+719`, `+721` | foothill chance, kind and rotation |
| `+723` | order of a piece's spring looks |
| `+725` | a shoulder hex drawn as table or corrie |

`+791` is taken by the camps (`CampGenerator`).
