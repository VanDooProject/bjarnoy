# Backend

ASP.Net Core on .NET 10, orchestrated with [Aspire](https://aka.ms/aspire), in
`src/backend`. What it replaces and why is in
[backend-rewrite-decisions.md](./backend-rewrite-decisions.md).

## Layout

```
src/backend/
  Bjarnoy.slnx
  global.json                     SDK pin + `dotnet test` runner opt-in
  Directory.Build.props           shared compiler settings (warnings as errors)
  Directory.Packages.props        every package version, centrally
  src/
    Bjarnoy.Domain                game rules. No package references at all.
      World/                      hex maths, terrain, world generation
      Economy/                    resource pool, game clock (pause/grace)
      Buildings/                  catalogue, build queue, settlement rules
    Bjarnoy.Infrastructure        EF Core model, migrator, world service
    Bjarnoy.Migrations.PostgreSql generated migrations, PostgreSQL dialect
    Bjarnoy.ServiceDefaults       telemetry, health checks, resilience
    Bjarnoy.Api                   minimal API + migrator CLI + SPA host
    Bjarnoy.AppHost               Aspire orchestration for local dev
  tests/
    Bjarnoy.Domain.Tests          hex maths, noise, generation
    Bjarnoy.Infrastructure.Tests  services and EF model over a real database
    Bjarnoy.Api.IntegrationTests  the real app over a real database
    Bjarnoy.TestSupport           the PostgreSQL test server both of those share
    Bjarnoy.AppHost.Tests         the real Aspire orchestration, driven by a real browser
```

`Bjarnoy.Domain` deliberately has no package references. World generation, hex
maths and (in time) the game rules must be testable without a host, a database
or a clock, so anything ambient is passed in.

## Running it

Everything at once — PostgreSQL, the API, the Vite dev server, and a dashboard
over the three:

```bash
cd src/backend
dotnet run --project src/Bjarnoy.AppHost
```

Just the API, against a PostgreSQL on `localhost:5432` (the connection string in
`appsettings.Development.json`), migrating itself on startup:

```bash
cd src/backend
dotnet run --project src/Bjarnoy.Api
```

Tests:

```bash
cd src/backend
dotnet test --project tests/Bjarnoy.Domain.Tests
dotnet test --project tests/Bjarnoy.Infrastructure.Tests
dotnet test --project tests/Bjarnoy.Api.IntegrationTests
dotnet test --project tests/Bjarnoy.AppHost.Tests
```

`Bjarnoy.Infrastructure.Tests` and `Bjarnoy.Api.IntegrationTests` need Docker:
each test run starts one `postgres:18-alpine` container (Testcontainers) through
`PostgresTestServer` in `Bjarnoy.TestSupport`. Without Docker they fail rather
than skip.

The server migrates a database called `bjarnoy_template` once when it starts;
every test class then gets its own database as a
`CREATE DATABASE ... TEMPLATE bjarnoy_template` copy, which is a file copy of an
already migrated schema and is dropped again when the class is done. Tests of
the migrations themselves ask for an empty database instead.

`Bjarnoy.AppHost.Tests` starts the exact orchestration `dotnet run --project
src/Bjarnoy.AppHost` does (Postgres, migrator, API, frontend dev server) via
`Aspire.Hosting.Testing`, and drives the real frontend with Playwright — it's
the regression test for the frontend silently falling back to demo mode
instead of the backend Aspire just started for it (see
`src/frontend/vite.config.ts` and `Bjarnoy.AppHost/AppHost.cs`). It needs
Docker (for Postgres), Node (for the frontend), and Playwright's browser
installed once: `pwsh bin/Debug/net10.0/playwright.ps1 install --with-deps
chromium` from the test project's directory after a build.

## Database

One EF Core model on PostgreSQL, the only supported provider. The connection
string comes from `Database:ConnectionString` or the `gamedb` connection string
(which Aspire supplies in an orchestrated run); the named one wins.

The migrations live in `Bjarnoy.Migrations.PostgreSql`. Adding one:

```bash
cd src/backend
dotnet ef migrations add <Name> --project src/Bjarnoy.Migrations.PostgreSql --startup-project src/Bjarnoy.Migrations.PostgreSql
```

CI fails the build if the model has moved on from the migrations, so forgetting
one is caught rather than discovered in production.

## The migrator

The API executable is also the migrator. A deployment brings the schema forward
with the exact image it is about to roll out, and only then replaces the running
containers:

```bash
docker run --rm <image> --migrate          # apply; exits 0 when done
docker run --rm <image> --migrate --ensure-world  # apply, then create a world if there is none
docker run --rm <image> --migrate-status   # report; exit 2 = migrations pending
docker run --rm <image> --migrate-script   # print the SQL, apply nothing
```

`--ensure-world` exists because the in-process path seeds the default world and
this one otherwise would not: `Program.cs` only seeds under `Database:MigrateOnStartup`,
where the schema is known to exist. A deployment that migrates here instead
would come up with no world at all, and nothing would ever create one — clients
do not. It is idempotent (a database that already has a world is left alone) and
implies `--migrate`, since seeding needs a schema.

`--migrate-status` exits `2` rather than `1` when there is work to do, so a
deploy script can branch on the code instead of parsing the output:

```bash
docker run --rm "$image" --migrate-status; case $? in
  0) echo "schema is current" ;;
  2) docker run --rm "$image" --migrate ;;
  *) echo "cannot reach the database" >&2; exit 1 ;;
esac
```

Applying is idempotent and safe to retry: EF takes a database lock for the
duration, so a second runner waits rather than double-applying.

`Database:MigrateOnStartup` migrates in-process instead. It is off by default —
a failed migration should fail the deploy, not half the replicas — and exists
for local runs.

## World generation

A world is stored as **its seed and generation parameters, not its tiles**.
Terrain is a pure function of the two, so there is no tile table: only hexes
that acquire state (an owner, a building) will ever become rows.

`TerrainSampler` is a bit-exact port of the frontend's
`src/frontend/src/lib/map/worldGenerator.ts`, down to JavaScript's
integer-coercion semantics. That is what lets the client render terrain it was
never sent. The parity tests hold the two together with shared fixtures generated from
the TypeScript (`src/shared/island-shape-golden.json`, `terrain-checksum-golden.json`,
plus the river and wasted-terrain goldens; `scripts/regen-goldens/` builds them, and
`GoldenRegenerationTests` rebuilds the river one from a real generation run); if
either side is changed deliberately, regenerate them **from the TypeScript** and
run both suites.

The server owns what the client cannot derive, and those are the parts that get
persisted:

- **islands** — connected landmasses, found by flood-filling the whole map
- **names** — stable per world, so the world map has something to label
- **start positions** — plots a first settlement may be founded on: a grass hex
  with a forest and two more grass hexes adjacent, and no water within two hexes

An island's bog tiles, river tiles and start positions are written once, when the world is created or reseeded. The
server therefore keeps what it derives from them per world in memory (`PerWorldCache<T>`, at most eight worlds, least
recently used out first): the bog overlay (`WorldTerrain`), the river index (`WorldRivers`), and the serialized, gzipped
terrain chunks and start positions served by the endpoints below. Everything that replaces a world's islands calls
`WorldIslandCaches.Invalidate(worldId)`, which clears all of them. A cached load outlives the request that starts it and is
awaited by others, so every loader reads through a `GameDbContext` of its own (`WorldIslandCaches.LoadAsync`), never the
first caller's; a load that faults or is canceled is dropped so the next call retries.

Generation is pure and takes its seed as a parameter, so two worlds can be
generated at once. The legacy generator could not: it set a static
`Noise.Seed`, which two concurrent calls would corrupt.

### Creating a world takes about a minute

A radius-4000 world takes roughly a minute to generate, longer than a reverse proxy such as Cloudflare waits for a
response (it answers 524 at 100 s). `POST /api/v1/admin/worlds` therefore only stores the world as `creating`
(`WorldService.BeginWorldCreationAsync`: name, seed and parameters, no islands) and answers `202`. It queues the world on
`WorldCreationQueue`, and `WorldCreationHostedService` generates the maps one at a time
(`WorldService.CompleteWorldCreationAsync`), then sets the world `active`. If the seed gives no usable island, or
generation throws, the world becomes `failed` and `creationError` says why. The admin worlds page polls while a world is
creating.

- `creating` and `failed` worlds are left out of `GET /worlds` and `GET /worlds/joinable` for non-admins, and nobody can
  join them. A `creating` world cannot be reseeded.
- A new create with the name of a `failed` world replaces it, so a failed attempt never blocks its name.
- The queue is in memory. A restart loses it: on startup every world still `creating` is marked `failed`
  ("interrupted by a restart") and has to be created again. This assumes one API instance generates at a time.

### The midgame is started per world by an admin

Like the endboss, the midgame is an instant on the world: `MidgameAt` (set by an admin, may be now) fires once, and
`MidgameStartedAt` / `MidgameStartedGameAt` record when. `WorldPhaseTriggerHostedService` scans for both in the same loop
(`WorldService.TriggerDueEndbossesAsync` and `TriggerDueMidgamesAsync`). Firing only records the start for now.

A world carries three per-world rune settings: `RuneCopies` (at least 2) and the Bifröst pacing `BifrostWakeIntervalTicks`,
`BifrostLeadTimeTicks` (ticks like `ClockOffsetTicks`, greater than 0; the API speaks hours). Null means not set. The first
aurora shows at `MidgameAt`; the first circle wakes one lead time later. The rules and the suggestion math live in
`Bjarnoy.Domain.Runes.RuneWorldSettings`. `PATCH /api/v1/admin/worlds/{id}/settings` takes `midgameAt` and the three settings:
scheduling a midgame is refused with a validation problem naming each missing value unless the copies, the wake interval and
the lead time are sent in the same request or already stored, and once the midgame has started the instant and the settings
are refused. `GET /api/v1/admin/worlds/{id}/rune-settings/suggestion?expectedPlayers=N` feeds the admin wizard: the world's
islands (not wasted; free = no settlement, with the share of land without buildings), the copies by free islands
(`floor(free / 48)`), by players (`round(N / 200)`), the recommendation (`max(2, min(both))`) and the default pacing (12 h, 48 h).

## Everything is lazy

Nothing in this backend ticks. There is no background worker advancing
resources, no job completing builds, no scheduler the world depends on. Every
piece of time-dependent state is stored as a value plus the instant that value
was last true, and the current answer is computed when someone asks.

A settlement's resources are a stock, an hourly rate and a timestamp
(`ResourcePool`). Its current wood is `stock + rate x hours-since-settled`,
clamped to storage capacity. A build order is a completion instant; it is done
when that instant has passed. Terrain is a pure function of the world seed
(`TerrainSampler`), so it is not stored at all.

This is the one design idea worth keeping wholesale from `legacy/browsergame` —
its `EntityResources` did exactly this — and it buys three things:

- **Downtime is harmless.** A process that was dead for six hours comes back to
  a world exactly as far along as the clock says. There are no missed ticks to
  reconcile because there were never any ticks.
- **An idle world costs very little.** Settling stays a read-time calculation, so
  a world nobody looks at is never recomputed on a timer. The only standing work
  is the due schedulers (see "Due schedulers"): one index of the next due instant per
  world, rescanned every 10 minutes, which wakes the same settle code a read would
  have run. Cost scales with what is actually due, not with world size.
- **Offline players are not special-cased.** Someone returning after two days is
  one subtraction away from the right answer.

### The stock is only written when it changes

Reading is not settling. `ResourcePool.At(now)` is pure — it returns an amount
and leaves the pool untouched — so a request that merely displays a settlement
produces no new pool and therefore nothing for the database to save. The type
is immutable, which makes this structural rather than a convention: only
`TrySpend`, `Deposit` and `WithRate` return a changed pool, and each of those is
a real state change that has to be persisted anyway.

`Settlement.SettleTo(now)` follows the same rule for the queue. It returns
`Changed = false` when no order was due, and the caller skips the write.

The consequence to keep in mind when adding to this: **do not settle on a read
path**. If a new endpoint calls `SettledTo` just to get a number, it has turned
every page view into a database write.

### Ordering matters when the rate changes

`WithRate` settles *before* applying the new rate, so the hours already elapsed
accrue at the old one. Skipping that would let a finished lumberjack
retroactively produce for the hours before it existed. Likewise `TrySpend`
settles before deducting — the legacy version read its clock twice while doing
this and silently dropped whatever accrued in between.

## Pausing a lazy world

Because nothing ticks, a pause cannot be implemented by stopping a worker —
there is no worker to stop. Worse, to a stored timestamp, six hours of
deliberate pause and six hours of unplanned outage are indistinguishable.

So a pause is a change of **clock**, not of rules. Every timestamp the domain
stores is a *game* instant, and `GameClock` is the only thing that knows about
wall time:

```
gameTime(wall) = wall - accumulatedOffset      // running
gameTime(wall) = frozenAt - accumulatedOffset  // frozen (constant)
```

Freezing makes every lazy computation downstream measure zero elapsed hours,
without any of them knowing pauses exist. Nothing in `ResourcePool` or the build
queue has a special case for it. Game time stays monotonic and continuous across
a freeze, so a build with eight minutes left when the world stops has exactly
eight minutes left when it comes back, however long the stop lasted.

Two things can be suspended independently — the passage of time, and the
acceptance of new commands — which gives four states:

| State | Time advances | New commands | For |
|---|---|---|---|
| `Running` | yes | yes | normal play |
| `Paused` | no | no | holding a round between sessions |
| `Locked` | yes | no | winding a round down; migrating underneath a live world |
| `Maintenance` | no | no | operational work, surfaced to players as maintenance |

`Locked` is the interesting one: queued work still completes and resources still
accrue, but nothing new can be started. `Maintenance` is mechanically the same
freeze as `Paused`, kept distinct so it can be shown differently and because
resuming from it normally credits grace.

### Grace

`Resume(now, grace)` credits extra time on top of the freeze, pushing every
deadline further out — for maintenance that ran long.

`AddGrace(span)` does the same without a state change, which is the fix for the
*opposite* problem: an outage nobody paused for, where the world kept accruing
while players could not act. Handing the time back undoes the progress they
never got to use.

Grace can only ever give time back; a negative value is rejected rather than
silently stealing progress.

Note what grace does and does not do. It moves game time backwards, which
delays everything still to come — a queued build takes that much longer in wall
terms, and production resumes only once the credited time is served. It does
**not** claw back what a settlement already banked: `ResourcePool.At` floors at
the last settled stock when asked for an earlier instant, so a player never
watches resources disappear. Grace is a delay, not a confiscation.

## Push stream

`GET /api/v1/worlds/{worldId}/events` is a server-sent event stream per (world, owner). It carries invalidations only,
never data: the client refetches through the existing endpoints. The caller is resolved like the report endpoints
(`X-Owner-Id` or the signed-in account's realm; 400 / 403 / 404 otherwise). It starts with `resync`, sends a `ping` after
25 s of quiet (both carry the server's clock, unix ms, as their data; the client keeps its offset to it and projects army
legs, e.g. the fog trail timer, with the server's time; other events have no data), and ends when the JWT or the API key it was opened with expires (a request whose JWT has already run out
gets a 401 before streaming; the client refreshes the token once and reconnects). Limits: 5 streams per realm and 32 per
client address (after forwarded headers); one more is refused with a 429 and the open ones stay. An API key that is
revoked while its stream is open is not noticed; the stream ends at the key's expiry.

Event names (`PushKind`): `settlement`, `armies`, `foreignArmies`, `reports`, `renown`, `trade`, `worldSettlements`, `claims`, `camps`,
`fog` (what the owner sees and has explored: the fog window and its overview), `world` (a setting of the world that clients show
changed, today its asset pack and dates; a world broadcast, only when a value really changed, nudges no scheduler) and `resync` ("refresh everything", also sent
when a subscriber's queue of 64 overflowed). `foreignArmies` is published by the army scheduler's sight items and by
`GuildService` when a treaty is made or broken and when a member of a guild with a treaty joins, leaves or is kicked (to the partner guilds' realms); owner `foreignArmies` events are throttled to one per second per (world,
owner), the first immediate and later ones folded into one trailing event.

Island subscriptions: a building or settlement change is announced as a `worldSettlements` island broadcast (`PushEvent.IslandId`
set, no owner), a change of an island's stored claim coverage (who holds which hex) as a `claims` island broadcast (throttled like `worldSettlements`, nudges no scheduler), and a camp change (a camp state write, a tower or Longhouse built or changed, a camp's due instant) as a `camps` island broadcast of the camp's island (throttled to one per 30 s per (world, island); `camp_states` has no island column, so `CampService.UpsertStateAsync` sets the unmapped `CampStateEntity.IslandId` the outbox reads, and a row written without it throws); all three are delivered only to the streams subscribed to that island; the owner's own `worldSettlements`, `settlement` and `renown`
events stay owner events, and the other broadcasts (`trade`, guild changes, `resync`) still reach every stream of the world. The sight scanner's `camps` events stay owner events. A stream
subscribes to the islands of the caller's own settlements plus those in its optional `islands` query (comma-separated island ids, at most
256; more, or an id that is not a GUID, is a 400) that the caller has seen (`ExploredAreaService.SeenIslandIdsAsync`); an island not seen is
dropped silently. The stream opens and sends its first `resync` without waiting for that check: it runs beside the stream, and until it is done the subscription holds the island broadcasts of the requested islands (`IEventBus.Subscribe` `pendingIslands`, settled by `IEventSubscription.ResolvePending`), then delivers the held ones of the seen islands in order and drops the rest (all of them when the check fails). The set is fixed once that is done, so the client reopens the stream when the islands it shows change. The reads
`GET /worlds/{id}/settlements`, `/rival-buildings`, `/walls`, `/camps` and `/claim-holders` take the same `islands` query and return rivals only on the requested seen islands
(every seen island when it is absent; an empty value asks for none); `/settlements` always lists the caller's own settlements too. `/camps` reads the layout, the state rows and the buildings (`CampService.LoadRealmAsync`) of the returned islands only; `islandId` still narrows it to one island, and the pinned plot suggestion's island counts as seen.
Over pg_notify the island is a fifth element of an event (`["<world>","<owner|null>","<kind>",1|0,"<island>"]`), left out when there is none.

Phase 1 removed the reports poll, phase 2a the renown and trade polls (trade deliveries and offer expiry are now settled by
the settlement due scheduler, which publishes `trade`), phase 3 the live poll (settlements, armies, camps, fog) and the 30 s fog
overview poll: live mode polls nothing. The client refetches the fog overview on `fog`, `armies` and `resync`, and the fog
window also at the next hex an army of its own or a guildmate's crosses inside it (the server publishes no event per hex; the
window is refetched at least 1 s apart). The client projects the renown total from `perHour`
between refetches. `worldSettlements`, `claims` and `trade` broadcasts are throttled to one per 5 s and `camps` broadcasts to one per 30 s per
world (leading edge immediate, later ones folded into one trailing event); a `worldSettlements`, `claims` or `camps` island broadcast (below) is throttled the same way per (world, island). The other owner events are never throttled. The reports badge on the `/docs` pages loads on mount
only and is not refreshed by the stream.

