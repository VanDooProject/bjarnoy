# Load benchmark

Loads the real backend (Release build, real Postgres, built frontend served from `wwwroot`, like `deploy/Dockerfile`) with
many simulated players and bursts of build-queue triggers, while a real browser sits on one player's settlement view and
records frame times. Output: `results.json` and `summary.md`.

**It is heavy.** Do not run it while taking GPU or frame-time measurements of something else on the same machine.

## What it measures

| Area | How |
| --- | --- |
| Backend latency / throughput | Every request of the load generator, per phase and per normalised route: p50/p90/p95/p99/max, req/s, status counts, errors (network or 30 s timeout), 5xx. |
| Build bursts | Every settlement fires `--burst` (60) `POST /settlements/{id}/builds` over `--burst-window` (3 s), all at the same instant. Per burst: accepted, 409 rejections by `rejection` reason, 5xx, first-to-last response time. |
| Server resources | Whole-machine CPU every 2 s (`os.cpus()`, other programs included), API process CPU and working set every 1 s (a PowerShell child polling `Get-Process` on Windows, `/proc/<pid>` on Linux), Postgres via `docker stats` every 2 s (or the sum of the `postgres` processes with `-PgBin`). |
| Push stream | Streams opened, refused and closed, events received per kind, refetches they caused. |
| Frontend frames | In-page `requestAnimationFrame` sampler (median, MAD, p95, p99, max, fps, frames over 50 and 100 ms), long tasks, JS heap. |
| Browser's own requests | Timing of the real frontend's API calls per phase (what the player's polls cost under load). |
| Generator health | `monitorEventLoopDelay` per phase. Large lag means the generator, not the server, was the bottleneck. |

Simulated players behave like the real client:

- **Push stream.** Each holds `GET /worlds/{id}/events` open (reconnecting with backoff like `api/eventStream.ts`) and, per
  event kind, refetches what `startEventStream()` in `stores/world.ts` refetches (`PUSH_REFRESH` in `lib/players.mjs`),
  coalesced over 250 ms, a read that an event arrives during runs once more. `--no-push` turns this off for a backend
  from before the push channel.
- **Polls.** Whatever the browser still polls: GETs it repeated at least twice in the first 12 s of the idle phase (the
  browser player's ids swapped for tokens), every 4 s, with `If-None-Match` from the last ETag. When the browser repeats
  nothing (today: the push channel leaves only the 15 s message poll), a built-in template is used.
- **Connections.** Each player has its own keep-alive pool of 6 sockets (a browser's HTTP/1.1 per-host limit; the push
  stream takes one of them) and its own `X-Forwarded-For` address, so per-address limits (32 push streams per address,
  rate limiters) see one client per player instead of everyone behind 127.0.0.1.

## Phases

1. `idle` - browser only, no simulated players (`--phase-seconds`). Skipped with `--no-browser`.
2. `players` - N players polling.
3. For each burst k: `burst-k` (the burst, then 20 s of polling only), then `settle-k` (admin completes every build queue,
   refills resources, 10 s).
4. `recovery` - polling only.

Setup (accounts, premium, 20 extra queue slots, founding, 1e6 of each resource, targets) is phase `setup` and reported
separately, not as load. Every simulated account is premium with +20 queue slots so the waiting queue is not what limits the
burst.

## Running

Prerequisites: Docker (or native Postgres, below), .NET SDK 10, Node 22, `src/frontend` dependencies installed (`npm ci`) and the tile art submodule
populated. For the browser: Playwright's Chromium (`cd src/frontend && npx playwright install chromium`) or an installed
browser via `--channel chrome`.

```powershell
# 1. Stack (fresh Postgres every time; first start also seeds the world, which takes a while)
powershell -File scripts\load-bench\stack.ps1                       # builds frontend + API, starts everything
powershell -File scripts\load-bench\stack.ps1 -SkipBuild            # reuse the last build
powershell -File scripts\load-bench\stack.ps1 -WorldRadius 60       # smaller world (World__DefaultRadius)
# No working Docker? Native Postgres from the EnterpriseDB binaries zip (get.enterprisedb.com/postgresql/,
# postgresql-18.x-windows-x64-binaries.zip, unzipped anywhere; no install, no admin):
powershell -File scripts\load-bench\stack.ps1 -PgBin C:\path\to\pgsql\bin
powershell -File scripts\load-bench\stack.ps1 -Stop -PgBin C:\path\to\pgsql\bin
# Npgsql pool size for the API (default: Npgsql's 100, which can fill Postgres's own 100 connection slots under bursts):
powershell -File scripts\load-bench\stack.ps1 -SkipBuild -PgBin C:\path\to\pgsql\bin -MaxPoolSize 30
# If initdb dies with 0xC0000005 in "post-bootstrap initialization", the machine's Visual C++ runtime is older than
# the one these binaries were built with (a 14.28 msvcp140.dll crashes them). Install the current VC++ 2015-2022
# redistributable, or copy a current msvcp140*.dll / vcruntime140*.dll next to the binaries (app-local).

# 2. Benchmark
node scripts/load-bench/run.mjs
node scripts/load-bench/run.mjs --users 100 --bursts 2 --phase-seconds 30 --headless

# 3. Tear down
powershell -File scripts\load-bench\stack.ps1 -Stop
```

`stack.ps1` prints the base URL (default `http://127.0.0.1:5290`) and writes `%TEMP%\bjarnoy-bench\api\bench-stack.json`
(admin credentials, API PID); `run.mjs` reads it. API logs are `api.stdout.log` / `api.stderr.log` next to it.

### `run.mjs` flags

`--base <url>`, `--stack <file>`, `--users 50` (besides the browser player, who is player 0), `--burst 60`,
`--burst-window 3000` (ms), `--bursts 3`, `--phase-seconds 60`, `--out <dir>` (default
`scripts/load-bench/results/<ISO timestamp>/`, git-ignored), `--headless` (default is headed so the browser uses the real
GPU), `--no-browser`, `--no-push`, `--channel <chrome|msedge>`, `--setup-concurrency 8`.
`--new-worlds <n>` (default 0: all players in one existing joinable world) creates n worlds through `POST /admin/worlds`,
waits until each is `active` and joinable (10 min timeout, a failed generation aborts the run with its `creationError`) and
spreads the players round-robin over them; every player's polls, push stream and orders use its own world, and all worlds
are recorded in `meta.worlds`. `--world-radius <r>` sets their radius (default: the API's default), `--world-max-players <m>`
their capacity (default `ceil(users / n) + 10`). `--order-every <s>` (default 0 = off): during the `players` phase every
player posts one build order every s seconds (first after a random 0..s jitter), taken round-robin from its burst triggers;
the summary gets a "Steady build orders" section (sent, accepted, rejections by reason, 5xx, network errors, p50/p95/p99 and
the share answered within 1 s and 5 s). The burst table shows the same two shares. Founding retries up to 8 rounds with a
100-600 ms backoff, for many players founding at once. Ctrl+C stops cleanly and writes partial results
(press it twice to quit at once). A player whose setup fails is logged and skipped; the summary says how many ran.

Keep the headed browser window visible and unoccluded and do not touch it during the run.

## Output

- `summary.md` - setup timings; backend per phase; per route for `players` and every `burst-k`; burst outcome table;
  API/Postgres CPU and memory per phase; frames per phase; the browser's own request latencies; generator event-loop lag.
- `results.json` - the same numbers plus raw data: per phase and route the latencies in ms (`requests.byLabel[phase][label].latenciesMs`),
  every frame interval per phase (`frames[phase].intervalsMs`), the 1 s API and 2 s Postgres samples, the poll template,
  the machine/browser/git info and all parameters.

Reading the numbers: CPU % of the API is of the whole machine (100 = all logical cores; `cores` is busy cores), Postgres
CPU % is of one core (docker's convention). Latency is measured from just before the request is created to the last body
byte. A request that fails or times out counts under `errors`, not in the percentiles. A 409 on a build is the server's
verdict (for example `AlreadyQueuedOnHex`, `NoFreeSlot`), not a failure. Look at machine CPU first: near 100 % means the host (with whatever else runs on it) is the limit, not the API or Postgres. A network error `timeout` is the generator giving up after 30 s; the summary names the error kinds.

## Verified against (read, not run)

| Fact | Where |
| --- | --- |
| Register / login bodies and `AuthResponse` | `src/backend/src/Bjarnoy.Api/Contracts/AuthContracts.cs:13-65`, `Endpoints/AuthEndpoints.cs:26-33` |
| Admin premium / extra slots / resources / queue complete | `Endpoints/AdminUserEndpoints.cs:52,66`, `Contracts/AdminUserContracts.cs:134,140`, `Endpoints/AdminSettlementEndpoints.cs:51,68`, `Contracts/AdminSettlementContracts.cs:35,54` |
| Found settlement body, 201 `SettlementResponse`, 409 `rejection` | `Endpoints/SettlementEndpoints.cs:34,167-215,891-927`, `Contracts/SettlementContracts.cs:23,299` |
| Plot suggestion needs `X-Owner-Id` for a JWT user with no realm yet | `Auth/CallerRealmResolver.cs:82-120`, `Contracts/WorldContracts.cs:473` |
| Build POST body and 409 `rejection` | `Endpoints/SettlementEndpoints.cs:72,383-456`, `Contracts/SettlementContracts.cs:38` |
| Tiles and building catalogue shapes | `Endpoints/WorldEndpoints.cs:104,679-731`, `Contracts/WorldContracts.cs:538,611`, `Endpoints/SettlementEndpoints.cs:152,771`, `Contracts/SettlementContracts.cs:524` |
| Poll set and 4 s / 30 s cadence | `src/frontend/src/stores/world.ts:93,104,2602-2630`, `src/frontend/src/api/client.ts` |
| Production config (`ExposeHealthChecks`, `Jwt__SigningKey`, `Database__MigrateOnStartup`, `ADMIN_BOOTSTRAP_*`, `World__DefaultRadius`) | `deploy/Dockerfile`, `Bjarnoy.ServiceDefaults/Extensions.cs:106`, `Program.cs:143-165,310-335`, `Hosting/MigrationCommand.cs:64-98` |

## Not verified without running

- That the browser lands on the settlement view after the `/login?username=..&password=..&redirect=/settlement` auto-login
  (a warning is logged if it does not) and that `.map-container[data-map-ready]` / `map-status-overlay` exist in the
  production build.
- Whether the granted 1e6 resources survive storage caps; if builds answer `NotEnoughResources`, that shows in the burst table.
- The fallback template's `fog-chunks` window is a guess; the browser-recorded template is the real one.
