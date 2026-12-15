# Performance rules

The patterns that fixed the slow paths in the December 2026 performance round, as rules for new code. Check a change against
them before writing it, not after a profile finds it. The measurements behind each rule are in `docs/tech/performance.md`.

## Measure first, and write the numbers down

- Take a before and an after number for every performance change, on the same machine and setup, and put both in the PR.
  "Should be faster" is not a result.
- Use the existing harnesses instead of inventing one: `scripts/load-bench` (API and database under many players, see its
  README), `src/frontend/src/lib/map/water/perfSweep.ts` (frame intervals, layer A/B), the shade/rebuild counters on
  `HexMapRenderer` (`waterShadeCount`, `groundShadeCount`, `topShadeCount`, `window.__fogPerf`, `window.__waterPerf`), and
  `scripts/worldgen-preview` for world generation.
- Compare against the latest baseline in `docs/tech/performance.md` and add a new dated section there when a change moves one.
- A fix whose gain is inside the run's noise is not shown to be a gain. Say so instead of rounding it up.

## Scope work to the island, not the world

A request, a push event or a rebuild that concerns one hex, settlement or island touches only that island's rows and data.
Reading every island, settlement or building of the world to answer a question about one place is the bug that cost the most
in this round.

- Reads take an island (or a set of islands): `WorldClaimsStore.LoadRealmsAsync(…, islandId)`,
  `PlayerRealms.ResolveIslandsAsync`, the `islands` query on `/settlements`, `/rival-buildings`, `/walls`, `/camps`,
  `/claim-holders` (#1035, #1040).
- State, versions and concurrency tokens are per island where writes on different islands are independent
  (`world_claim_state` keyed by world and island, #1045). One world-wide version makes every write invalidate every reader.
- Push broadcasts that concern one island are island broadcasts, delivered only to streams subscribed to it
  (`docs/tech/backend.md`, "Push stream"). The client subscribes to the islands it has shown (`lib/map/islandSubscription.ts`).
- A caller's own data is read by owner (`GetOwnForWorldAsync`), not filtered out of the world's list.
- Client-side, per-island derived data (layouts, plans, masks) is built for the islands near the viewport
  (`isIslandNearViewport`), not for every island at load.

## Compute only when the input changed

- Find what a result really depends on and skip the work when that did not change. Realm claims only change when a claiming
  building (Longhouse, beach camp, Tower) appears, changes level or goes, or a settlement is founded or ends; every other order
  keeps the last resolve (#1036, `docs/tech/realm-claims.md`, "When it resolves").
- A write that changes nothing returns before it diffs, saves or pushes (`WorldClaimsState.Write`).
- Reading is not settling: a read path never writes (`docs/tech/backend.md`, "Everything is lazy"). A settle that found nothing
  due publishes nothing, or the client's refetch triggers itself.
- The map draws a frame only when something visible changed (`renderOnChange.ts`), and motion steps on one shared clock
  (`MotionClock`) so all motion lands on the same redraws.

## Lazy: compute on first need

- Build derived data the first time something asks for it, and keep it: time-based state is a value plus an instant, settled
  when read (backend "Everything is lazy"); animation atlas pages load per drawn clip, not per category (#1013).
- Do not build a whole-world structure up front when the caller needs one island or one view. If the first use is on the
  frame path, spread the build over frames (below) or move it to a worker.

## Store or cache what rarely changes, with a real invalidation

- Data that only changes on reseed (rivers, bogs, camps layout, giants, endgame sites, fog chunks, founding islands, terrain
  samplers) is read once per world into a `PerWorldCache` registered with `WorldIslandCaches`, which a reseed clears
  (#1020, #1031, `WorldTerrain`).
- Data that is expensive to derive and read often gets a stored column, written where it changes (`settlements.RealmId`,
  written by `LinkedGroupSession.WriteBackCore`, #1038), instead of being derived on every read.
- Caches keyed by version: the reader loads the cheap version first and recomputes only what changed
  (`ResolvedClaimsCache`, per island).
- The same row read several times in one request is read once (request-scoped directory, #1025).
- Every cache states its invalidation (reseed, version bump, write path). A cache without one is a stale-data bug. A cache is
  only added where it is measured to be cheaper: the layer caches pay off on a moving camera, not idle (performance.md,
  "Cached layers").

## Read and write narrow

- Load only the rows and columns the computation reads: the claims resolve needs only claiming buildings, not all 20–40 per
  settlement (#1029); projected, untracked reads for read-only data (#1020). Add an index for a new hot filter (#1032).
- Big, rarely changing payloads are served as pre-serialized, gzipped chunks with an `ETag`, not rebuilt per request
  (performance.md, "Island data on the wire").
- Bookkeeping writes that nobody reads in the request (user activity) are buffered and written in one batch off the request
  path (#1026).

## Push: invalidate, throttle, refetch only what changed

- Push events carry invalidations, never data. Publish only after a real change (outbox, after commit).
- Broadcasts that can fire in bursts are throttled per world or per (world, island): leading edge immediate, later ones folded
  into one trailing event (#1023, `worldSettlements`, `claims`, `camps`, `trade`).
- The client refetches only the reads the event kind names, narrowed to its subscribed islands, never "everything" except on
  `resync`.

## Keep the main thread free

- Long work on the client runs in steps bounded by time, not by iteration count: yield after a few milliseconds
  (`hexPath.ts` `STEP_MS` = 4, reading `performance.now()` every 64 iterations; #1048). An iteration budget is fast on one
  input and 100 ms on the next.
- Every phase of a long job yields, including setup and post-processing (the route probe and smoothing were the long tasks,
  not A*).
- If a single synchronous call is still too long to split (generating far terrain in one `getTile`), the next step is a Web
  Worker, not a bigger time slice.
- Don't do layout reads or work every frame for UI that is covered or not shown (#1027).

## Rendering

- Redraw only on change; no ticker while the tab is hidden or an opaque panel covers the map (`useMapCover`).
- Atlas pages keep their mipmaps; new art categories go through the same packing (gutter and edge bleed, performance.md
  "Mipmaps").
- Load art on demand by what is drawn (packs, animation units); release it when the feature turns off.
- Cache a static layer into a texture only where measurement shows the cache is cheaper than drawing it.
- Same code path for every device and for tests: no "are we in CI / software renderer" branches (`CLAUDE.md`, "tests").

## In the PR and in review

State which of these rules the change applies or touches, the before/after numbers, and the invalidation of any new cache.

A review checks a diff against these rules the same way, whether or not the change is about performance, and reports a
break as a finding.