How an event gets out:

- `IEventBus` routes by world and owner; a `null` owner is a world broadcast. `Push:Bus` picks the implementation (below).
- Services never publish straight to the bus. They add events to the context's `db.Outbox` (one outbox per context:
  world and account). A `PushOutboxInterceptor` (an EF `SaveChangesInterceptor`) hands them over after a successful
  `SaveChanges`; inside a unit of work they wait for the commit and are dropped on rollback; a failed save keeps them
  for the save that follows (a caller may catch the failure and save again), and a context disposed with events waiting
  takes them along. A unit of work commits both contexts (world first, then account) before either publishes, so a
  client that refetches on a push sees the account rows too; then the world's, then the account's events go out. If the
  account commit fails after the world commit, the world's events (and after-commit actions) still go out, the
  account's are dropped. In each context the events are published before the after-commit actions run. Row changes that always mean an event (new reports, settlements, trade offers,
  camp rows) are derived from the change tracker in the same interceptor.
- `ExecuteUpdate` bypasses the change tracker: add the event and call `db.Outbox.PublishNow()` after it.
- The shared settle path (`LinkedGroupSession.WriteBackCore`) publishes only when something was really due. A read that
  finds nothing to settle must publish nothing, otherwise the client's refetch would trigger itself.

Bus (`Push:Bus`): `PgNotify` (default in `Bjarnoy.Api/appsettings.json`) or `InProcess` (the API integration test factory and
the unit tests; synchronous delivery, `RecordingEventBus` decorates whichever bus is registered).

