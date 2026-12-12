# Push channel phase 4: `pg_notify` bus

Status: decided (D1–D4 as recommended below). Checked against `feat/push-sight-entry` at daa452bac.
Paths are under `src/backend/src/` unless they start with `docs/`, `deploy/` or `src/backend/tests/`.

Core: a new `PgNotifyEventBus` wraps the existing `InProcessEventBus`. Publishing sends a NOTIFY. Every node, the
publisher included, runs what it receives through its local `InProcessEventBus`, which keeps doing the nudging,
the throttling and the delivery to local streams.

## 1. What crosses nodes
| Flow | Path |
|---|---|
| Stream events (API writes, scheduler publishes incl. `SightScanner` with `Nudge:false`) | NOTIFY → LISTEN on every node → local `InProcessEventBus.Publish` |
| Nudges | the `Nudge` flag travels in the payload; each receiver's local bus calls `DueNudges.Notify` (no-op where no scheduler runs) |

Throttling happens only on the receiving side (each node's local bus). Publishers send every event unthrottled, so a
client gets at most one leading and one trailing event per window however many nodes publish.

## 2. Channel, payload, timing
- One fixed channel `bjarnoy_push` (`Push:Channel`), world id in the payload. With one database per world later the same
  name gives isolation; put "world → database, databases to listen on" behind a small `IPushDatabases` (one entry today).
- Payload: `{"v":1,"n":"<node8>","t":<unixMs>,"e":[["<world>","<owner|null>","<wireKind>",1|0],...]}` (source-gen JSON,
  `PushKindNames.ToWire`/`FromWire`). Batches packed below ~7,500 bytes and split above. `n` and `t` are for metrics only.
  Unknown `v` or unparsable payload: log, count, deliver a local world `resync` plus a full-world nudge (all local worlds
  when the world id can't be read).
- NOTIFY after commit, not inside the transaction: outbox semantics unchanged (publish after commit, drop on rollback).
  `Publish` enqueues into a bounded channel; one sender loop drains it with `SELECT pg_notify(@c,@p)` in an `NpgsqlBatch`
  on a pooled data source (`Application Name=bjarnoy-push-send`). Accepted gap: a crash between commit and NOTIFY loses
  those events; the next event, a reconnect `resync` or the 10-minute reconcile covers it.
- [uncertain, later] read replicas: a NOTIFY can beat replica replay; the listener must always use the primary.

## 3. LISTEN connection
- `PgNotifyListener : BackgroundService`: dedicated connection (`Pooling=false`, `Application Name=bjarnoy-push-listen`,
  `Keepalive=15`), never in a transaction; `Notification` handler decodes and publishes locally; `LISTEN`; `WaitAsync` loop.
- On failure: mark disconnected, dispose, back off (immediate, then 1 s doubling to 30 s, jitter, `TimeProvider`),
  reconnect, LISTEN, and only then raise the gap signal, in this order (the one `InProcessEventBus.Publish` uses):
  - `DueNudges.NotifyAllWorlds()`: an `All` flag drained by `DueEngine.IterateAsync`, which full-scans every world (still
    held to `NudgeScanInterval`);
  - `InProcessEventBus.ResyncAll()`: `resync` to every local subscription, unthrottled.
- The gap signal is also raised on the first successful LISTEN: streams can open before it completes, and an event committed
  in that window would otherwise be lost without a trace. Migrator mode never starts hosted services.
- PgBouncer: LISTEN needs a direct or session-pooled connection (document it).
- Send failure: retry with the same backoff while the bounded queue (10,000) fills; on overflow record the world ids and,
  after the next successful send, NOTIFY one `resync` broadcast (with nudge) per lost world. Flush on shutdown (2 s).

## 4. Self-delivery (D2)
Local delivery only through LISTEN: `PgNotifyEventBus.Publish` never touches local subscribers. One path, same order and
throttle input on every node, no dedup.

## 5. Code shape
- New in `Bjarnoy.Infrastructure/Push/`: `PgNotifyEventBus` (`Subscribe` → inner bus, `Publish` counts
  `events_published` and enqueues), `PgNotifyListener`, `PushNotifyPayload` (encode/decode/split), `PushBusOptions`
  (`Push:Bus = InProcess|PgNotify`, `Push:Channel`).
- `InProcessEventBus`: count `events_published` in `Publish` before the throttle (not counted by the inner bus in PgNotify
  mode), add `events_delivered` in `Deliver`, add `ResyncAll()`.
- `DueNudges`/`DueNudgeSubscription`: `NotifyAllWorlds`, `All` flag; `DueEngine` applies it.
- `DatabaseServiceCollectionExtensions.cs:40-44`: switch on `Push:Bus`; inner `InProcessEventBus` singleton in both modes;
  `PgNotifyEventBus` as `IEventBus` plus the two hosted services in PgNotify mode; expose the resolved connection string.
- `IEventBus` remark updated. `PushEndpoints` and `PushOutbox` unchanged.

## 6. Configuration
- D1: `Push:Bus=PgNotify` is the default in `Bjarnoy.Api/appsettings.json` (production, compose, AppHost). The API test
  factory and unit tests set `InProcess` (synchronous delivery, `RecordingEventBus`, `FakeTimeProvider` throttle tests).
- Until `world-worker` exists, extra API replicas must set `DueSchedulers__Enabled=false`.
- D3: stream limits stay per node.

## 7. Metrics and health
Meter `Bjarnoy.Push`: `notify_sent`, `notify_bytes`, `notify_failures`, `send_queue`, `events_lost`, `listener_connected`,
`listener_reconnects`, `notify_received`, `payload_rejected`, `notify_lag` (`origin=self|other`), `events_delivered`.
D4: health check `push-bus` reports Degraded (not Unhealthy, not tagged `live`) when the listener is down > 30 s.
Ordering: none needed beyond invalidation semantics; events leave after their commit.

## 8. Tests
- Infrastructure `Push/PgNotifyEventBusTests` (two bus+listener pairs on one `PostgresTestServer` database): cross-node and
  self delivery exactly once; owner/broadcast/world routing; throttle once across publishers; nudges (owner, `Nudge:false`,
  whole world); reconnect after `pg_terminate_backend` gives `resync` + all-worlds nudge and later events still arrive;
  payload splitting and unknown `v`; send-queue overflow → world `resync` (fake send delegate).
- Api.IntegrationTests: `RecordingEventBus` becomes a decorator over the registered bus; factory `PushBus` property
  (default `InProcess`); `PushMultiNodeTests` with two factories on one database in PgNotify mode (stream on B, write on
  A; nudge from A reaches B's scheduler).
- AppHost: no two-replica test now; the existing push AppHost suites run on PgNotify by default.

## 9. Docs
push-channel.md (Fan-out row, phase 4 row), backend.md (bus switch, channel, payload, metrics, failure behaviour,
PgBouncer note, nudges via the bus, config), per-world-databases.md (bus done; LISTEN per world database),
push-channel-phase2.md / phase3.md risks, deploy/README.md and deploy/docker-compose.yaml (`Push__Bus`,
`DueSchedulers__Enabled=false` on extra replicas).
