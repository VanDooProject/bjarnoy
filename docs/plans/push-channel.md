# Push channel: replace HUD polling with server-sent events

Status: decided, being built in phases. Phase 0 (hold test through Cloudflare + Traefik) is pending a working PR
preview; see "Phases".

## Decisions

| Topic | Decision |
|---|---|
| Transport | SSE, read with `fetch()` + `ReadableStream` so the bearer token, `X-Owner-Id` and the 401 → refresh path go through `api/client.ts` like REST. Commands stay REST |
| Server | `TypedResults.ServerSentEvents` (.NET 10). A `ping` event every 25 s (Cloudflare's proxy read timeout is 125 s). A stream opened with a JWT closes at the token's `exp`, one opened with an API key at the key's expiry; a JWT that has already expired gets a 401. At most 5 streams per realm and 32 per client address, then 429. Headers `text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no` |
| Client | Reconnects with jittered backoff. Treats 45 s without a byte as a dead stream. Reconnects when the page becomes visible again. Coalesces refetches of the same kind (~250 ms) |
| Events | Invalidations only: the event names what changed, the data comes from the existing read endpoints, so visibility rules stay in one place |
| Resume | `resync` on every (re)connect: the client refetches everything it shows once. No event ids, no server-side buffer |
| Safety poll | None. Every command has an integration test asserting it publishes; the schedulers get tests with `FakeTimeProvider` |
| Due events | Server-side for own and cross-player events alike: `SettlementDueScheduler` (build, upgrade, training) and `ArmyDueScheduler` (arrival, battle, return, sight entry), each with its own metrics. Both settle through the existing code and then publish. Web Push (PR 265) hooks into the same two |
| Foreign armies | Chunk index per world (fog chunk → viewers whose sight discs touch it). `ArmyDueScheduler` fires at chunk crossings and computes the exact entry step only for candidate viewers. Exits are handled by the client through `ForeignRouteStretch`. Interpolation stays as it is |
| Fan-out | In-process bus behind `IEventBus`. A `pg_notify` bus once a world runs on more than one node |
| Placement | Served by the `world-api` nodes; the due-event schedulers run in `world-worker` (see `per-world-databases.md`). A redeploy closes streams and clients reconnect with `resync` |

Stays as it is: the fog viewport (driven by panning, answered with 304s) and the 1 s `syncHud` tick.

## Phases

| Phase | Content |
|---|---|
| 0 | Probe endpoint on a PR preview. Hold a stream 10 min through Cloudflare + Traefik; check latency and buffering |
| 1 | Stream endpoint, auth, bus, fetch client, resync, events from REST writes and the existing hosted services. Reports poll removed; the trade, world settlements and camps polls stay (their state also changes with time or through rows that publish nothing). **Done** |
| 2 | `SettlementDueScheduler` + `ArmyDueScheduler` (arrival, battle, return). Settlement, renown and own-army polls removed. The schedulers also cover trade shipment arrival and offer expiry and camp regrowth, which removes the trade and camps polls. Building and queue changes publish, which removes the world settlements poll for those. AppHost test with two players |
| 3 | Chunk index plus sight entry in `ArmyDueScheduler`. Foreign-army poll removed. Fog overview invalidated on vision changes. Exploration publishes, which removes the world settlements poll |
| 4 | `pg_notify` bus |
