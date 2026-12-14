# Push channel: replace HUD polling with server-sent events

Status: decided, being built in phases. Phase 0 (hold test through Cloudflare + Traefik) is pending a working PR
preview; see "Phases".

## Decisions

| Topic | Decision |
|---|---|
| Transport | SSE, read with `fetch()` + `ReadableStream` so the bearer token, `X-Owner-Id` and the 401 → refresh path go through `api/client.ts` like REST. Commands stay REST |
| Server | `TypedResults.ServerSentEvents` (.NET 10). A `ping` event every 25 s, and the `resync`, carry the server's time (unix ms) as data so the client can correct its clock (Cloudflare's proxy read timeout is 125 s). A stream opened with a JWT closes at the token's `exp`, one opened with an API key at the key's expiry; a JWT that has already expired gets a 401. At most 5 streams per realm and 32 per client address, then 429. Headers `text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no` |
| Client | Reconnects with jittered backoff. Treats 45 s without a byte as a dead stream. Reconnects when the page becomes visible again. Coalesces refetches of the same kind (~250 ms) |
| Events | Invalidations only: the event names what changed, the data comes from the existing read endpoints, so visibility rules stay in one place |
| Resume | `resync` on every (re)connect: the client refetches everything it shows once. No event ids, no server-side buffer |
| Safety poll | None. Every command has an integration test asserting it publishes; the schedulers get tests with `FakeTimeProvider` |
| Due events | Server-side for own and cross-player events alike: `SettlementDueScheduler` (build, upgrade, training) and `ArmyDueScheduler` (arrival, battle, return, sight entry), each with its own metrics. Both settle through the existing code and then publish. Web Push (PR 265) hooks into the same two |
| Foreign armies | Chunk index per world (fog chunk → viewers whose sight discs touch it). `ArmyDueScheduler` fires at chunk crossings and computes the exact entry step only for candidate viewers. Exits are handled by the client through `ForeignRouteStretch`. Interpolation stays as it is |
| Fan-out | `IEventBus` with two implementations: the in-process bus (tests) and the `pg_notify` bus (`Push:Bus=PgNotify`, the default): a publish sends a NOTIFY after the commit, every node (the publisher too) hears it through LISTEN and runs it through its own in-process bus, which nudges the schedulers, throttles and delivers to its streams (`docs/plans/push-channel-phase4.md`) |
| Placement | Served by the `world-api` nodes; the due-event schedulers run in `world-worker` (see `per-world-databases.md`). A redeploy closes streams and clients reconnect with `resync` |

Stays as it is: the fog viewport (driven by panning, answered with 304s) and the 1 s `syncHud` tick.

## Phases

| Phase | Content |
|---|---|
| 0 | Probe endpoint on a PR preview. Hold a stream 10 min through Cloudflare + Traefik; check latency and buffering |
| 1 | Stream endpoint, auth, bus, fetch client, resync, events from REST writes and the existing hosted services. Reports poll removed; the trade, world settlements and camps polls stay (their state also changes with time or through rows that publish nothing). **Done** |
| 2a | Shared `DueScheduler` infrastructure and `SettlementDueScheduler` (build, upgrade and raze completion, training, feast end, starvation, realm decay, trade shipment arrival, offer expiry, camp regrowth, calm end and endgame grace). Building, build order and guild changes publish. `worldSettlements` and `camps` broadcasts are throttled per world. The renown poll goes (the total is projected client-side from `perHour`, refetched on `renown` / `resync`) and the trade poll goes. The `settlement` event also refreshes the other realms. **Stays (until 2b):** the settlement, other realms, armies, fog, world settlements and camps polls. The world settlements poll stays until phase 3 (exploration and guild-less visibility still change it without an event); the camps poll stays until phase 3 as well (a camp's state is also read through the exploration and sight rules) |
| 2b | `ArmyDueSource` on the same due-scheduler engine (attack and raid, hunt, ambush, found, camp build, support arrival, turn-around and return, stranded starvation, gathering departure, field battle, wall encounter, risen land). Armies and camp states carry a `Version` concurrency token, so two concurrent settles of one army yield one report. The settlement and other realms polls are removed; the armies poll stays (foreign armies) until phase 3, as do the world settlements, camps and fog polls. AppHost test with two players (`ArmyDuePushTests`). **Done** |
| 3 | `SightIndex` and the sight, seen, explore and vision items in `ArmyDueSource`: foreign armies are published (`foreignArmies`) to every group that sees them at each edge crossing and on exit, exploration publishes `camps` and `worldSettlements`, a change of a group's standing sight publishes `foreignArmies`, `fog`, `camps` and `worldSettlements`, a treaty publishes `foreignArmies`. New event `fog`. Owner `foreignArmies` events are throttled to one per second. The live poll (settlements, armies, camps, fog) and the 30 s fog overview poll are removed; the client refetches the fog window at the next hex an army of its own or a guildmate's walks over (`docs/plans/push-channel-phase3.md`). AppHost test `ForeignArmySightPushTests`. **Done** |
| 4 | `pg_notify` bus: `PgNotifyEventBus` (NOTIFY after commit from one sender loop), `PgNotifyListener` (dedicated LISTEN connection, reconnect with `resync` and an all-worlds scheduler rescan), nudges and scheduler events cross nodes through the same channel, throttling on the receiving side, metrics and a `push-bus` health check. `Push:Bus=PgNotify` is the default; the API test factory runs in-process. **Done** |
