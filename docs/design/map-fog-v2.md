# Fog v2 — design notes (pre-implementation)

Follow-up to the fog v2 planning discussion. This doc captures decisions and
open findings from Phase 0 before any code lands. See
[`map-fog-rendering.md`](./map-fog-rendering.md) for why v1 looks the way it
does — several of its constants (`FOG_MARGIN_HEXES`, `FOG_VISIBLE_MARGIN_HEXES`,
`FOG_VISIBLE_RADIUS_BONUS_HEXES`) survive as generator inputs in v2.

**Terminology note.** "Border" is overloaded in this codebase — §5 below
means *realm borders* (political ownership polygons, `borderLayer`). Where
this doc talks about the edge of the fog/vision mask itself (where visible
turns to fogged), it says **fog boundary** or **vision edge**, never
"border," to keep the two concepts apart.

## 1. Layer semantics — confirmed

- **Dark tier** (out-of-sight; a *desaturation*, not a near-black overlay —
  §2.10) = explored, but no realm presence / troops there *right now* —
  "you've been here, can't see it now." The ground is still readable, drained
  of colour and a little dimmer.
- **White mist** (`FOG_UNEXPLORED`, near-white) = never scouted at all.

The roles match the original design — no inversion needed. Confirmed before baking ramp/color logic into the backend
generator, since flipping it later means redoing both the C# and TS ramp
implementations.

**The two tiers are nested, not adjacent.** Ground that was never scouted is
also, necessarily, not in sight right now — "never been there" implies "can't
see it now." So `unknown ⊆ outOfSight` as sets: **wherever white mist
applies, the dark tier applies too.** The mask's own two channels already encode
it that way — R (unknown) is measured past the *explored* ring, G
(out-of-sight) past the *line-of-sight* ring, and the explored ring is
always the outer of the two (`WorldModel.exploredRadius` is
`borderRadius + FOG_SCOUT_RING`, `visibleHexes` only `borderRadius + 1`) —
so any texel with R > 0 has G already saturated.

A settlement whose Longhouse is destroyed contributes no centre vision source at all (`FogVisionRadii.ToVisionSource` is
null, the same `Settlement.LonghouseDisc` decision as its claim): no explored and no visible ring around its centre.
Chained towers and armies still add their own sources; ground explored before stays in the persisted explored area.

That invariant is what makes the layer stack in §4 correct as a plain stack:

- **The dark tier is a full underlay.** Everything outside current line of
  sight is desaturated, all the way out to the edge of the world. Its ramp
  saturating four hexes past the visible ring and then staying
  saturated forever is the intended behaviour, not an unbounded-tint bug —
  it is exactly "the whole world except what I can see".
- **The mist quad simply covers it up** wherever the mist is opaque. The
  dark band you actually see is therefore the window where the mist above
  has not gone fully opaque yet — its width is set by where the mist ramp
  turns over (`UNKNOWN_EDGE` in `FogField.ts`), not by anything in the
  G channel.

Two consequences worth stating so they aren't "fixed" later by someone
reading only one tier's code:

- Masking the dark tier by the mist (`outOfSight * (1 - unknown)`), or
  bounding it to the explored ring, is **wrong** — it deletes the underlay
  the stack depends on and leaves the mist's own transition band sitting on
  bare terrain.
- §2.4's fragment pseudocode composites the two tiers in one expression
  instead (`rgb = mix(SCOUTED, UNEXPLORED, unknown)`,
  `alpha = max(unknown, outOfSight * SCOUTED_ALPHA)`), which is a *different*
  result from stacking two premultiplied quads: the mix keeps more terrain
  readable through the transition band, the stack is darker there. §4's
  split (needed so troop markers can sit between the tiers: the dark tier is
  a filter on everything under `markerLayer`, the mist a quad over it) means
  the shipped renderer is the stack. Deliberate — noted here because the
  two are easy to mistake for each other.

### 1a. Guild shared vision

While you are in a guild, you share vision with every member of that guild in the same world:

- **Live sight:** every member's settlements, connected towers and marching armies count as your own vision sources.
- **Memory:** every member's stored explored ground counts as explored for you.
- Everything that depends on vision uses this shared view: the fog mask, rival settlements and buildings (§1h) and
  foreign troops (§1g).
- What you see only through guildmates is not saved into your own explored history. When you leave the guild (or are
  kicked, or it disbands), you are left with your own sight and your own memory.

Guilds live server-side (`GuildEntity`, `GuildService`, `GuildRules`, `Bjarnoy.Api/Endpoints/GuildEndpoints.cs`).
`ExploredAreaService` resolves the members and is the one place the union is built; every fog-gated read goes through it.

Consequences for the plan:

- `FogMaskService`'s query changes from "settlements where `ownerId == playerId`"
  to "settlements where `ownerId` is a member of `player`'s guild."
- The version hash must invalidate when **any** guild member's settlement
  changes (founded, leveled, lost), not just the requesting player's own —
  a materially bigger fan-in than a single-player cache key.
- Leaving/joining a guild must force a mask refetch (bump `fogVersion` in
  the store) even though the player's own settlements didn't change.

**Option B — per-player cache, cheap merge (not built yet: the per-chunk cache keyed by the sources and history in reach covers the guild union today).** A guild-wide BFS re-run on every single member's
level-up is wasteful — the expensive step (the distance transform) doesn't
need to redo for every member just because one of them changed. Instead:

1. **Per-player static buffer, cached individually.** Each player's own
   settlement-derived distance values (not yet ramped/PNG-encoded), keyed by
   `(playerId, sorted [settlementId, q, r, level])`. Invalidates only when
   *that player's own* settlements change — small, rare, cheap.
2. **Guild-facing mask = elementwise max-merge of its members' cached
   buffers**, then ramped/encoded once. Computed per chunk (§3), not over
   the whole world — `O(chunkWidth × chunkHeight × guildSize)`, a few
   thousand ops even at a large guild size — trivial next to re-running
   the BFS. Cache this composite too, keyed by
   `(guildId, sorted memberVersions)`, so repeat requests still hit cache —
   but on a cache miss (any one member changed), only the merge reruns, not
   the transform.
3. A player with no guild skips the merge step entirely — their "guild
   mask" is just their own per-player buffer, ramped directly.

### 1b. Static-layer caching (B) + live-layer isolation (C) compose

B answers "how is the *static*, settlement-derived layer cached cheaply
across a guild." C (below) answers "how do we stop the *live*, army-derived
layer from invalidating that cache." Together: the static mask stays
cheap and rarely invalidates (B), while the thing that changes every frame
never touches the cache at all (C). Doing only B still re-bakes a texture
on every army step; doing only C still over-invalidates the static layer
on every member's settlement change. Both are needed.

### 1c. Option C — live layer, never cached, composited in the shader

**Implemented.** `fogShader.ts`'s `uArmyVisionSources`/`uArmyVisionCount`/
`uArmyHexSize`/`uArmyRamp` uniforms, uploaded every tick by `HexMapRenderer` from
its own already-computed live army render positions (`resolveArmyPoint`,
reused as-is), composited as a `min()` of the troop's own ramps with the
mask's ramp values — never written into `uMask`/`uMaskPrev`, exactly as designed below. The uniforms are `uArmyVisionSources` (x, y), `uArmyVisionRadii` (one radius in hexes per source), `uArmyVisionCount`,
`uArmyHexSize` and `uArmyRamp`; the ramp offsets and margins are relative to each source's own radius. Vision is a
per-unit-type stat (`UnitDefinition.VisionRadius`, in rings): Thrall 3; Spearman, Shieldman, Axeman, Bowman, Skirmisher, Berserker,
Provisioner and Settler 2; Catapult and Ram 1; Karve 6; Longship 4. Faster units see a little more (scouts), stronger
ones less. An army or fleet sees as far as the highest value among the unit types actually in it (count above zero),
plus the Ravens' rings of its home settlement (additive). The backend computes this once
(`FogVisionRadii.ArmyVisionRadius`) and uses it for the live disc, the persisted walked-ground reveal and
`ArmyResponse.visionRadius`. The client draws that field as is and computes nothing itself.

