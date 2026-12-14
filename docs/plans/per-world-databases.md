# One database per world, worlds on pinned versions

Plan for running every world in its own database, on the release tag it
started on, served by one or more app nodes. Decided with the owner on
2026-12-10. Status per part is noted where something is planned but not to be
built yet.

## Goal

- Each world has its own database. Inside a world's data there is no world id:
  the database is the world.
- A world stays pinned to the release tag it started on (see "no unrequested
  special conditions" in `AGENTS.MD`). Different worlds can run different
  versions at the same time.
- Accounts and login stay global: one account, one login for every world.

## Shape: hub + world nodes

| part | holds | runs |
|---|---|---|
| hub | accounts, logins, 2FA, refresh tokens, data protection keys, API keys, activity, moderation reports, the world registry, the lobby (landing, login, world picker, account) | the latest release |
| world | everything of one world: map, settlements, armies, reports, guilds, leaderboards, renown, chat (all chat, direct messages included), players | the world's pinned release |

Hub and world are the same executable; what a node does is set by its roles.

### Roles

A node gets one or more roles (`Node__Roles`). The default is all of them, so
one container plus Postgres is a complete deployment.

| role | does | count |
|---|---|---|
| `hub` | accounts, auth and its public signing keys, registry, lobby, proxy | 1..N, only on nodes running the hub's version |
| `world-api` | game API, game frontend and the SSE push stream for its assigned worlds | 1..N per world |
| `world-worker` | background work of a world: map generation, realm state, camp aggression, endboss, weekly aggregation, the due-event schedulers of the push channel | exactly 1 per world, held by a Postgres advisory lock per world; a second one waits as standby |
| `migrator` | one-shot: migrations, world export/import | one run per deploy |

There is no separate fog, realtime or read-only role. More `world-api` nodes
spread that load.

A node checks before taking a role: it compares its own latest migration with
the target database's `__EFMigrationsHistory`. On a mismatch it does not take
the hub role or serve that world, and reports this in its health and in the
registry. This holds for the hub database and for each world database.

### Instances and assignments

- One app image per version. An instance serves every world assigned to it;
  each world still has its own database.
- The hub registry holds `instances` (image tag, internal URL, status,
  heartbeat) and `world_assignments` (world ↔ instance, many to many). The
  admin UI shows both and moves a world.
- A move needs the target to run the world's tag; otherwise the move is an
  upgrade and the target's migrator migrates the world.
- Several nodes on one world need: the advisory lock for the worker, caches
  (`PerWorldCache`, `WorldIslandCaches`) invalidated over Postgres
  LISTEN/NOTIFY, `InMemoryPlotReservationStore` moved into the world database,
  row versions or transactions on concurrent writes. The push channel's `pg_notify` event bus
  is done (`docs/plans/push-channel-phase4.md`); with a database per world each node listens on every world database it serves
  (`IPushDatabases`).

### Migrator

Each tag's migrator migrates only the world databases assigned to that tag,
plus the hub database when it is the hub's version.

## Routing

The hub proxies `/w/{slug}/` to a node of the world (YARP). Worlds also work
behind another reverse proxy (a path per world) and on their own subdomain:

- each registry row stores the world's public URL; the lobby links to it
- the game frontend and API read their base path at runtime
- a world on another origin gets the login handed over with a one-time code
  that the world exchanges at the hub
- CORS and the token audience are per world; the hub publishes its public
  signing keys

Login and token refresh always go through the hub. Worlds only check tokens.

Node affinity uses a sticky cookie: the app sets a stable random `bj_route`
cookie per browser. YARP session affinity, a Traefik sticky cookie and nginx
`hash $cookie_bj_route consistent` all stick on it. (Proxies cannot generally
read the user id from the token.)

## Databases

- One database and one role per world (not a schema per world in a shared
  database). World databases can sit on several Postgres servers; the registry
  stores the connection per world, so one failing server stops only its
  worlds.
- PostgreSQL only; SQLite is dropped before the split.
- Connections: set `Max Pool Size` per world and Postgres `max_connections`
  to fit. PgBouncer only once worlds × nodes × pool exceeds that.
- The hub database gets a streaming replica for failover. Promoting it needs an
  HA manager (Patroni, pg_auto_failover or a managed Postgres); Npgsql's
  multi-host connection finds the new primary by itself.

### Read replicas

Hot-standby replicas serve reads; writes always go to the primary.

- A read-only context type on the same model (`WorldReadDbContext`) connects
  with `TargetSessionAttributes.PreferStandby` and no change tracking; the
  normal context uses `Primary`.
- Calculations and anything checked before a write (resources, ownership,
  build slots) stay on the primary, inside the write transaction.
- Plain API reads use the replica: map, fog, reports, leaderboards, profiles,
  the public world list.
- Auth (login, refresh, register) stays on the primary.
- Replication lag is measured on each node and exported to health and metrics.
  Reads do not fall back to the primary when replicas lag (lag usually means
  the primary is already overloaded).

## Existing worlds

The cut-over release's migrator moves every world out of `gamedb` into its own
database automatically (idempotent, resumable), pins it to the release current
at that point, and assigns it to that release's instance. `gamedb` stays as
the hub database. The old world tables stay in `gamedb` until a later release
drops them. The same export/import command later moves a world to another
Postgres server.

## Automatic maintenance (planned, not to be built yet)

Documented for later; not part of the current migration path.

- Every node reports per world whether it reaches the world's database, with
  its heartbeat to the hub. The hub declares an outage when the reports agree
  for longer than a threshold. Nodes learn the state through LISTEN/NOTIFY on
  the hub database plus a registry poll, and keep the last known state while
  the hub is unreachable.
- On an outage every node fences the world (rejects commands), even if it can
  still reach the database. The fence time is T0. The hub shows the world's
  maintenance screen.
- When the database is back (T1), the worker holding the world's advisory lock
  switches the clock to `WorldRunState.Maintenance` as of T0, so the downtime
  is not game time (`GameClock.TransitionTo`).
- The world resumes at a fixed, announced time: T1 + the outage duration, at
  most 2 hours. Until then it is readable but frozen, so players can prepare.

## Order of work

1. Release tags publish their image (done, #957).
2. Drop SQLite: Postgres template-database test fixtures, SQLite provider and
   migrations removed, image smoke test on Postgres.
3. Split `GameDbContext` into an account context and a world context, still one
   physical database, no navigation across the two.
4. One database per world: connection per world from the registry, the world
   resolved per request, background work per world, automatic move of the
   existing worlds.
5. `players` table in the world database (user id, display name, premium copy,
   system flag); settlements, armies and guild memberships point to it, renown
   moves into it. An owner left empty means no owner where that was decided
   (ownerless buildings); Abandoned, Barbarians and Endboss stay system users.
6. Remove `WorldId` from the world schema; the world's settings become a single
   row.
7. Asymmetric token signing on the hub; worlds only check tokens. API keys are
   exchanged at the hub for short-lived tokens.
8. Hub role: registry, proxy, world list from the registry, node heartbeats,
   version check per role.
9. Frontend split: lobby served by the hub, game frontend under a runtime base
   path; switching worlds is a full page load.
10. Hub ↔ world contract: player name and premium updates, world status, web
    push trigger, contract version check.
11. Admin split: account admin on the hub, world admin proxied to the world.
12. Provisioning: create database and role, registry row, deploy an instance.
13. Several nodes per world: shared cache invalidation, plot reservations in
    the database, sticky cookie; the `pg_notify` event bus exists, add LISTEN per world database.
14. Read replicas: read-only context, lag metrics.
15. Docs: `docs/tech/backend.md`, `deploy/README.md`, AppHost with a hub and
    one world by default.