- `PgNotifyEventBus.Publish` only queues: one sender loop (`PgNotifySender`, bounded queue of 10,000) sends the events with
  `SELECT pg_notify(@c, @p)` in an `NpgsqlBatch` on a pooled connection (`Application Name=bjarnoy-push-send`), after the
  commit that made them true (outbox semantics unchanged). The publisher delivers nothing locally.
- `PgNotifyListener` holds a dedicated, unpooled connection (`bjarnoy-push-listen`, keepalive 15 s) that `LISTEN`s on the
  channel `bjarnoy_push` (`Push:Channel`) and runs every received event through the node's `InProcessEventBus`: nudges for the
  due schedulers (`DueNudges`, so a nudge from one node reaches the schedulers of every node; the `Nudge` flag travels in the
  payload), the throttles (receiving side only: a client gets at most one leading and one trailing event per window however
  many nodes publish) and delivery to the local streams. Stream limits stay per node.
- Payload: `{"v":1,"n":"<node>","t":<unixMs>,"e":[["<world>","<owner|null>","<kind>",1|0[,"<island>"]],...]}`, packed below 7,500 bytes
  (PostgreSQL refuses 8,000), split above. An unknown `v` or an unreadable payload is counted, logged and answered with a
  `resync` for the worlds it names (all local worlds when none can be read) and a rescan by the schedulers.
- Failures: the listener reconnects at once, then with a backoff of 1 s doubling to 30 s; once LISTEN is back after a failure
  the schedulers rescan every world (`DueNudges.NotifyAllWorlds`, still held to the scan interval) and every local stream gets
  a `resync`. The first successful LISTEN raises the same signal, because streams can open before it completes. When a send fails the sender retries the batch with the same
  backoff while the queue fills; what overflows is dropped and, after the next successful send, one `resync` broadcast per lost
  world is sent. On shutdown the queue is flushed for up to 2 s. A crash between commit and NOTIFY loses those events; the next
  event, a reconnect `resync` or the 10-minute reconcile covers it.