**Edge shaping.** The troop writes its own pair of ramps in the mask's own
units (0 at the troop, 1 far away, one per channel) and takes the `min()`
with the mask's R/G before `edgeBand`/`tierAlpha` run, so the edge noise,
softness and wisps act on it exactly as on the village's edge. Distance is
hex-euclidean (world offset divided by a per-axis hex size, matching
`demoFogMask.ts`'s `ringDistance`/`hexEuclideanDistance`), so the clearing is
a flat ellipse on screen like the village's, not a world-unit circle. The
ramps are narrower than the village's 14/4 margins, so the edge is the
village look at a smaller scale: with R the army vision radius, the black
(out-of-sight) ramp starts at R−0.25 and fades over 4 hexes, the white
(unknown) ramp starts at R+0.75 and fades over 6 hexes
(`ARMY_FOG_*_OFFSET`/`_MARGIN` in `FogMaskLayer.ts`). The black margin is the
mask's dark margin (`OUT_OF_SIGHT_RAMP_MARGIN_HEXES`, `fogRamp.ts`): the shader's
dark edge window is in ramp units of it, so the two must match. With R=2 the
dark tier fades in over 2.05–3.45 hexes, the white over 2.99–4.10, and wisps
reach about 7.55 at most (the outer reach only ever shrinks, §2.10).

Live army-granted vision — the rest of this section is the original design.

Checked: nothing in `WorldModel.ts` currently derives visibility from army
position — `explored`/`visibleHexes` are purely settlement-derived. But
army-granted vision (see troops seeing what they're standing near) is a
natural next feature, and there's already a live-position channel for it
("Waypoint arrows + live troop movement visualization"). If it lands inside
the *same* mask/cache as settlements, it's a correctness trap: a busy guild
with several armies in transit would bust the cached mask on every movement
tick, defeating the ETag/304 scheme entirely — the opposite problem from
§1a's guild fan-in, and worse, because movement ticks far more often than
settlement level-ups.

**Keep it out of the cached texture entirely.** Ship live army positions as
a small uniform array (`vec3[] armyVisionSources`, a handful of entries —
current armies in transit, well within any reasonable uniform array size),
updated per-frame like the camera or wind-drift uniforms, and composited
**in the fragment shader** against the static cached mask — a few cheap
distance checks per fragment, same cost class as the noise warp
(sub-0.1&nbsp;ms). This is the same principle as §2.4's wind-drift uniform
(a uniform update, not a mask regen) applied to a second
input: merging is only cheap when it happens per-fragment at render time,
not by re-baking a texture, so movement never touches the cache at all.
Army position itself needs no new backend computation — it's computed
client-side today via continuous interpolation
(`lerpPoint`/`routeProgressAt` in `armyProgress.ts`, plus a `resyncFrom`
easing transition on re-sync), which vision reuses directly.

### 1d. Why PNG, not JSON, for the static mask

Only the *static* layer is ever image-encoded, and only on a real cache
miss (§1b) — not per request, never per frame. Worth confirming PNG is
actually cheaper than the obvious alternative (a JSON array of distance
values) rather than assuming it:

- **Wire size.** A dense per-texel field (~30K values for a typical world)
  as JSON numbers costs several bytes per value even for small integers.
  PNG's filter+DEFLATE crushes the mask's large uniform runs (most of a
  world is either fully-explored or fully-unknown) to a few KB. A raw
  octet-stream + gzip fallback (already noted as an alternative in the
  original plan) compresses similarly without needing an image codec
  dependency, and is also far smaller than JSON.
- **Decode cost.** `JSON.parse` over tens of thousands of numbers runs on
  the main thread and is slower than PNG decode via `createImageBitmap`,
  which the browser does off the main thread.
- **Encode cost.** PNG-encoding a ~120×242 image that's mostly uniform is
  low-single-digit milliseconds with a reasonable encoder — and this only
  runs on a cache miss, which §1b's memoization already keeps rare.

JSON would only win if the mask were sparse (a short list of "these hexes
changed"), which it isn't — it's a dense field over the whole world, so an
image/binary format beats a text format on every axis here.

**Keep the vision source as a continuous float — do not snap it.** The
renderer already computes army position this way every frame
(`lerpPoint`/`routeProgressAt` in `armyProgress.ts`, plus a `resyncFrom`
easing transition), specifically to avoid visible jumps; reusing that
float position for vision is free and snapping it would reintroduce
exactly the popping the interpolation exists to prevent — the vision edge
would jump hex-to-hex as an army crosses a boundary instead of sliding.

This doesn't conflict with hex-granular consumers (`isExplored(q, r)`,
`isPastTerrainCull`) needing a boolean per hex — that's a question of
**query granularity**, not source granularity. Those consumers evaluate
the *same continuous distance formula* at the hex's center point rather
than requiring the army's position itself to be discretized. The source
stays float and smooth; only the answer, when a hex-shaped answer is
asked for, is hex-shaped.

### 1e. Persisted explored history — third input, adopted

**Implemented, per chunk.** `PersistedExploredBitset` (pure bit-packing,
`Bjarnoy.Domain.World`) + `PlayerExploredChunkEntity` (`Bjarnoy.Infrastructure`,
table `player_explored_chunks`) + `ExploredAreaService` OR-ing in each
settlement's explored ring, each tower's, and each in-transit army's
walked-over ground (§1c's radius, but only ever *appended*, never the live
per-frame bonus itself) on every fog-chunks request, saved back only for the
chunks that actually grew. The guildmates' sources and live discs are merged
in on every read (`RealmSight.For` for each member's sources and live discs: the visible sight and the explored
ground of the group), but the persisted set is the requesting player's own
history.

- **Key and layout.** One row per touched 64 x 64-texel chunk, primary key
  `(WorldId, OwnerId, ChunkU, ChunkV)`; the grid is `FogChunkLayout`
  (`ChunkU = floor(u / 64)`, `ChunkV = floor(v / 64)` on the §2.1 texel grid,
  anchored at texel (0, 0) so a chunk address does not depend on the world's
  radius). A chunk's bitset is a fixed 512 bytes (one bit per texel, hex
  texels only ever set), indexed by `FogChunkLayout.LocalIndex`.
- **Compression: the full-chunk flag.** A chunk whose every one of its 2048
  hex texels is explored is promoted to `IsFull = true` and its `Bits` are
  dropped (`null`); merging into a full chunk is a no-op. A chunk nobody has
  touched has no row at all. Storage therefore scales with the ground a player
  has explored — a player with ~2000 explored hexes holds a handful of rows,
  a few KB — not with the world's radius (the whole-world bitset it replaces
  was 8003 x 16003 bits, 16 MB per player at radius 4000). A chunk that
  straddles the world edge can never be complete unless the rings happen to
  cover the sea beyond it; those few chunks just keep their bitset.
- **No whole-world iteration.** `WorldBounds` is closed form
  (`u in [-R, R]`, `v = 2r + q in [-2R, 2R]`, padded by the interpolation
  texel). Merge groups only the *current discs'* hexes by chunk and reads/writes
  just those rows. The fog gates on other realms' settlements and buildings
  (`GET /settlements/{id}/view`, `GET /worlds/{id}/settlements`) ask
  `ExploredAreaService.ExploredAmongAsync` per candidate hex — current discs
  first, then only the stored chunks the remaining candidates fall in; no set
  of the explored world is ever materialised.
- **Migration.** `ChunkPlayerExplored` (both providers) drops the old
  `player_explored` table instead of converting it: old worlds' fog history is
  not worth a data migration. A player keeps everything their settlements,
  towers and armies currently cover (re-merged into chunks on the next fog
  request); only ground scouted by things that no longer exist is forgotten.

An external review of this doc caught a real gap: §1 defines black fog as
*history* ("you've been here, can't see it now"), but Option B's cache key
— `(playerId, sorted [settlementId, q, r, level])` — is a pure function of
**current** settlements. A pure function of current state has no memory.
Checked against v1: `WorldModel.explored` (`WorldModel.ts:104`) is a `Set`
that is only ever `.add`-ed (`:270`, `:435`) — monotonic, accumulated
client-side, never shrinks. §1a/§1b silently replaced that accumulator
with a stateless projection.

The sharper version of the same gap: §1c puts army vision entirely in the
shader, never written back to the cached mask. So ground an army marches
across reverts to "never scouted" the instant the army moves on — which
defeats the entire point of scouting with troops.

**Resolved: the scouting/explored mask is saved per player and extended
when troops move through new territory.** This is a genuine third input
alongside B and C, not an extension of either:

- **Storage.** A persisted, per-player, per-chunk explored bitset —
  one bit per texel (§2.1's doubled-row layout — a texel is a doubled-row
  cell, not one-per-hex, see §2.1),
  OR-ed into over time, never cleared by a settlement leveling or an army
  moving on. A real table/blob, not a derived value: `PlayerExploredEntity`
  or similar, keyed `(playerId, worldId, chunkCoord) → byte[]`.
- **Growth.** Every hex an army walks counts as explored, together with
  its vision radius around each hex of the route. This holds whether or
  not anyone was watching: a server restart or a closed browser leaves no
  gap. The persisted set is filled from the army's route and the clock
  (all hexes reached so far on the current leg, and each finished leg
  when it ends), not from the live position at the moment of a fog read.
  Settlement founding/leveling still OR-in the current `exploredRadius`
  ring the same way it always has.
