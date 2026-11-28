# Database telemetry

How to see what the database is doing, without an external APM. There are two
views, and they answer different questions:

- **Traces in the Aspire dashboard**: which request or background job ran which
  SQL, and how long each statement took inside that request.
- **`pg_stat_statements` in Postgres**: what the server spends its time on in
  total, per query shape, across every caller.

## Traces and metrics

`Bjarnoy.ServiceDefaults` subscribes to the telemetry Npgsql and EF Core publish
themselves: the `Npgsql` ActivitySource (one span per command, with the
statement text) and the `Npgsql` and `Microsoft.EntityFrameworkCore` meters
(command durations, connection pool usage, query counts). The SQLite provider
publishes none of this, so a SQLite run shows HTTP spans only.

Everything is exported over OTLP once `OTEL_EXPORTER_OTLP_ENDPOINT` is set:

- **Locally**, `dotnet run` in `Bjarnoy.AppHost` sets it and the AppHost's
  dashboard receives it. The dashboard URL is printed at startup.
- **Deployed**, `deploy/docker-compose.yaml` runs the standalone dashboard image
  as the `dashboard` service and points `app` at it. Its UI is reached from the
  domain set on that service (`deploy/README.md`) and logs in with
  `SERVICE_PASSWORD_DASHBOARD`. The app authenticates its OTLP traffic with
  `SERVICE_PASSWORD_OTLP`.

The dashboard keeps telemetry in memory, capped by count with the oldest dropped
first, and loses it on restart. It shows the recent past, not history.

Background services (`*HostedService`) have no incoming request, so their
commands show up as root spans of their own.

## pg_stat_statements

Postgres starts with `shared_preload_libraries=pg_stat_statements` (compose
`command:` and the AppHost's `WithArgs`), and the migration
`AddPgStatStatements` creates the view. Statements slower than 200 ms are also
written to the Postgres container's log (`log_min_duration_statement`).

Run these with `psql` in the `postgres` container (Coolify: the service's
terminal, `psql -U bjarnoy -d gamedb`).

Where the time goes:

```sql
SELECT calls,
       round(total_exec_time::numeric)        AS total_ms,
       round(mean_exec_time::numeric, 2)      AS mean_ms,
       rows / nullif(calls, 0)                AS rows_per_call,
       left(query, 120)                       AS query
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

Order by `calls` instead to find the chattiest query, by `mean_exec_time` for
the slowest single statement.

Tables read by sequential scan (candidates for a missing index):

```sql
SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
FROM pg_stat_user_tables
ORDER BY seq_tup_read DESC
LIMIT 20;
```

What runs right now, and sessions stuck in a transaction:

```sql
SELECT pid, state, now() - xact_start AS in_tx, left(query, 120) AS query
FROM pg_stat_activity
WHERE datname = 'gamedb' AND state <> 'idle'
ORDER BY xact_start;
```

The counters run from the last server start. Reset them before a measurement
with `SELECT pg_stat_statements_reset();`.