- LISTEN needs a direct or session-pooled connection: behind a transaction-pooling PgBouncer the listener would never hear
  anything. The listener must use the primary (a NOTIFY can beat a read replica's replay).
- Metrics (meter `Bjarnoy.Push`): `notify_sent`, `notify_bytes`, `notify_failures`, `send_queue`, `events_lost`,
  `listener_connected`, `listener_reconnects`, `notify_received`, `payload_rejected`, `notify_lag` (`origin` self or other),
  `events_delivered`; `events_published` is counted once per event in the cluster, by the publishing node.
- Health: the check `push-bus` is Degraded (not Unhealthy, not tagged `live`) when the listener has been down for more than 30 s.
- Until the `world-worker` exists, extra API replicas set `DueSchedulers__Enabled=false`; one node runs the schedulers.

Adding a publisher: call `db.Outbox.Add(worldId, ownerId, PushKind.X)` (or `AddBroadcast`) in the service method that
writes. Every mutating endpoint needs a test that the event is published: use `RecordingEventBus` (`factory.Events`) in the
integration tests, see `PushPublishTests`. Metrics are in the `Bjarnoy.Push` meter.

### Due schedulers

Lazy settling means nothing happens until somebody reads. To push an event when something becomes due without a client
reading (a build finishing, a shipment arriving), a `DueScheduler<TSource>` (`BackgroundService`, `Bjarnoy.Infrastructure/Scheduling`)
keeps an in-memory index of the next due instants per world and, when one passes, runs the same settle code a read would
and publishes the resulting events. It never settles by any rule of its own.

- An `IDueSource` has `ScanAsync(worldId, ownerId?)` (which items will become due, as `DueItem(kind, key, dueAt)`) and
  `ProcessAsync(worldId, item, gameNow)` (settle it; return a replacement item if the next step is known).
  `SettlementDueSource` covers build, train, feast, starve, linked (pooled food of a linked realm), decay, shipment,
  lostshipment, offer and camp items; settle paths are `SettlementService.GetGroupAsync` (all realm kinds), `TradeService.SettleDeliveriesAsync`,
  `SettleExpiriesAsync`, and a `camps` broadcast for camps.
- Triggers: a 30 s wake cap, a full rescan every 10 minutes (reconcile) and nudges from the bus (`DueNudges`): an owner event
  rescans that owner; a `resync` or a `trade` or `camps` broadcast rescans the world, at most once per 10 s (a
  `worldSettlements` broadcast and the scheduler's own camp announcement nudge nothing, army events do not nudge the settlement
  scheduler). Worlds whose clock `FreezesTime` are skipped; Locked worlds run.
- Per item: its own scope, `ConcurrentWriteExecutor` for the write, `ChangeTracker.Clear`; at most 200 items per world and
  iteration; failing items back off from 5 s to 5 min. Worlds are isolated from each other's failures.
- `LinkedStore.NextEventAt()` and `CampState.NextChangeAt` are the pure predictions; `LinkedStore.SettleTo` steps by the same
  `NextEventAt`. Feast ends, decay and a lone settlement's starvation are predicted from their rows with the same domain
  functions, and the scan of several settlements on one island is not a link: it loads them at their latest `SettledAt`, adds a
  `linked` item only for a real component and a `starve` item for each member that is in none. A prediction can still be
  wrong; an item that is due again right after it was settled backs off and counts in `.stuck`.
- Config: `DueSchedulers:Enabled` (default true; the API integration test factory sets it false, `DueSchedulersEnabled = true`
  turns it on). Tests call `ProcessWorldAsync(worldId)` of the scoped service or `DueEngine.IterateAsync` with a `FakeTimeProvider`.
- Metrics, meter `Bjarnoy.Scheduling` (tag `scheduler`): `bjarnoy.due.settled` (kind), `.conflicts`, `.failures`, `.stuck`,
  `.wakeups` (reason due, cap, nudge), `.lag` (game seconds late), `.scan_duration` (scope full or owner), `.pending` (gauge).

The army scheduler (`ArmyDueSource`, scheduler name `army`, no second loop) uses the same engine. `ScanAsync` loads the
world's in-field armies, gatherings, guild relations, camps, docks and risen land and takes each army's next instant from the
pure `Bjarnoy.Domain.Armies.ArmyDue.NextAt`, which composes the existing predictors (`Army.SettleTo` edges, `Army.StarvesAt`,
`MovementOccupancy.EarliestMeeting`, `CampAmbush.FindEarliest`, `WallEncounters.FindEarliest`, `Movement.RisenLandEncounterAt`,
`BeachCamp.ScaledBuildDuration`). Kinds: `battle` (attack and raid arrival), `hunt`, `found`, `camp` (arrival plus build time),
`support`, `arrive`, `join`, `turn`, `fold` (return home), `starve`, `field` (field battle), `ambush`, `wall`, `risen`, `gather`
(gathering departure). Every army kind settles through `ArmyService.SettleDueAsync(worldId, armyIds, now)` (each army in its
own executor attempt, then `SettleAndFoldAsync` and `SaveAsync`, which publishes); `gather` uses `SettleDueGatheringsAsync`.
Field-battle pair times are cached in `ArmyDueCache` keyed by both armies' `Version`, after a route bounding-box and
time-window prefilter. An army owner event rescans that owner; `resync`, `camps` and `worldSettlements` broadcasts rescan
the world (a wall encounter for an already-standing wall is due at once).

Sight (`SightIndex`, `SightScanner`, phase 3; `docs/plans/push-channel-phase3.md`): the same scans also fill a per-world index of
the sight groups (`SightGroups`: a guild, or an owner alone), their standing sight (`RealmSight`: settlement and connected
tower rings), the armies in the field with their active leg, the fog chunks they touch, the unseen islands and the rival claim
zones. Only the scheduler writes it; request paths never read it. Items: `sight` (key armyId; due at the next instant the
army enters, crosses an edge inside, or leaves somebody's sight, `ArmySight.Next`; publishes `foreignArmies` to the viewers
before and after), `seen` (an indexed army's `Version` changed or it vanished: `foreignArmies` to the groups that saw its old
or see its new position), `explore` (the army's disc reaches an unseen island or a rival zone: `camps` or `worldSettlements`
to its group) and `vision` (a group's standing sight or members changed: `foreignArmies`, `fog`, `camps`, `worldSettlements`
to the old and new members). They write nothing: they publish straight through `IEventBus` with `Nudge: false`, outside
`ConcurrentWriteExecutor`, and `fog` never nudges a scheduler. Metric `bjarnoy.sight.published` (tag `kind`). A guild change
reaches the index with the world rescan its broadcast causes, so a membership change takes effect with up to 10 s lag.

`ArmyEntity.Version` and `CampStateEntity.Version` are concurrency tokens, bumped in `GameDbContext.BumpConcurrencyTokens` like
`SettlementEntity.Version` (a changed unit stack counts as a change of its army). Two settles of the same army, a request and the
scheduler, race on them: the loser retries in `ConcurrentWriteExecutor`, sees the army already settled and writes nothing, so a
hunt or an ambush yields exactly one report. The `camp_states` primary key violation is retryable
too (two settles creating the same camp state).

Adding a due kind: add the item to `SettlementDueSource.ScanAsync` (or a new `IDueSource` registered with
`AddDueScheduler<T>` for another scheduler such as the army one), settle it in `ProcessAsync` through the existing service
method, make sure that method publishes through `db.Outbox`, and add a scenario to `DueSchedulerTests`. Not covered by
the settlement source: ownerless-building decay (the 15-minute `RealmStateHostedService` handles it). Shipments whose
destination was deleted are a `lostshipment` item (`TradeService.SettleLostShipmentsAsync` for the sender, due at `ArrivesAt`).

## API

`/api/v1/…`, with an OpenAPI document and a Scalar UI at `/scalar` in
development.

| Route | Description |
|---|---|
| `GET /api/v1/worlds` | list worlds (minimal: name, status, joinability, player count, free slots; creating one is admin-only via `POST /api/v1/admin/worlds`; worlds still being created or failed are left out for non-admins) |
| `GET /api/v1/worlds/{id}` | one world |
| `GET /api/v1/worlds/{id}/islands` | its islands: name, centre, tile count, giants, camps (only for islands the caller has seen), Utgard walls and Jötun towers. No tiles and no start positions: those are big and only change on a reseed, so they have their own cached endpoints below. Not cached (camps and walls change); the query leaves the bog, river and start-position columns out of its `SELECT` |
| `GET /api/v1/worlds/{id}/terrain-chunks` | manifest of the islands' river and bog tiles: chunk size, chunk count and each chunk's ETag |
| `GET /api/v1/worlds/{id}/terrain-chunks/{n}` | the river and bog tiles of chunk `n`: the `64n`-th to the `(64n + 63)`-th island of the listed islands in index order (wasted islands are filtered out first, by the same hiding rule as `/islands`, so this is not index `64n` to `64n + 63`), same tile shapes as before. Serialized and gzipped once per world and kept in memory (serving a chunk reads only the world row by primary key, for the endboss state that decides the wasted-island hiding, and no island data), sent with `Content-Encoding: gzip`, `ETag` and `Cache-Control: no-cache`; a matching `If-None-Match` answers `304`, a client without gzip gets it decompressed |
| `GET /api/v1/worlds/{id}/start-positions` | every island's founding plots, cached and sent the same way |
| `GET /api/v1/worlds/{id}/tiles?qMin=&qMax=&rMin=&rMax=` | terrain for a window |
| `POST /api/v1/worlds/{id}/settlements` | found a settlement on a start position |
| `GET /api/v1/worlds/{id}/settlements` | settlements in a world the caller can see (their own plus explored rivals'); `mine` marks the caller's own. Every longhouse is listed (the map draws them), each with `realmId` (the oldest member of its linked realm) and the realm's name |
| `GET /api/v1/worlds/{id}/settlements/mine` | the caller's settlements for the switcher: one entry per linked realm (the oldest member) |
| `GET /api/v1/settlements/{id}/view` | a rival's fog-gated read; `name` is the linked realm's (oldest member's) |
| `POST /api/v1/worlds/{id}/state` | pause, lock, maintain or resume a world |
| `GET /api/v1/settlements/{id}` | a settlement as of now, completing what its queue owed; owner only. `realm` lists every settlement of its realm (the owner's settlements on that island, itself first) with the connected claim discs the chain rule gives each (`ConnectedRealm`, economy.md section 5); the live client draws the realm's border from it. For the oldest member of a linked realm the read is the whole realm: pooled stock, summed construction slots, every member's buildings, the merged queue; a newer member's read has its own buildings and garrison, the pooled stock and `realmId` of the oldest (the client redirects to it). `linkedMemberIds` lists the group |
| `POST /api/v1/settlements/{id}/builds` | queue a building |
| `GET /api/v1/buildings` | the catalogue: costs, durations, allowed terrain |
| `GET /api/v1/conversations` | the caller's conversations (guild chat, groups, direct chats), newest message first; unread per row |
| `GET /api/v1/conversations/unread-count` | unread messages over all conversations |
| `POST /api/v1/conversations/direct` | the direct chat with another player, created on first use |
| `POST /api/v1/conversations/groups` | start a group (members of the caller's guild and of allied guilds, at most 20 with the caller), or get the existing one for the same members |
| `POST /api/v1/conversations/report-previews` | the cards a message with these reports would show (same builder as the message list, same checks as sending, at most 10); nothing is sent |
| `GET /api/v1/conversations/group-candidates` | the players a group may be started with: members of the caller's guild and of guilds allied to it, with their guild's tag; 403 without a guild |
| `GET /api/v1/conversations/{id}` | one conversation, with every member |
| `DELETE /api/v1/conversations/{id}/members/me` | leave a group |
| `GET /api/v1/conversations/{id}/messages` | the messages, newest first, with shared report cards |
| `POST /api/v1/conversations/{id}/messages` | send a message, optionally with shared reports |
| `POST /api/v1/conversations/{id}/read` | mark the conversation read |
| `GET /api/v1/conversations/{id}/attachments/{attachmentId}` | a shared report in full, from the sharer's side |
| `POST /api/v1/messages/{id}/report` | report a message to moderation |
| `GET /api/v1/admin/reports` | the moderation queue (Admin only) |
| `POST /api/v1/admin/reports/{id}/resolve` | resolve or dismiss a report (Admin only) |
| `GET /api/v1/info` | version, commit and branch this deployment was built from |
| `GET /health`, `GET /alive` | readiness and liveness |

Versions are literal path segments rather than a `{version:apiVersion}` route
parameter. Both work, but only the literal form yields concrete paths in the
OpenAPI document, which is what the frontend generates its typed client from:

```bash
npx openapi-typescript http://localhost:5180/openapi/v1.json \
  -o src/frontend/src/api/schema.ts --enum
```

`GET /api/v1/buildings` also has a frontend-only fallback: the tech-tree page
(`/docs/tech-tree`) needs to render without a backend in demo mode, so
`src/frontend/src/data/building-catalogue.json` is a committed snapshot of
that endpoint's response, regenerated the same way against a running backend:

```bash
node scripts/export-catalogue-data.mjs
```

Run it whenever `BuildingCatalogue.cs` changes. Same manual/at-build-time
policy as the codegen above — nothing regenerates it automatically.

The same response is the client's only source for where a building may stand and
where the build ring lists it: `ringCategory` and `ringOrder` (the ring group and
the position in it), `allowedTerrain`, `requiresCoastalWater`, `alsoOnCoastalWater`,
`requiresBogKinds`, `alsoOnBogKinds`, `lakeShoreKinds`, `requiresRiverShapes`,
`excludedRiverVariants` and `newPlacementDisabled`. `stores/buildingCatalogue.ts`
registers them in `lib/map/placementRules.ts` when the catalogue loads; the ring
(`useBuildRing.categoriesFor`), demo placement (`WorldModel.placeBuilding`) and the
building modal read them from there, so a new building, terrain or bog rule is a
`BuildingCatalogue.cs` change plus a regenerated snapshot, with no client table to
edit. The per-hex rules that depend on the world (river shape and curve, island soil,
wall and bridge placement, locks) stay in the client.

The health endpoints are only mapped outside development when
`ExposeHealthChecks` is set; the container image sets it, since an orchestrator
needs to probe them.

`GET /api/v1/info` answers with what the build stamped into the image —
`deploy/Dockerfile`'s `GIT_COMMIT`/`GIT_BRANCH`/`BUILD_VERSION`/`BUILT_AT` build
args, surfaced as `Build:*` configuration (`BuildInfoOptions`) so a `docker run
-e Build__Commit=…` can still correct them.

Every field has fallbacks, so a deployment that passes nothing still identifies
itself (`BuildInfo` resolves them, most authoritative first):

| field | build arg | then | then |
|---|---|---|---|
| `commit` | `GIT_COMMIT` | `Build:RuntimeCommit` — Coolify's `SOURCE_COMMIT`, from the runtime environment | the SDK's `+sha` on `AssemblyInformationalVersion`, present only when built from a checkout |
| `version` | `BUILD_VERSION` | the assembly's version, which `Directory.Build.props` reads out of `.release-please-manifest.json` | |
| `builtAt` | `BUILT_AT` | the published assembly file's timestamp | |
| `branch` | `GIT_BRANCH` | | |

Two of those exist because the obvious source is unavailable where it matters.
Coolify keeps `SOURCE_COMMIT` out of the build unless asked — a build arg that
changes on every push invalidates the Docker cache — but writes it into the
runtime environment unconditionally, so the compose stack reads it there and
needs no setting turned on. And nothing can produce a build timestamp or a
version in a compose file at all, so both come from the artifact itself.

A commit baked into the image still wins where there is one: it describes the
bits that are running, while the runtime value only describes what the platform
believes it started. Anything no source can answer reads `"unknown"` rather than
a guess — a wrong commit is worse than an absent one when the question is
"is this the build I just pushed?". Fields read `"unknown"` when nothing
stamped them, which is what a plain `dotnet run` reports. It exists because
several branch deployments running side by side make "which commit is this one?"
a real question. Who may read it, and whether the Scalar API reference is
served at all, follow the same rule (`DiagnosticsOptions`): **open on a branch
build, closed on a production one.** A build is production unless it can prove
otherwise — `main`, a `v*` release tag, and a build that never got stamped all
count as production, since guessing "not production" would open a debugging
surface on exactly the deployment that must not have one. A branch deployment is
therefore debuggable the moment it comes up, with nothing to configure.

A Coolify **preview** deployment counts as production by that rule, because
Coolify reports the application's branch (`main`) rather than the PR's — the
override below is how a preview gets its API reference back. See
`deploy/README.md`.

Override per deployment when needed:

```bash
Diagnostics__PublicBuildInfo=true      # serve /api/v1/info to anyone
Diagnostics__ExposeApiReference=false  # keep /scalar closed on a branch build
```

Runtime configuration rather than a build-time switch on purpose: baking it in
would mean two images differing by a boolean, and no way to close a surface on a
running deployment without waiting for a rebuild.

## User activity tracking

Two things are tracked per user: a **last-active timestamp**
(`UserActivityEntity`, one row per user, overwritten in place) and **session
windows** (`UserActivitySessionEntity`, a `StartedAtUtc`/`LastSeenAtUtc` pair
per burst of activity — a ping within `GapThreshold` of the previous one
extends the current session in place; a later one opens a new row).

Three things feed it, from most to least authoritative:

- `UserActivityEndpointFilter`, applied to every authenticated route. It is
  transparent to an anonymous request and, like `ActiveUserEndpointFilter`,
  never fails the request it rides along on — a tracking failure is logged
  and swallowed, not rethrown.
- A hook in `AuthService`'s refresh-token exchange, since that resolves a
  user id from a DB-backed token rather than a validated JWT and so is not
  covered by the endpoint filter.
- The frontend's `useActivityHeartbeat` composable (mounted from `App.vue`),
  which pings `POST /api/v1/activity/heartbeat` every ~5 minutes while the
  tab is visible and the user is authenticated. This is optional and
  best-effort: it only closes the gap where a logged-in user has a tab open
  and focused but isn't triggering any other API call — the other two
  signals cover everything else.

All three go through the same `IUserActivityTracker` (`UserActivityService`),
so there is one code path and one session-boundary rule.

`TrackAsync` does not touch the database. It records the ping in
`UserActivityBuffer`, a singleton in-memory dictionary that keeps, per user, the
first and the last instant seen since the last flush. `UserActivityFlusher`
writes the buffer in one batch: it loads the affected users' `UserActivityEntity`
rows and their newest session rows with one query each, applies the rules above
(`LastActiveAtUtc` only moves forward; a session is extended when the batch's
first ping is within `GapThreshold` of its `LastSeenAtUtc`, otherwise a new
session opens) and commits once. Nothing is queried when the buffer is empty.
If the write fails (a database error, or another API node inserting the same
user's row first), the entries go back into the buffer and the next flush
retries them.

`UserActivityFlushHostedService` runs the flusher every `FlushInterval` and once
more on graceful shutdown, so a clean stop loses nothing. The buffer exists once
per API node and is lost on a crash or kill: at most one `FlushInterval` of
last-active data. Only the admin statistics read this data, so that loss is
accepted. `UserActivity:FlushEnabled=false` switches the hosted loop off (the
integration test host does, and calls `UserActivityFlusher.FlushAsync` by hand).

### Configuration

`UserActivityOptions`, bound from the `UserActivity` config section (same
convention as `JwtOptions`):

| Option | Default | Meaning |
|---|---|---|
| `GapThreshold` | 30 minutes | How long a gap between pings still counts as the same session. |
| `FlushInterval` | 60 seconds | How often the in-memory pings are written to the database in one batch. A crash loses at most this much last-active data. |
| `RetentionDays` | 180 days | How long a session row survives before `UserActivityRetentionService` may prune it. |

Override any of them the usual way, e.g. in `appsettings.json` or via
environment variables:

```json
{ "UserActivity": { "GapThreshold": "00:15:00", "RetentionDays": 90 } }
```

`UserActivityRetentionHostedService` sweeps hourly and deletes sessions past
`RetentionDays`; it never touches `UserActivityEntity`, which has no age to
prune — it is just overwritten by the next flush. Per this repo's CLAUDE.md,
the batching and the retention sweep are real production behavior, not a
branch on whether this is a test run: a test that wants to see the write calls
`UserActivityFlusher.FlushAsync` and moves time with the injected `TimeProvider`.

### Admin UI and endpoints

The admin UI lives at `/admin/activity` (`AdminActivityView.vue`, alongside
the other `/admin/*` tabs — see `AdminLayout.vue`), showing an aggregate
active-users chart (`ActivityChart.vue`, Chart.js), a paged users table sorted
by last-active, and a per-user drill-down into session windows. All three
endpoints live under `/api/v1/admin/activity` and require the `Admin`
authorization policy:

| Route | Returns |
|---|---|
| `GET /admin/activity/summary?from=&to=&bucket=day\|hour` | Distinct active-user counts per time bucket (max 92 days for `day`, 7 for `hour`). |
| `GET /admin/activity/users?page=&pageSize=&sort=` | Every non-system user, paged and sorted newest-active-first, including users who have never been tracked (`lastActiveAtUtc: null`). |
| `GET /admin/activity/users/{userId}?from=&to=` | One user's session windows in the range, plus session count and total active duration. |

### Comparing `DateTimeOffset` in memory

The services here were written when SQLite was still a supported provider,
whose EF Core provider cannot translate a relational comparison (`<`, `>=`,
`ORDER BY`, ...) on a `DateTimeOffset` column. PostgreSQL has no such limit; the
workaround is still in place and can move into SQL. It shows up in three places
in this area:

- `UserActivityService` orders sessions by `Id` (a UUIDv7, sorting
  chronologically anyway) instead of `LastSeenAtUtc` to find the session to
  extend.
- `UserActivityQueryService` (bucketed summary, users-by-last-active sort,
  per-user session windows) and `UserActivityRetentionService` (the
  retention cutoff) both pull the rows a translatable predicate — an
  equality filter, or none at all — can select, then do the actual
  date/time comparison, sort, or delete-id selection **in memory** once the
  rows are materialized. The eventual write (if any) is a set-based
  operation keyed on the resulting id list, so it's still one query, not a
  per-row loop.

The same "load, then compare/order in memory" idiom already existed before
this feature (`WorldService.TriggerDueEndbossesAsync`); it is now used in
three places here too.

## The image

`deploy/Dockerfile` builds the Vue app, copies it into the API's `wwwroot`
**before** `dotnet publish`, and publishes the result. One container serves both
the app and the API it talks to, so a browser hits a single origin and there is
no CORS to configure.

The ordering is load-bearing: `MapStaticAssets` serves from a manifest generated
during publish, so a frontend copied in afterwards is invisible to it — every
hashed asset 404s — and loses its precompressed `.br`/`.gz` variants.

```bash
git submodule update --init            # the tile art the frontend imports
docker build -f deploy/Dockerfile -t bjarnoy .
docker run --rm -e Database__ConnectionString="$db" bjarnoy --migrate
docker run --rm -p 8080:8080 -e Database__ConnectionString="$db" bjarnoy
```

The image has no database of its own: `$db` is a PostgreSQL connection string,
`Host=…;Database=…;Username=…;Password=…`. `deploy/docker-compose.yaml` wires
one up.

Two things in the build are easy to miss:

- The frontend is built with `VITE_DEMO_MODE=false` (a `--build-arg`, so a
  demo-only image is still one flag away). Its default is *on*, since
  `npm run dev` has no backend behind it — and an image built that way would
  serve a self-contained simulation that never calls the API next to it.
- The runtime stage installs two things the aspnet base image lacks. `curl`,
  so the image's `HEALTHCHECK` has something to probe `/health` with — that is
  what `depends_on: service_healthy` and an orchestrator's status both read.
  And `libfontconfig1`, which SkiaSharp's `libSkiaSharp.so` links against:
  without it the fog-chunks endpoint is the one thing that 500s in a container
  and nowhere else, reporting `/app/liblibSkiaSharp: cannot open shared object
  file` — a missing *dependency of* a native asset, not a missing asset. The
  image smoke test founds a settlement and fetches its fog chunk for that reason (an empty chunk is never encoded, so it has to be one with something in reach).

## Behind a proxy

Every deployment has at least one in front (Coolify's Traefik, often Cloudflare
in front of that), so the app trusts two forwarded headers — `UseForwardedHeaders`
in `Program.cs`:

- **`X-Forwarded-For`** becomes `Connection.RemoteIpAddress`. Only one thing
  reads it, `PlotReservationService`'s cap on concurrent plot reservations per
  IP; without it every visitor arrives as the proxy's own address and that cap
  becomes one budget shared by the whole internet.
- **`X-Forwarded-Proto`** becomes `Request.Scheme`. The proxy terminates TLS and
  speaks plain HTTP to the container, so otherwise the app believes every request
  is `http://` and anything building an absolute URL from it builds a wrong one —
  concretely the OpenAPI document's `servers` entry, which Scalar then fetches
  and an `https://` page blocks as mixed content.

`KnownProxies`/`KnownNetworks` are cleared, so both are trusted from wherever
they arrive. That is deliberate — the proxy topology is not fixed — and it is
only safe because nothing grants access, redirects, or sets a Secure-only cookie
on the strength of either. Anything security-sensitive would need the proxy
addresses pinned first.

One caveat worth knowing before relying on the IP: `ForwardLimit` defaults to
one hop, so with two proxies in the chain (Cloudflare, then Traefik) the address
the app ends up with is Cloudflare's edge, not the visitor's. That degrades the
reservation cap rather than breaking it, and fixing it properly means reading
`CF-Connecting-IP` or pinning the chain length.

## The compose stack

`deploy/docker-compose.yaml` is the hosted deployment: PostgreSQL, the migrator
above as a run-once container, then the app waiting on its clean exit — the
same shape `Bjarnoy.AppHost` runs locally, minus the separate frontend
container production does not have. It is written for Coolify (which deploys
each branch as its own compose project, so several branches run side by side),
but it is an ordinary compose file:

```bash
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yaml --project-directory . \
  --env-file deploy/.env up --build
```

`deploy/README.md` covers the Coolify settings, the generated secrets, and what
must stay unnamed in that file for parallel branch deployments to keep working.

Known rough edge: assets are served with `cache-control: no-cache`, so a browser
revalidates and gets a 304 rather than skipping the request entirely.
`MapStaticAssets` only marks a file immutable when it recognises the fingerprint
in its name, and it does not recognise Vite's `name-HASH.ext` form. Teaching it
that pattern would earn real immutable caching.

## External login (OAuth)

Players can sign up and log in through an external provider instead of (or next to) a password. Discord and Steam are
in; itch.io plugs into the same interface. The result of every external login is the existing
token pair (`AuthResponse` from `/auth/login`); provider tokens are used once to read the identity and thrown away.

- **Providers** implement `IExternalLoginProvider` (`Bjarnoy.Api.Auth.External`), hand-rolled over `HttpClient` (no
  external cookie scheme, no aspnet-contrib handlers). A provider is *configured* when its credentials are set;
  unconfigured ones are not listed and `start`/`callback` answer 404. Every provider also needs the public base URL
  (see **Callback URL**), otherwise it counts as unconfigured. Discord: `Auth:External:Discord:ClientId` and
  `:ClientSecret` (env `Auth__External__Discord__ClientId`, ...). OAuth2 code + PKCE (S256), scope `identify`,
  identity from `GET /users/@me` (`global_name`, else `username`).
- **Steam** (`SteamLoginProvider`) is OpenID 2.0, not OAuth: `Auth:External:Steam:ApiKey` (env
  `Auth__External__Steam__ApiKey`, a Steam Web API key; configured = key and public base URL set). The authorize URL is
  `https://steamcommunity.com/openid/login` (`checkid_setup`, `identifier_select`, `realm` = origin of the public base URL,
  `return_to` = callback + `?state=<state>`); the PKCE values of the shared flow are unused. The callback is accepted
  only if `openid.mode=id_res`, `openid.return_to` is the exact URL sent, `openid.op_endpoint` is Steam's, `claimed_id`
  matches `https://steamcommunity.com/openid/id/<17 digits>` (and `identity` equals it), Steam signed those fields
  (`openid.signed`), and Steam answers `is_valid:true` when every `openid.*` field is posted back with
  `openid.mode=check_authentication`; anything else is `providerError`. `openid.mode=cancel` is `cancelled` (the
  provider throws `ExternalLoginCancelledException`). `ProviderUserId` is the SteamID64; the display name is the
  `personaname` from `ISteamUser/GetPlayerSummaries/v2` and is empty (no name suggestion) when that call fails.
- **Flow**: `POST /api/v1/auth/external/{provider}/start` (`{intent: login|link, returnUrl?, existingOwnerId?}`;
  a bearer is required for `link`) stores a single-use `ExternalLoginStateEntity` (10 min, hashed state, PKCE
  verifier, hash of a browser nonce) and returns `{redirectUrl, browserNonce}`. The browser keeps the nonce. The provider redirects
  to `GET /api/v1/auth/external/{provider}/callback`, which resolves the identity and redirects the browser to the SPA's
  `/auth/external/done?code=<code>` (or `?error=cancelled|invalidState|providerError`). The code is an
  `ExternalLoginCodeEntity` (10 min, hashed, single use, carries the nonce hash). `POST /api/v1/auth/external/complete`
  (`{code, browserNonce, userName?}`) exchanges it. The nonce must match the one from `start`, otherwise 400
  `invalidCode` and the code stays usable: whoever merely holds a code (it travels in a URL) cannot complete it, so an
  authorize URL approved in a victim's browser cannot log the attacker in or link the victim's identity to the
  attacker's account. A `link` code can additionally only be completed with a bearer of the account it was started for
  (401 `authentication_required` without one, 403 `forbidden` for another account; the code stays usable).
  Consumption is atomic (`ConsumedAt` is a concurrency token and `/complete` runs under `WithConcurrencyRetry`), so of
  parallel calls with one code exactly one succeeds and the rest get `invalidCode`; a lost unique-index race on the
  identity is `invalidCode` too, on the username `userNameTaken`. Outcomes:
  - known identity → `{status: "signedIn", auth, returnUrl}`
  - new identity without `userName` → `{status: "nameRequired", provider, suggestedUserName}`, code not consumed
  - new identity with `userName` (3–50 chars) → account created, identity linked, guest island claimed → `signedIn`
  - intent `link` → `{status: "linked", provider, returnUrl}`
  - errors (`{error}`): 400 `invalidCode`, 400 `invalidUserName`, 409 `userNameTaken`, 409 `identityLinkedElsewhere`,
    409 `providerAlreadyLinked`, 403 `accountDisabled` (banned; a banned account's link code is consumed), 401
    `authentication_required` and 403 `forbidden` (link only, see above)
- **Cleanup**: each `start` deletes expired state and code rows, looking at the oldest 200 rows of each table only
  (ids are time-ordered, the lifetime is fixed; the expiry is compared in memory).
- **Callback URL**: `https://<public host>/api/v1/auth/external/<provider>/callback`, built by `ExternalLoginUrls` from
  `Auth:External:PublicBaseUrl` (env `Auth__External__PublicBaseUrl`, the origin the API is reachable at, e.g.
  `https://bjarnoy.example`; an absolute http(s) URL, a trailing slash is ignored) and never from the request: the Host
  header and `X-Forwarded-Proto` are attacker-controlled (`AllowedHosts` is `*`, forwarded headers are trusted from
  anywhere) and OpenID 2.0 has no registered redirect URI, so a request-derived `return_to` would let an assertion issued
  for another site be replayed here. Discord's `redirect_uri` and Steam's `return_to` / `realm` all come from there; register
  the Discord one at Discord. It is a separate setting from `ApiKeys:PublicBaseUrl` (that one only builds the approval
  link and falls back to the request).
- **Provider HTTP**: each provider's `HttpClient` has a 10 s timeout (`ExternalLoginHttp.Timeout`); a failure or timeout
  is `providerError`.
- **No automatic linking** by email (accounts store none): linking happens only while logged in.
- **Accounts without a password**: `UserEntity.PasswordHash` is nullable; password login of such an account fails like
  a wrong password. `POST /api/v1/auth/password` (`{newPassword, currentPassword?}`, bearer) sets one; the current
  password is required (and checked) only if one is set; 400 `invalidPassword` otherwise.
- **Links**: `GET /api/v1/auth/external/links` → `{hasPassword, links: [{provider, displayName, linkedAt}]}`;
  `DELETE /api/v1/auth/external/links/{provider}` → 204, or 409 `lastLoginMethod` when no password is set and it is
  the only link. The check and the delete run in one transaction that first writes the user row, so parallel
  unlinks of one account are serialised and cannot remove the last two links.
- **Guest island**: the claim of unclaimed settlements/armies by the browser's `existingOwnerId` lives in
  `AuthService.CreateAccountAsync`, shared by password registration and external signup.
- `returnUrl` must be a relative path starting with `/` (not `//`, not `/\`); anything else becomes `/`.
- All of it is `ApiKeyForbidden` like the rest of the auth group. Entities: `UserExternalLoginEntity` (unique
  `(Provider, ProviderUserId)` and `(UserId, Provider)`), `ExternalLoginStateEntity`, `ExternalLoginCodeEntity`.

## Two-factor authentication (TOTP)

Opt-in per account, authenticator app only (`TwoFactorService`, `Totp`, `TwoFactorEndpoints`). RFC 6238: HMAC-SHA1, 6
digits, 30 s step, a code is accepted one step either side of the app's `TimeProvider` (±1). Codes are compared in
constant time. The newest accepted step is stored (`UserEntity.TotpLastUsedStep`) and only a later step is accepted
again, so a code cannot be replayed (nor an older one after a newer one); the store is one conditional UPDATE, so two
requests racing with one code get one success. The tracker is told about the stored step too, so a later save of a stale
`UserEntity` copy cannot write an older step over it.

- **When it is asked**: password logins only. `POST /auth/login` with 2FA on answers `200 {status: "twoFactorRequired",
  challenge}` and no tokens; without 2FA it answers the `AuthResponse` as before. Discord/Steam logins never ask
  (`AuthService.SignInAsync`). The check is `TwoFactorService.VerifyCodeAsync(user, code)` (authenticator code or an unused
  recovery code, wrong codes counted), meant to be reused by other flows (e.g. an itch.io login that wants password or TOTP).
- **Challenge**: random, stored hashed (`TwoFactorChallengeEntity`), single use, valid 5 min, burned after 5 wrong codes.
  The attempt is reserved before the code is looked at (one conditional UPDATE of `FailedAttempts`), so parallel guesses
  cannot all get through a check-then-increment: at most 5 per challenge are checked.
  `POST /auth/login/2fa` `{challenge, code}` → `AuthResponse`. Errors `{error}`: 401 `invalidChallenge` (unknown, used,
  expired, burned), 401 `invalidCode`, 429 `tooManyAttempts`, 403 `user_banned`. `/auth/login/2fa` is public (before a
  session exists); everything under `/auth/2fa` needs a bearer. All of it is `ApiKeyForbidden` like the auth group.
- **Per-account limit**: 10 wrong codes in 15 minutes (`TwoFactorFailureEntity`, every wrong code anywhere: login,
  enable, disable, recovery codes) → 429 `tooManyAttempts`, even for a right code, until the window has passed. A check
  first inserts its failure row, then counts, and gives the row back on a right code or a refusal: of any number of parallel
  requests only the first ten can see a count within the limit. A refused request also gives its challenge attempt back. The
  window is compared as unix seconds. Each new challenge deletes old
  failure rows and prunes spent challenges (oldest 200 rows).
- **Secret**: 20 random bytes, base32 in the QR/otpauth URI (`otpauth://totp/Bjarnøy:<username>?...issuer=Bjarnøy`),
  stored encrypted with ASP.NET Data Protection (`UserEntity.TotpSecretEncrypted`). The key ring is kept in the
  database (`PersistKeysToDbContext<GameDbContext>`, table `DataProtectionKeys`), so it survives redeploys and is shared by
  instances. The keys are not encrypted themselves (no XML encryptor, ASP.NET logs a warning): this protects against partial
  leaks, not against a dump of the whole database. Do not wipe that table: every stored secret becomes unreadable. The setup is app-wide, so anything else using Data Protection gets the persistent keys too (nothing else in the app did). ASP.NET's eager key-ring read at host start is removed in `Program.cs` (it would query the database before the migrations ran); the ring is read when a secret is first protected.
- **Recovery codes**: 10 per account, 10 characters of base32 shown as `XXXXX-XXXXX`, stored as `AuthService.HashToken` of
  the normalized code (spaces, dashes and case ignored), single use (`UserRecoveryCodeEntity.UsedAt`). A six-digit input
  is an authenticator code, anything else a recovery code.
- **Endpoints** (bearer): `GET /auth/2fa` → `{enabled, recoveryCodesLeft}`; `POST /auth/2fa/setup` `{password?}` →
  `{secret, otpauthUri}` (pending until enabled; a repeated setup replaces the pending secret; the current password is
  required when the account has one, 400 `invalidPassword`; accounts without one need none; 409 `alreadyEnabled`);
  `POST /auth/2fa/enable` `{code, refreshToken?}` → `{recoveryCodes}` (shown once; 409 `setupRequired`, 400 `invalidCode`;
  switching on revokes every other refresh token of the account and keeps the one named in `refreshToken`, all of them when
  it is left out; disabling leaves sessions alone). Setup and enable are conditional writes: a setup racing an enable cannot
  replace the secret that was confirmed, and recovery-code replacement, enable and disable each run in one transaction;
  `POST /auth/2fa/disable` `{code}` → 204 (authenticator or recovery code; 409 `notEnabled`);
  `POST /auth/2fa/recovery-codes` `{code}` → ten new codes, the old ones stop working.
- **Admin reset**: `POST /api/v1/admin/users/{id}/two-factor/reset` (admin, `ApiKeyForbidden`: a key cannot lower an account's protection)
  → 204, 404 for an unknown user. Clears secret, step, recovery codes, challenges and failures, revokes all the user's refresh tokens, and logs an information line with the admin and the user id (there
  is no audit table). `AdminUserResponse.twoFactorEnabled` tells the admin view whether to offer it.
- Entities and migration: three columns on `users`, tables `user_recovery_codes`, `two_factor_challenges`,
  `two_factor_failures`, and `DataProtectionKeys`.

## Not in here yet

Auth has landed (JWT access tokens + rotating refresh tokens, `Bjarnoy.Api.Auth`),
and a settlement's mutating endpoints (build, train, dispatch, recall) now
enforce real ownership — see `SettlementOwnershipEndpointFilter`/
`ArmyOwnershipEndpointFilter` in `Bjarnoy.Api.Auth`. Still missing from the
legacy design: email verification, password reset, and a `logout-all` that
revokes every refresh token (e.g. on ban/lock) rather than just the current
session's.

Scripts and agents authenticate with admin-issued API keys instead of a
session — scoped per feature, world and owner; see [api-keys.md](./api-keys.md).

World creation (`POST /api/v1/worlds`) and most read endpoints (a settlement's
full resources/garrison/queue, its battle reports) are still unauthenticated —
closing those is a separate, larger pass across the test suite's world-creation
fixtures, not folded into the ownership work above. A self-migrating app
instance (`Database:MigrateOnStartup` true — a fresh local run, or
`Bjarnoy.AppHost`) does now seed one default world if none exists at all
(`WorldService.SeedDefaultWorldIfNoneAsync`, called right after
`DatabaseMigrator.MigrateAsync()` in `Program.cs`) — that's a bootstrap
convenience so there's something to join on a brand-new database now that the
frontend no longer creates a world itself, not a step toward locking the
endpoint down.

Combat, fleets and caravans. Razing and capturing a settlement — the border
rules assume a settlement's buildings only ever appear, never disappear.

The building catalogue's numbers are a starting point for balancing, not a
finished economy.