- **Composition.** The static mask a player/guild sees is now: persisted
  explored history (this section) **OR** current settlement rings
  (Option B) **OR** current live-army radius (Option C, still shader-only
  and never persisted — army vision is a real-time bonus, not itself a
  memory; the *ground it reveals* becomes memory only once the walked hex
  is OR-ed into the persisted set above). "Currently in sight" (the
  visible/not-fogged distinction, vs. merely explored/dark-fogged) still
  reads from B+C as before — this section only changes what counts as
  "explored at all" (white mist vs. black fog), not what counts as
  "currently visible" (black fog vs. no fog).
- **Caching consequence.** The persisted layer is append-only, so it
  doesn't need version-hash invalidation the way B's settlement-derived
  buffer does — a write is just "OR this hex's bit in," and the cached
  guild/player mask for an affected chunk is bumped the same way any
  other write to that chunk invalidates it (§3's per-chunk cache). It
  does **not** get resurrected by ownership loss, guild-leave, or any of
  §1a's "lost" cases — history is per-player and sticky by design; only a
  player's own OR-ed hexes are theirs, so a guild-leave still correctly
  drops the *other* members' contributions (their settlement rings, their
  walked hexes) from what gets merged for that player going forward,
  without touching what that player personally OR-ed into their own
  record.

**Trail fringe.** Explored history has no hard edge. Every unexplored hex
within 6.75 hexes (euclidean) of explored ground gets the troop's own ramp
in R: `trailRamp = round(255 * clamp((d - 0.75) / 6, 0, 1))` (offset 0.75,
margin 6, `d` = distance to the nearest explored hex), and the baked value
is `min(sourceRamp, trailRamp)`. A stored army trail therefore reads as the
same soft path as the troop's live clearing. Constants:
`FogMaskGenerator.TrailFringeOffsetHexes` / `TrailFringeMarginHexes`, equal to
the frontend's `ARMY_FOG_WHITE_OFFSET` / `ARMY_FOG_WHITE_MARGIN`. The reach
(8 steps) stays inside the one-chunk history ring of §3.

### 1f. What fog is protecting — current state, not terrain shape

The same review flagged that `GET /api/v1/worlds/{id}/tiles` has no
`RequireAuthorization` and serves terrain shape/orientation freely
(`TileResponse(Q, R, Terrain, IsCoastalWater, Orientation, Variant)` —
`WorldContracts.cs:126`, verified: no ownership, building, or troop field
on it at all). That's fine, not a leak: island *shapes* being visible is
intentional — most likely to support a landing/getting-started experience
that shows the world before a player commits to founding — and fog was
never meant to hide geography. What fog is actually for is hiding
**current state**: whose settlement is where, what's built, where troops
are — the things that change and that knowing gives a real gameplay
advantage. `/tiles` not being gated is consistent with that scope, not a
bug in it.

Consequence for this design: the fog mask endpoint itself (§3) must still
be properly authenticated and player/guild-scoped — that was always the
plan and doesn't change — but it doesn't need to defend terrain geometry,
only the settlement/army-derived signal layered on top of it.

**Found while checking this: the landing page is exactly the leak §1f
warns about, today, in scope for this doc.** `unclaimedStartPositions()`
(`stores/world.ts:269`) calls `this.model.listSettlements()` — the
*entire* world's settlement list — purely to compute which start plots
are free, and that list (`SettlementSummary(Id, Name, OwnerName, Q, R,
LonghouseLevel, IslandId)`, `SettlementContracts.cs:236`) hands over
every established player's real name, position, and level, before that
player has even logged in, with no auth gate. This isn't a hypothetical
future risk — it's the current landing-page implementation.

**Fix: a dedicated, minimal landing/founding-availability endpoint that
returns only availability, never who or what.** `GET
/api/v1/worlds/{worldId}/start-positions` (or similar), response shape
along the lines of `{ islandId, availablePositions: [{q, r}] }[]` — no
`OwnerName`, no `LonghouseLevel`, no established player's `Q`/`R`. The
server computes the same filtering `unclaimedStartPositions()` does
client-side today (spacing check against existing settlements per
island), but returns only the yes/no result per start position, not the
settlement data that filtering was derived from. This replaces the
client-side computation entirely — the landing page stops fetching
`listSettlements()` at all.

**Also folds in beginners' protection, currently unimplemented.** An
island should only appear available if it has no settlements at all, or
only settlements still within a beginner-protection window after
founding (a new concept — needs a `ProtectionEndsAt` or similar on
`SettlementEntity`, set at founding time). The same endpoint is the
natural place to apply that filter: an island whose only settlements are
past protection simply doesn't appear in the response, with no
distinction exposed between "occupied by an established player" and
"never available" — the landing page never needs to tell those apart, it
only needs "here is where you can click." This is the first concrete
consumer of "current state" in the codebase that fog v2's security
framing (start of this section) needs to hold for, so it belongs in this
doc rather than deferred as unrelated cleanup.

One separate, pre-existing question this doc still does **not** resolve
and treats as out of scope: whether the settlement-listing endpoints
*other* callers use (world map view, guild rosters, etc., for an
authenticated player who has already founded) are properly scoped. That's
an existing-endpoint audit; the landing-page fix above is scoped narrowly
to the one genuinely pre-authentication, current-state-exposing path. (Since resolved for rival settlements: see §1h.)

### 1h. Rival settlements: fog gate

A rival settlement is delivered as soon as you can see any of it through the fog: its Longhouse centre or one of its
standing buildings lies where your fog is not fully opaque, or such ground lies inside the claim disc of its Longhouse or of
one of its towers. A building is only sent when its own hex lies in that area; a Longhouse or tower is sent as soon as any
hex of its claim disc does, wherever it stands itself. A building under construction is shown as a construction site
(level 0) when its hex lies in that area. The realm border is drawn from the full discs of the Longhouse and
every tower sent, without the chain rule, and clipped by fog. "Not fully opaque" reaches 11.2 hexes (straight-line
distance) past the explored ring of each of your settlements and towers and 5.55 hexes past the vision of each of your
marching armies. Stored explored ground gets the same 5.55 hexes as a marching army's vision, because the fog fades out
from it the same way (the mask bakes that fringe around it). The label rule stays: on the Longhouse when its
hex is explored, otherwise on the nearest visible hex of the realm.

### 1g. Foreign troops

Troops of other players (and camp beasts) marching inside your sight are shown on the map in their owner's colour, as
a flag or ship. Sight is your settlements' and towers' visible rings and the vision of your own marching armies. You see
only a short stretch of their route ahead of them, inside your sight (+1 hex): the marker moves along it, but the route
itself is not drawn, and you see neither the stretch behind them nor their mission or target. You do see their units:
hovering the marker (desktop) or tapping it (phone) shows the exact unit stacks, as for your own armies. Troops standing at
home or as a guest garrison are not shown. An army without a home is drawn in its owner's realm colour.

## 2. Rendering mechanics — inlined (closes the "original plan" gap)

Everything in §1 and §3 onward repeatedly cited "the original plan" for
the mask's coordinate space, channel layout, and shader design — that
material only ever existed in chat, never in this repo. Inlined here so
the doc is self-contained and ticket-able.

### 2.1 Mask coordinate space

`isoGridPosition` (`src/frontend/src/lib/hex/geometry.ts`) places hex
`(col, row)` in odd-q offset space at `x = col * 0.75 * TILE_W`,
`y = row * TILE_H + (col & 1 ? TILE_H/2 : 0)`. A naive `(col, row)`
texture needs a per-column half-row shift in the shader, which breaks
bilinear filtering across column boundaries. Instead, use a **doubled-row
staggered space**: `u = col`, `v = 2*row + (col & 1)`. This is an exact
affine world→texel map, no branching:

- every real hex lands on an integer texel where `(u + v)` is even
- the interleaved `(u + v)`-odd texels sit exactly between four hexes —
  the generator fills them with the average of their four diagonal hex
  neighbours, so hardware bilinear filtering interpolates correctly
- cost: 2× texels vs. hex count, still trivial
- **texel/hex mapping, resolved**: one texel per doubled-row cell, real
  hexes on even-parity cells, the odd-parity interpolation-fill cells in
  between — not one texel per hex. Every size estimate in this doc (the
  ~121×242 texel default-world box, chunk-count arithmetic in §3) already
  uses this doubled convention.

### 2.2 Mask format

RGBA8, one texel = one doubled-row cell:

| Channel | Contents |
|---|---|
| R | `unknown` ramp — `0` fully explored → `255` fully unknown |
| G | `outOfSight` ramp — `0` currently visible → `255` fully out of sight |
| B | baked smooth "lump": deterministic value noise of the texel's own position (about 2 hexes at 60% plus about 1 hex at 40%), `0..255`. Hex and interpolation texels alike, computed from `(u, v)` and never averaged. The shader pushes the edge in or out by it (§2.10). Not a per-hex hash: `FogMaskGenerator.TexelLump` (C#) and `fogLump.ts` (TS) are the same maths, pinned by one golden table of texels in both test suites |
| A | reserved (future third vision tier, e.g. ally-shared) |

Both R and G are baked as continuous *ramps* (not booleans) in the
generator: R over `UnknownMarginHexes` (14), G over `OutOfSightMarginHexes`
(4; it was 2 before the Desaturate look, which needs room for the edge
displacement). The mask version (`FogMaskGenerator.Version`, 3) is part of the chunk ETag, so
cached masks re-bake whenever the output changes. Baking the ramp, not a
boolean, is what keeps the shader free of distance math or jitter
constants — see §2.4.

### 2.3 Backend generator

A multi-source BFS/chamfer distance transform over the hex grid from each
vision-source's ring boundary — O(hexes), not O(hexes × sources). For the
default world (~15K real hexes) this is sub-millisecond. Pure function:
`(sources: [(q, r, exploredRadius, visibleRadius)], persistedExplored:
bitset) → distance buffer`, so it can be unit-tested with fixed golden
fixtures shared between the C# generator and the demo-mode TS port (§1a's
duplication concern).

### 2.4 Client shader

One Pixi v8 `Mesh` + custom `Shader` per fog tier (§4's two-quad design),
screen-space, sampling the stitched mask texture (§3). Uniforms:
`uCamera`, `uViewport`, `uWorldToMask` (the §2.1 affine, scale+offset),
`uColors` (the `FOG_UNEXPLORED`/`FOG_SCOUTED` RGB + scouted alpha),
`uWarp` (amplitude in hexes, two noise octave scales), `uTime`, `uWind`,
`uArmyVisionSources[]` (§1c's live layer), `uMaskBlend` + `uMaskPrev`
(the reveal cross-fade, below).

Fragment shader, roughly:

```
screen -> world     (inverse of camera.ts's worldToScreen)
world  -> maskUV     (uWorldToMask, affine, no branching)
warp = (noise(maskUV*s1 + uTime*uWind) - 0.5) * uWarp.x
     + (noise(maskUV*s2 - uTime*uWind*0.6) - 0.5) * uWarp.x * 0.4
m = texture(uMask, maskUV + warp)
liveVision = max over uArmyVisionSources of
             smoothstep(radius, radius - falloff, distance(worldPos, source.xy))
unknown    = smoothstep(0, 1, m.r)
outOfSight = max(smoothstep(0, 1, m.g), 0) * (1 - liveVision)
rgb   = mix(SCOUTED_RGB, UNEXPLORED_RGB, unknown)
alpha = max(unknown, outOfSight * SCOUTED_ALPHA)
out   = vec4(rgb * alpha, alpha)   // premultiplied
```

The UV warp is what replaces every per-hex jitter constant in v1
(`FOG_DIST_JITTER_HEXES`, `FOG_CULL_JITTER_HEXES`,
`FOG_VISIBLE_JITTER_HEXES`, the blob jitter/overlap family) — because it
displaces *where a continuous ramp is sampled from* rather than jittering
a per-hex threshold comparison, it cannot push a value past its own
ramp's endpoints, which structurally rules out the v1 bug class where a
jitter larger than its ramp bled black fog into the player's own realm
(`map-fog-rendering.md` problem 6a).

### 2.5 Half-res render pass — mandatory, not a CI-only shortcut

`map-fog-rendering.md` documents a real, reproducible hazard: a per-frame
`BlurFilter` on software-rendered headless Chromium stalled the main
thread badly enough to time out `page.mouse.move` in CI. Per `CLAUDE.md`,
the render path must not branch on "is this a software renderer" — so the
fix has to help everyone, unconditionally: render the fog pass into a
`RenderTexture` at half resolution and upsample with a plain sprite,
always, the same trade `FOG_BLOB_CACHE_SCALE` already makes in v1 for the
same reason (fog is low-frequency; there's nothing to lose visually). No
sizing measurement exists yet for the *shader* pass specifically — that's
a real, open gap — the pass needs its own perf measurement on
software-rendered CI before Phase 4 ships, not deferred as a "measure it
later" — but the mechanism itself is settled: unconditional, not
test-gated.

**Measured, and it does not pay — superseded.** The section above reasons
from v1's `BlurFilter` incident and assumes the v2 shader pass is expensive
for the same reason. It isn't. Measured on software-rendered headless
Chromium at 1280x800, on the settlement view:

| | median frame |
|---|---|
| both fog quads | 381 ms |
| both quads, shader replaced by one texture sample (`showRawMask`) | 361 ms |
| one quad instead of two | 318 ms |
| both quads hidden | 260 ms |

So each full-viewport quad costs ~60 ms of *compositing*, while the entire
fragment-shader body — two multi-octave fbm evaluations and all the edge
maths — accounts for ~20 ms across both. The pass is fill/blend bound, not
ALU bound.

Half-res was implemented against those numbers and made things very slightly
*worse* (374 ms → 378 ms): rasterising at quarter the pixels saves a
fraction of the 20 ms, and the upscale blit that replaces it is itself a
full-viewport composite costing about what the direct draw cost. It was
reverted rather than kept as machinery that loses.

What did work, on the same measurements:

- **Skipping the noise where its window is shut** (`edgeBand == 0`, i.e.
  every pixel of solid mist and of clear ground). Most of a frame.
- **Deriving the terrain cull radius** from where the mist is provably
  opaque instead of from a generous margin. The radius is squared in the hex
  count, so this was worth ~30 ms a frame on its own — more than the whole
  shader body.
- **Not evaluating both tiers on both quads**, and dropping octaves that
  carry 1/32 of the amplitude.

Together: 374 ms → 328 ms, against a 311 ms baseline on `main`.

**The same cull radius applies to the world map's wave strokes**, and there
it is worth more than it is for terrain. `rebuildWaves` places squiggles
across `visibleWorldRect`, whose area grows as the square of zooming out —
and unlike terrain sprites, which are placed once and then just sit in the
scene graph, `drawWaves` re-strokes *every* surviving point on every tick.
A wave kept past the cull is therefore not a one-off placement cost but two
quadratic curves per frame, forever, underneath mist that is provably
opaque. Culling them (`fogDebugFlags.waveCull`) leaves the drawn count
roughly flat as the camera pulls back while the culled count grows with the
viewport — which is the shape to look for in `FogPerfPanel`'s wave rows.

Measured on the world map, one settlement founded, same session (the frame
times are software-rendered and noisy; the stroke counts are exact):

| zoom | `waveCull` | viewport hexes | strokes redrawn/frame | culled | median frame |
|---|---|---|---|---|---|
| start | on | 4030 | 212 | 650 | 250 ms |
| start | off | 3965 | 567 | 0 | 300 ms |
| ~4x out | on | 21895 | 220 | 5553 | 383 ms |
| ~4x out | off | 21895 | **3139** | 0 | **1217 ms** |
| ~8x out | on | 58310 | 220 | 15588 | 200 ms |
| ~8x out | off | 58065 | **9173** | 0 | **1333 ms** |

Culled, the per-frame stroke count is flat at ~220 however far the camera
pulls back — every extra wave the wider viewport exposes is one the mist
already hides. Unculled it grows with the viewport (567 → 3139 → 9173) and
takes frame time with it, which is what made zooming out feel progressively
heavier. `rebuildWaves` itself also stops scaling: 105 ms → 13 ms at the
widest, because the fog test is cheap and runs *before* `isNearLand`'s
seven `getTile` lookups.

Note that the viewport hex count the panel reports is *not* a workload: it
counts hexes in `visibleWorldRect`, so it rises on zoom-out by construction
(`camera.ts`'s `viewport / 2 / camera.zoom`). Drawn-vs-culled is the number
that says what is actually being paid for.

The general lesson is worth keeping even though the specific remedy was
wrong: the fog's cost lives in how many full-viewport layers get composited
and how much ground is drawn underneath them, not in how clever the shader
is. Reach for the layer count and the cull radius before the shader body.


### 2.6 Reveal cross-fade (also serves §1e's "fog can light up animated")

Mask updates keep the previous texture bound as `uMaskPrev`, animate
`uMaskBlend` 0→1 over a fixed duration, then drop the old texture. This
covers both a settlement's founding reveal (today's `FOG_REVEAL_FADE_MS`
constant) and, per §3's missing-chunk-default handling below, a chunk arriving after
having briefly rendered as default-unknown — the same mechanism handles
"newly explored" and "just finished loading" identically, so a fetched
chunk doesn't need to *pop* in, it fades in exactly like a founding
reveal does today.

### 2.7 WebGPU note

Pixi is `^8.20.0`; `app.init()` currently defaults to WebGL, so a
`GlProgram` (GLSL) is sufficient for the shader above. If the renderer
preference is ever switched to WebGPU, a parallel `GpuProgram` (WGSL)
source is required — Pixi v8 does not auto-translate one to the other.
Flagged here so it's a deliberate decision at that point, not a surprise.

### 2.8 Debug/perf panels must be rebuilt, not just left running

`FogDebugPanel.vue`/`FogPerfPanel.vue` and the `FogDebugFlags`/
`FogPerfStats` interfaces they drive (`HexMapRenderer.ts:137-220+`) are a
genuinely good existing tool — 12 flags, ~16 measured fields — but every
one of them instruments the per-hex loop and blob cache this doc deletes.
Left as-is after the cutover, the panel would silently go stale: flags
like `distJitter`, `terrainCullJitter`, `scoutedTintFade`, `flatFillOnly`
and stats like `bordersFogMs`, `blobCacheMs`, `deepFogOnly`,
`*HexCount` all name mechanisms (jitter constants, the blob cache, the
per-hex branch) that no longer exist once §2.4's shader replaces them.
This needs deliberate replacement, not deletion-by-neglect:

**Flags → shader-era equivalents**, each toggling a real, still-existing
knob rather than a deleted one: `maskUnknown`/`maskOutOfSight` (isolate
each tier, same purpose as today's `unexploredFog`/`scoutedFog`), `warp`
(the §2.4 UV warp on/off — direct successor to `distJitter`), `drift`
(the §1c-adjacent wind uniform on/off), `showRawMask` (bypass the warp
entirely, render the mask texture unmodified — useful for debugging chunk
stitching seams, §3), `halfResPass` (force full-res, for comparing
against §2.5's mandatory half-res pass when diagnosing a visual
difference). `realmBorders` survives unchanged — §5 doesn't touch what it
gates, only when it redraws.

**Stats → what's actually happening now**: `maskFetchMs` (network,
per chunk), `stitchMs` (client-side texture assembly, §3), `shaderPassMs`
(the §2.5 half-res fog draw — this is the number that needs measuring on
software-rendered CI before Phase 4 ships, per §2.5's own open gap),
`cacheHitRate` (surfaced from the server via a response header or the
`/meta` endpoint, not measured client-side — this is where B/C's whole
caching design either pays off or doesn't, and it should be visible),
`chunksInFlight`, `maskVersion`. The old per-branch hex counters
(`unexploredHexCount`, `scoutedHexCount`, `borderedHexCount`) have no
replacement — there is no per-hex branch left to count — and shouldn't be
faked; their absence is itself informative (the whole point of the
rewrite is that this stops being a per-hex cost).

This is Phase 6 work in the original phased breakdown (cut over once v1
is fully deleted, not before — a mid-cutover panel showing half-real,
half-stale data is worse than the old one), but it's listed here as a
concrete requirement so it doesn't fall through as "obviously implied."

### 2.9 Shared field (one fog pass, two cheap quads)

The two stage quads (dark fog under `markerLayer`, white mist over it) used to each run the whole fog shader (mask +
cross-fade, army vision, edge noise, drift) over every screen pixel, every frame. Now the shader runs once, into a
world-anchored render texture, and the quads only sample it.

- **`FogField`** (`lib/map/fog/FogField.ts`, shader `FOG_FIELD_FRAGMENT`) writes `R` = out-of-sight tier alpha and
  `G` = unknown tier alpha. It is the only place with the mask/noise/army math. Two things read it, through one shared
  GLSL snippet (`FOG_FIELD_SAMPLE_GLSL`: world mapping, snapshot blend): `FogMaskLayer`, the mist composite quad
  (`FOG_COMPOSITE_FRAGMENT`), samples the field with linear filtering and outputs `mistColour * G`, premultiplied; and
  `FogDesaturateFilter` (§2.10) reads `R`.
- **Anchoring and resolution** (`fogFieldPlan.ts`): the field covers the visible world rect plus a quarter viewport on each
  side, at 2 CSS pixels per texel at the zoom it was rendered at, capped at 2048 texels per side (so the texels get
  coarser than 2 CSS px once the viewport is wider than ~2730 CSS px). The world rect is snapped outwards to a grid of
  one world-space texel anchored at world origin (and is one texel larger than the unsnapped rect, so coverage never
  shrinks), so every re-render at the same zoom samples the same world points and the edge does not shimmer.
- **Re-render triggers** (`fogFieldRenderReason`, pure and unit-tested): the visible rect leaves the covered rect; zoom
  changed by more than 20% since the render; mask texture, placement, army vision sources, debug switches or viewport
  size changed; every frame while the reveal cross-fade runs; and at most every 125 ms (~8 fps) while drift is on
  (`fogDebugFlags.drift` and fog motion allowed). Otherwise the previous texture is reused. A reveal fade that finishes
  while the fog quads are hidden leaves the field marked dirty, so the first visible frame re-renders it.
- **Smooth drift**: `FogField` keeps two snapshots (previous and newest, two render targets, each with its own world
  rect since the anchor can move between renders). A periodic drift render goes into the other slot and is rendered one
  drift interval ahead (`driftRenderPhase`); the composite samples both snapshots at the pixel's world position and mixes
  them by `driftBlendWeight` = clamp((now - newestRenderedAt) / 125 ms, 0, 1), updated every frame. The previous snapshot
  therefore fades into the newest one just as the next render replaces it, and the edge moves steadily instead of
  jumping ~5 px eight times a second. Every other render (first, input change, camera, army sources, reveal fade) is
  shown alone (weight 1 on the newest snapshot), so it neither lags nor ghosts; the first drift render after such a
  render covers two intervals of drift over one interval, i.e. the clouds move at up to twice their speed for 125 ms.
- **Skipped out of view**: while the visible rect plus one hex has no fog (`FogCoverage.allFogFreeIn`: R and G are 0 on
  every hex texel and its neighbours within 2 hex steps, all inside the mask window; no reveal cross-fade; no raw/effective
  mask view), the renderer hides the mist quad, removes the desaturation filter and does not call `FogField.update`. The
  field is invalidated when fog returns, so the first frame with fog re-renders in full. Flag `skipOutOfView`
  (`docs/tech/performance.md`, "Fog out of view").
- **Debug views**: `showRawMask` / `showEffectiveMask` are written into the field's RGB by the field pass and shown as-is by
  the mist quad (field resolution, linear filtered; the desaturation filter is off while one is on); `warp` zeroes the noise amplitudes in the field pass.
- **Unchanged**: the CPU-side lookups (`fogCoverage`, `pickerFogShare`, `fogPerfStats`) do not touch the field.

Measured in a software renderer at 1280x800 (settlement view, fog quads hidden vs shown, median frame; the machine was
shared, so numbers are +-100 ms): fog cost was ~190 ms/frame with drift on and ~320 ms with drift off on `main` (two
full-screen shader quads); with the field it is ~60 ms with drift on (field re-rendered at ~8 fps plus two sampling quads)
and ~40 ms at rest (sampling quads only).

### 2.10 Edge shaping (A+B) and the Desaturate filter

**Why the edge used to read as an ellipse.** The ramps are euclidean distance in hex units on a map drawn squashed, so every
contour is a flat ellipse on screen. Three things kept it from reading as anything else: the dark ramp was only 2 hexes wide
(a displacement of a hex or so swallowed it), the mist's outer noise reach was one fixed ramp value everywhere (its outermost
contour stayed a clean ellipse however ragged the inside was), and the only per-hex variation was a hash (grain, not shape).

**A+B shaping** (`FOG_FIELD_FRAGMENT`, constants in `FogField.ts`, all in ramp units derived from hexes):

- **A, baked lumps.** The mask's B channel (§2.2) is a smooth lump value. The tier's edge is displaced by
  `(lump - 0.5) * EDGE_NOISE`: whole lumps of a hex or two are pushed in or out, identically in every frame.
- **B, warped clouds.** The drifting cloud field is domain-warped (fbm sampled at a coordinate displaced by a coarse fbm),
  so the displacement has swirls and pinches instead of round blobs. It displaces by `(cloud - 0.5) * EDGE_NOISE`, summed with
  the lump. `EDGE_NOISE` is 3.0 hexes of mist edge (of 14) and 1.8 hexes of dark edge (of 4), each at the 0.65 A+B weight.
  The `warp` debug flag zeroes both displacements and the pull-in below.
- **Narrow mist fade.** The mist goes 0 to opaque over 2.6 hexes (`UNKNOWN_EDGE`) after a half-hex start, so the displaced edge
  reads as ragged, not as a gradient. The dark edge runs 0.3 to 1.7 hexes past the visible ring (`OUT_OF_SIGHT_EDGE`), its
  noise window closing at `NOISE_REACH[1]` = 0.6 of the 4-hex ramp.
- **Outer reach pull-in.** Where `mix(lump, cloud layer 2, 0.5)` is high, the mist's noise window closes up to 4 hexes
  earlier than `NOISE_REACH[0]` (never closer than the mist's own fade end), so the outermost contour is not one ellipse.
  The reach only ever shrinks, so `FOG_MIST_OPAQUE_AT_RAMP` (terrain culling and the backend's `MistOpaqueAtRamp`,
  derived from `NOISE_REACH[0]`) stays a valid bound: the ground past it is still provably under opaque mist.
- The noise is read from the lattice texture, never a float ALU hash (`shaderNoise.test.ts` enforces it).

**Desaturate filter** (`FogDesaturateFilter.ts`, shader `FOG_DESATURATE_FRAGMENT`). The dark tier is no longer a
near-black overlay but a Pixi filter on `underFogLayer`, a container holding `world` and the camp paws (everything under
`markerLayer`). Where the field's `R` is set it pulls bright tones (sand, foam, snow) toward mid grey, desaturates, dims and
gives a slight cool tint. Defaults: desaturate 0.88 in the settlement view and 0.6 on the world map (the world map keeps more colour so out-of-sight land, e.g. grass vs mountain, stays readable), bright pull 0.6, darken 0.50, greying ramp 1.5 (`fogDebugTuning`, live
sliders in the fog debug panel). The greying (bright pull and desaturation) follows `1 - (1 - R)^ramp` instead of `R`, so it
reaches full strength sooner past the edge of sight: with the plain ramp the land just outside sight stayed a murky
half-desaturated green, most visibly on the settlement map's dense forest art. Dimming and tint stay on `R`. The world view's sea is the in-canvas `SeaBackdrop` quad at the bottom of `underFogLayer` (`seaBackdrop.ts`), so the tier greys it like the rest. Where the canvas is transparent (the settlement view's CSS mist backdrop shows through) the old dark tint (`0x0b1116` at alpha 0.6 times
`R`) is added so the tier stays visible there. The filter exists only while the dark tier is shown (otherwise no pass at
all) and not during a debug view.

- *Cost*: one offscreen render target per frame holding the whole of `underFogLayer`, drawn back through the shader. The
  filter's `filterArea` is pinned to the renderer's screen rectangle (updated on resize), so Pixi does not measure the world's
  bounds every frame; `resolution` and `antialias` inherit the canvas's.
- *Alignment*: the filter takes its screen position from its own uniforms (`uOutputFrame.xy + vTextureCoord * uInputSize.xy`),
  which is the screen space the field is sampled in, so the greyed edge sits exactly where the mask puts it.

## 3. Chunked mask delivery — adopted, not deferred

The earliest version of this plan (now inlined as §2) shipped one
whole-world texture and left an axial-rectangle query on the endpoint as
a future escape hatch if a world ever got too big. Upgrading this to
genuinely chunked delivery from the start.

**The primary driver is server-side, not client bandwidth.** Client-side
stitching (§ below) is cheap — well under the cost of the network fetch it
rides on — so it was never the bottleneck being solved. The real saving is
on the server: with a monolithic whole-world mask, one settlement changing
on one edge of the map still means re-running the merge (Option B) and
re-encoding a PNG over the *entire* world, and touches the *entire*
per-guild cache entry. With chunks, only the handful of chunks near that
settlement need their DB query, merge, and encode redone — the DB read and
compute scale with the size of the change, not the size of the world.
Client bandwidth savings (only fetching what's in view) and painless world
growth (chunks are additive, a monolithic texture isn't) are real, but
secondary, benefits of the same design.

### Mechanics

- Fixed-size chunks (e.g. 32×32 or 64×64 texels) addressed by chunk
  coordinates, aligned to the doubled-row affine layout (§2.1) so chunk
  boundaries fall on that grid's integer lines and chunks tile without
  gaps.
- Each chunk independently PNG-encoded, cached, and ETag'd — same §1a
  (Option B) and §1d
  mechanics, just scoped per chunk instead of per world. This also shrinks
  **invalidation scope**, not just fetch size: a settlement's level-up
  only dirties the handful of chunks within its (radius + margin), so
  Option B's per-player buffers can be cached and merged per-chunk too,
  rather than the whole per-player field being touched on every change.
- Chunk generation needs a **source halo**: a settlement just outside a
  chunk's bounds can still shade pixels near that chunk's edge if it's
  within vision range, so the generator's per-chunk source query expands
  by the max vision radius before computing that chunk's distance field —
  the same "expand by margin" pattern `visibleCoords`' `TILE_W*2` margin
  already uses in the current renderer.
- **Client fetches only chunks intersecting its viewport + margin**,
  batched in one request (mirroring the existing
  `GET .../tiles?qMin&qMax&rMin&rMax` rectangle-query pattern already on
  `WorldEndpoints.cs`), not N separate round trips per chunk.
- **Missing/not-yet-fetched chunks default to fully-unknown** (`unknown
  ramp = 1.0`, `outOfSight = 0`) — the same value a chunk with no sources
  at all would compute anyway, so it needs no special-casing in the
  shader or the stitcher. A chunk that hasn't arrived yet, or one the
  server has never had reason to generate (no source ever queried it),
  reads as "never scouted," which is always correct and never leaks
  information — the stitched texture can be rendered before every chunk
  in view has arrived, filled in progressively as chunks land. That
  progressive fill-in is intended, not a defect to hide: §2.6's reveal
  cross-fade means a chunk arriving after a moment of default-unknown
  *lights up* rather than pops, the same way a founding reveal already
  animates in today. Defaulting to unseen is correct and stays correct
  even for a chunk that takes a moment to load.

  The one thing this default doesn't cover well: a chunk covering ground
  the *requesting player has themselves already explored* (§1e) briefly
  reading as unknown purely because the network hasn't returned yet —
  that's not a wrong default, it's a loading-latency gap, and it's why
  §1e's persisted explored history matters here specifically: prefetch a
  player's own persisted explored set eagerly on session start (it's
  their own accumulated history, much smaller than the whole world) so
  their own territory doesn't wait on a per-chunk round trip the way
  freshly-unseen territory correctly does.

### Backend cache control — compute cache, not HTTP cache

This is an SPA: the client already knows exactly when to ask for a new
chunk (a `fogVersion`/guild-membership bump from the existing settlement
poll drives the refetch), so a browser-level `Cache-Control: max-age`
telling it to skip requests for a window is redundant with logic the
store already owns, and risks actively fighting it (the browser serving a
locally-stale response after the SPA's own state already knows to
refetch). Not adopting HTTP-cache timers — what actually needs caching is
the **expensive computation itself**, server-side, independent of how the
client's HTTP layer behaves:

- **What's cached.** Two tiers per chunk, both keyed by
  `(chunkCoord, sourceSetVersion)`:
  1. The per-player raw distance buffer (Option B, §1a) — pre-merge, the
     output of the BFS over that chunk's (bounds + source-halo) sources.
  2. The guild-facing merged-and-ramped **PNG bytes** — the max-merge of
     its members' buffers, ramped, encoded. This is what the endpoint
     actually serves.
- **Where.** Server-side `IMemoryCache` (or equivalent) in
  `FogMaskService`/`FogChunkService`, not a response-header instruction to
  the browser. A request that hits both cache tiers costs a dictionary
  lookup and a byte-array response — no BFS, no merge, no PNG encode.
- **Invalidation.** A settlement change bumps that *player's* buffer
  version for the handful of chunks its (radius + halo) touches (the
  source-halo query in §3's Mechanics, above)
  — nothing else recomputes. A guild-mask cache entry for an affected
  chunk is invalidated lazily (recomputed from the still-cached per-player
  buffers on next request) rather than eagerly pushed, so a settlement
  change that nobody immediately looks at costs nothing until it's asked
  for.
- **Eviction.** Still needs an explicit policy — the number of
  `(guildId-or-playerId × chunk)` entries grows with active guilds and
  world size and is otherwise unbounded on a long-running server. Sliding
  expiration (evict an entry after N minutes unused) plus a total size
  cap is the standard shape; exact numbers are a Phase 2 tuning question,
  but the policy must exist from the first implementation.
- **`ETag` stays**, but purely as a conditional-GET optimization for
  requests the SPA has already decided to make (§1d) — it avoids
  re-transferring unchanged bytes, it does not decide *whether* to ask.
- **World reseed.** `POST /api/v1/worlds/{id}/reseed` (admin-only,
  `AdminWorldEndpoints.cs`) can change a world's `Radius`, which changes
  the texel bounding box and therefore the chunk grid's own shape —
  `chunkCoord (3, 7)` can mean something different after a reseed than
  before. This is an admin tool, used rarely and deliberately, so the
  fix doesn't need per-key versioning: **reseed clears every cached
  entry for that world wholesale** — all chunk buffers, all per-player
  buffers, all guild composites, keyed simply by `worldId`. Simpler than
  threading a world-generation counter through every cache key (D1 candidate
  in the external review), and correct because reseed is rare enough that
  a full cold-cache refill afterward is a non-issue.

### The seam problem, and why it doesn't reach the shader

Fog v2's shader design (§2.4) relies on hardware
bilinear filtering across **one** texture. Naively sampling multiple
independently-fetched chunk textures in the shader would reintroduce
exactly the seam-filtering problem the doubled-row layout was designed to
avoid, plus classic tile-atlas bleeding at chunk edges.

Fix: chunking is a **network/cache-granularity** concept only, not a
GPU-sampling one. As chunks arrive, the client stitches them into one
contiguous `RenderTexture`/canvas covering the current viewport + margin —
the same "assembled virtual texture" pattern any tile-based map client
uses — and the shader keeps sampling that single assembled texture exactly
as designed. Each chunk carries a small (1–2 texel) overlap border when
stitched, so bilinear sampling right at a chunk boundary doesn't bleed
into unfetched territory.

### Implementation (what shipped)

Chunk size is **64 x 64 texels** (`FogChunkLayout.ChunkSize`; the default
radius-60 world already spans 2 x 4 chunks, so the multi-chunk path is the only
one that runs). The whole-world `GET .../fog-mask` PNG is gone.

**Endpoint.** `GET /api/v1/worlds/{worldId}/fog-chunks?cuMin&cuMax&cvMin&cvMax`
(`RequireCallerRealm`, same owner scoping as before; rectangle inclusive on both
ends, at most 256 chunks — 16 x 16 — else a 400 validation problem, mirroring
`/tiles`). One batched call per viewport rectangle. Response, JSON:

```json
{
  "chunkSize": 64,
  "cuMin": -1, "cuMax": 1, "cvMin": 0, "cvMax": 1,
  "chunks": [
    { "cu": -1, "cv": 0, "version": "0",                "png": null },
    { "cu":  0, "cv": 0, "version": "9F2C41D07AB3E615", "png": "<base64 RGBA8 PNG, 64 x 64>" }
  ]
}
```

Chunks come row-major (`cv` outer, `cu` inner). `png` is `null` for an *empty*
chunk — nothing explored in or next to it and no vision source in reach — which
is never generated or encoded and is the common case (at radius 4000, nearly the
whole map). `version` changes exactly when that chunk's pixels would (`"0"` for
empty). The response `ETag` covers the rectangle and every chunk's version, so a
re-poll of an unchanged viewport is a body-less 304. JSON with base64 was picked
over a bespoke binary framing: a chunk PNG is a few KB, a batch a few dozen
chunks, and it needs no second parser on either side.

**Server (`FogChunkService`).** Per requested chunk: the sources within reach of
it (`FogMaskGenerator.SourcesAffecting` — §3's halo, a conservative
`u ± steps` / `v ± 2·steps` box because `v = 2r + q`), the explored history of
the chunk and its eight neighbours, and a one-texel border. The border matters:
an odd-parity interpolation texel on a chunk edge averages diagonal neighbours
that live in the next chunk, so `GenerateWindow` bakes the chunk grown by one
texel per side and crops (this is what removes seams; a test compares every
chunk against the same window of the old whole-world mask, texel for texel).
The version hashes exactly those inputs and keys an `IMemoryCache` PNG cache
(sliding 10 minutes; no size cap — the process-wide cache is shared, so a
`SizeLimit` would force a size on every other entry). A settlement change
therefore dirties only the chunks its ring plus ramp reach, and a neighbouring
chunk's *history* change dirties only the chunks touching it. A reseed needs no
wholesale invalidation: the grid is radius-independent and any change to sources
or history is already in the version; chunks outside the world are answered
empty.

**Client.** The renderer reports the chunk rectangle under the camera when it
changes (`HexMapRenderer.setFogViewportListener`); the world store
(`requestFogViewport`) fetches the viewport plus a one-chunk margin once the
camera leaves the window it already holds (debounced 150 ms, so a fast pan is one
request), clamped to the world and capped at 16 x 16 chunks. Only chunks whose
`version` changed are decoded (`FogChunkCache`), and everything held is stitched
(`stitchWindow`) into **one** window bitmap, so the shader still samples a single
texture and the seam problem never reaches it. Missing and empty chunks stitch
as fully unknown — §3's default — and ground beyond the window reads unknown via
the shader's own out-of-range rule. The placement affine is derived from the
window's texel bounds (`fogMaskPlacement`), and the cross-fade keeps the outgoing
texture's own placement (`uWorldToMaskScalePrev`/`OffsetPrev`) because the window
moves with the camera. The LIVE_POLL_MS poll re-requests the current window with
the last `ETag`; demo mode keeps its whole-world bake.

**The mask is also the client's explored state.** The stitched window's pixels
become a `FogCoverage` (`lib/map/fog/fogCoverage.ts`) next to the bitmap, built
once per mask update (demo bakes it from its own pixels the same way). R = 0 on a
hex texel means the server counts the hex explored (persisted history §1e OR
current discs), so `WorldModel.isExplored` reads it in addition to the
client's own vision-derived set: after a reload, ground explored by a settlement
whose Longhouse was destroyed since is still explored for hover, borders and
markers. The terrain cull (`isPastTerrainCull`, the clipped viewport scan,
`isEntirelyDeepFog`) keeps a hex while it is within `FOG_TERRAIN_CULL_HEXES` of a
current vision disc **or** the mask is not provably opaque there
(R < 255 × `FOG_MIST_OPAQUE_AT_RAMP`, dilated by one hex for bilinear filtering
and sprite overhang). Outside the window the mask reads unknown, so only the
vision discs count there; before the first mask arrives the cull is vision-only.
No extra request or response field: the fog-chunks read already carries it.

**Not done here** (still the plans above): the
per-player raw-distance-buffer tier of the cache (only the final PNG is cached),
eager prefetch of a player's own history on session start, and the §2.8 debug
panel rewrite.

### Overview

The chunk window is capped (`FogChunkService.MaxChunksPerRequest` = 256, a 16 x 16 window), so a zoomed-out viewport can be larger than it. Beyond the window the client samples a whole-world, coarse **overview** instead of showing a hard fog edge.

- **Endpoint:** `GET /api/v1/worlds/{id}/fog-overview` (same realm scoping as `fog-chunks`; read-only, the current discs are laid over the stored history in memory and nothing is persisted) returns `{ factor, minU, minV, width, height, version, png }`. `minU`/`minV` are in detailed texels; `png` is a base64 RGBA8 PNG of `width` x `height`.
- **Factor:** the smallest power of two `f` in 1..64 for which the grid (the world's texel bounds floored/ceiled to multiples of `f`, divided by `f`) is at most 1024 on both axes (64 if none fits). `f` divides the 64-texel chunk, so a chunk covers whole blocks. Radius 4000 gives 16.
- **Pixels:** one texel per `f x f` block of detailed texels. R = 255 - 255 x (explored hex texels / hex texels in the block); G = 255 - 255 x (hexes within a source's `VisibleRadius`, same euclidean distance as the detailed out-of-sight ramp, counted once across sources / hex texels in the block); B = 0. A block with nothing is 255/255, the client's "unknown" default. Nothing is baked at full resolution: cost scales with the stored chunks, the source discs and the grid.
- **Caching:** the version is a hash of `FogMaskGenerator.Version`, `FogOverviewGenerator.Version`, the factor, the overview bounds, the sorted explored-chunk tokens and the sorted sources. It is the ETag (an unchanged world is a 304) and keys a 10-minute sliding `IMemoryCache` entry, like a chunk.
- **Client:** samples the overview wherever the chunk window has no data, blending it over the window's outer 16 texels so the hand-over has no seam.

### Sequencing — dynamic chunking, not a deferred 1×1 shortcut

Both ends implement real multi-chunk support in Phase 1–4, not a
single-chunk special case with multi-chunk added later. A "ship 1×1 now,
generalize later" shortcut means the N-chunk path (fetch batching, client
stitching, per-chunk cache/invalidation, the source halo) stays
unexercised until someone raises the world radius — exactly the kind of
path that's untested when it's finally needed.

**Pick chunk size independent of default world size**, small enough that
the *default* world (radius 60) already spans multiple chunks — e.g. a
fixed 32×32-texel chunk against the default world's ~121×242 texel
bounding box (§2.1's doubled-row convention) lands around 4×8 chunks, not 1.
That means the multi-chunk fetch/stitch/merge/cache path is the one and
only path exercised from Phase 1 on, by every world, by default — there
is no separate "big world" mode to forget to test. World-radius growth
later just changes how many chunks exist, not which code path runs.

## 4. Layer stack — resolves the `fogWorld` hack

> **As shipped:** the dark tier is no longer a quad. `world` and the camp paws sit in `underFogLayer`, which carries
> `FogDesaturateFilter` (§2.10), so the stack is `underFogLayer`, `markerLayer`, `whiteMistLayer`. The diagrams below are the
> original design and still show `blackFogLayer`.

Current stage order (`HexMapRenderer.mount()`):

```
app.stage: [fogPatternSprite, world(tiles+borders), markerLayer, fogWorld(fog)]
```

`fogWorld` exists solely because fog needs to paint *above* `markerLayer` in
some places while the renderer's module comment admits it *also* needs to sit
*beneath* it in others — hence a second world-space container kept in
lockstep with `world`'s transform every frame (`applyCameraTransform`), just
to get paint order right. That's real complexity paid for a single-mask
design.

Splitting fog into **two independent mask layers** (black-fog quad,
white-mist quad — either two `FogMaskLayer` instances or one layer that
draws two passes) removes the hack outright, because each is genuinely
screen-space and can be inserted anywhere in `app.stage`'s child order
without transform-syncing to anything. **Correction from an external
review:** the first version of this diagram put `tiles`/`borders`/
`buildings` as direct `app.stage` children — that's wrong, and would have
reintroduced the exact per-frame transform-sync hack this section claims
to delete, times three (`fogWorld` needed one `copyFrom` sync per frame
because it was a second world-space container living outside `world`;
three separate world-space stage children would need three). Tiles,
borders and buildings stay **nested inside the single `world` container**
so they keep moving/scaling together for free via `world`'s one
transform — §5 splits them into independently-invalidated *children of
`world`*, not into siblings of it. Only the two genuinely screen-space fog
quads are new `app.stage` children:

```
app.stage:
  world               (unchanged as a container — camera-transformed as one)
    tiles               (terrainBase, unchanged)
    borders             (borderLayer, now independently invalidated — §5)
    buildings/toppings  (terrainTop, already exists today, unchanged)
  blackFogLayer       (new, screen-space — out-of-sight tint)
  markerLayer         (names, troops, waypoints — unchanged)
  whiteMistLayer      (new, screen-space — never-scouted mist)
```

This still gives the same real gameplay property for free: troops/
waypoints/names render *through* the dark "explored but out of sight"
tint (arguably correct — you remember the terrain, you don't currently
see units on it, so showing stale unit markers there would be wrong
anyway) but stay hidden under white mist, which is exactly "never been
there → nothing to show." No `fogWorld`, no per-frame `copyFrom` sync
for fog, no ordering hack — delete that whole subsystem when the two
mask layers land. `world`'s own single transform sync (already how the
renderer works today) is untouched and unaffected by any of this.

## 5. Extracting `borders` from `world`'s per-camera rebuild — adopted, narrower than first stated

**Correction from an external review:** the original framing of this
section ("split `world` into tiles/borders/buildings, buildings
undifferentiated from tiles today") was factually wrong. Checked against
`HexMapRenderer.ts:1258-1268` — the actual `world.addChild` call is:

```
terrainBase.container, waveLayer, terrainFlat, borderLayer, hoverLayer,
terrainTop.container, highlightLayer
```

`terrainTop` **is** the buildings/props layer, and it's already separate
from `terrainBase` (the ground tiles) today — deliberately ordered above
`borderLayer`, per the module comment at `HexMapRenderer.ts:28-33`: a
realm border needs to tuck under a building's canopy, not slice across
it. So "split tiles/borders/buildings apart" is not three new containers
— buildings are already their own layer, correctly ordered. **The actual
work is narrower: give `borderLayer` its own invalidation cadence**,
decoupled from the camera-driven `rebuildAll()` pass everything else in
`world` still uses. `waveLayer`, `terrainFlat`, `hoverLayer` and
`highlightLayer` — four more real layers with their own ordering
constraints inside `world` — are untouched by this and stay exactly
where they are; they were dropped from the earlier version of this
section's diagram, which is fixed above in §4.

### Why borders redraw on every camera move today — traced, not assumed

This isn't old code carrying debt — `HexMapRenderer.ts` and the fog fixes
in it are two days old (first commit 2026-08-29, this plan written
2026-08-31). The coupling was there from the start and got patched with
throttling instead of being decoupled:

- Border stroke widths are **world-space units** (`width: 7`, `width: 2.5`
  at `HexMapRenderer.ts:2702,2706`), drawn into `borderLayer` inside
  `world`. `world` is scaled as a whole by the camera transform, so a pure
  zoom already rescales existing strokes for free — no redraw needed for
  that.
- The actual cause: `rebuildBordersAndFog` computes borders *and* fog in
  one loop over `visibleCoords()` (viewport-culled), and Pixi's
  `Graphics.clear()` has no partial-update API — it wipes every path. Any
  camera change past `cameraMovedEnough()`'s threshold (`> TILE_W*0.4` pan,
  or `|Δzoom|/zoom > 8%`) forces a full clear-and-redraw of every border
  edge on screen, even when no border actually changed.
- Zoom crossing that 8% threshold triggers the same full rebuild as pan,
  even though `visibleCoords`' own margin (`TILE_W*2` past the viewport
  edge) often already covers the new zoom level without a single new hex
  entering view — a zoom-only gesture frequently pays for a full
  border+fog rebuild it doesn't need, purely because both are computed in
  the same viewport-scoped pass.

Splitting borders into their own container, invalidated only by
ownership/level events (not `cameraMovedEnough()`), removes this class of
redraw entirely — zoom relies on the free transform rescale, and pan only
touches borders when a hex with different ownership actually enters the
margin.

**Only `borders` changes.** Realm-influence polygons change whenever
settlement level/ownership changes — i.e. on the *same* trigger that
invalidates the fog mask. Since border extent today is computed from the
same `borderRadius(settlement)` distance math the fog generator now owns
server-side, **border geometry is a natural sibling to precompute on the
backend alongside the fog mask** — either as a second small texture/mask
or as vector polygons returned with the same version/ETag. Not required
for fog v2, but flagged here because the invalidation trigger is
identical and doing it later means re-deriving the same distance-transform
logic a second time.

Extracting `borders` into its own child container (still inside `world`
— §4) means a settlement level-up no longer forces re-touching
`terrainBase`/`terrainTop`/the other four layers listed above, and vice
versa — camera movement no longer forces re-touching borders either. This
is a `HexMapRenderer.ts` refactor independent of the fog mask work;
sequence it either just before or just after Phase 4 (shader layer),
since fog v2 already touches paint order in `mount()`.

**Still an open gap, not yet resolved here:** knowing *which* border
needs redrawing without walking the whole viewport still requires
per-hex, per-owner tracking somewhere — either a whole-world border
`Graphics` (unbounded at large `Radius`, per §3's chunk-count arithmetic)
or a per-settlement cached border geometry/texture keyed on
`(settlementId, level, ownership)`, composited by transform, mirroring
how the fog mask itself is cached per source. The backend-precompute
option two paragraphs up is the more likely shape of that answer, but
this doc doesn't pick one yet — flagged as an open item for whoever
picks up border decoupling, not a blocker for fog v2 itself.

## 6. Performance findings (write-down only — not scheduled)

From reading `HexMapRenderer.ts` while planning fog v2:

- **No tilemap batching library is in use.** `package.json` has no
  `@pixi/tilemap` or similar; terrain is individual `Sprite`s in a plain
  `Container` (`world`), synced via a hand-rolled pool (`syncSpriteLayer`).
  Pixi v8 batches same-texture sprites automatically within a container, so
  this may already be fine — but if terrain draw calls ever show up as a
  bottleneck in `FogPerfPanel`-style profiling, `@pixi/tilemap` (or Pixi v8's
  batched `Graphics`/`RenderLayer` APIs) is the first thing to reach for
  instead of hand-optimizing the sprite pool further.
- **No `ParticleContainer` for markers.** `markerLayer` is a single
  `Graphics` object with pooled child `Sprite`s (troop icons, labels,
  waypoint lines) manually added/removed. Fine at current unit counts;
  worth revisiting with `ParticleContainer` (or Pixi v8's `RenderLayer`) if
  the game ever has large-scale battles with many simultaneous troop
  markers on screen.
- **No `cacheAsTexture`/render-texture caching for `borderLayer`.** Border
  polygons are redrawn via `Graphics.poly().fill()` on every
  `rebuildBordersAndFog()` call, i.e. on every camera move — same rebuild
  cadence fog v1 pays for its blob layer. Once borders are decoupled from
  tiles (§5) and only rebuilt on actual ownership/level changes rather than
  camera movement, this mostly resolves itself; if not, `generateTexture`
  caching (the same pattern `createFogBlobTexture`/`fogBlobCacheTexture`
  already use) is the fallback.
- **`generateTexture` calls happen at the right cadence today** — once per
  shared shape (`createFogBlobTexture`, `createFogPatternTexture`), not
  per-hex — so no finding there; fog v2 keeps this property by construction
  (the mask is one texture fetched over the network, not generated
  per-rebuild).

None of these are blocking fog v2 and none are being scheduled now — they're
independent renderer-performance opportunities surfaced while reading the
code for this plan, kept here so they aren't re-discovered from scratch
later.
