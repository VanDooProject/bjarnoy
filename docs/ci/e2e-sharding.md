# Frontend e2e CI: how the split into parallel jobs was chosen

`frontend-ci.yml`'s `e2e` job runs `src/frontend/e2e/*.spec.ts` — Playwright
tests that mount real WebGL/PixiJS canvases (no GPU on the runner, so this is
CPU-bound software rendering). This doc records how the job's parallel split
was arrived at, since the reasoning isn't obvious from the workflow file
alone and the first two attempts were each wrong in a different way.

## Attempt 1: more in-process workers — reverted, made CI worse

`playwright.config.ts` forced `workers: 1` in CI even though the suite is
fully parallel-safe (every spec mocks its own backend via test-scoped
`page.route()` calls, gets its own browser context, and nothing uses
`test.describe.serial`). The first fix bumped `workers` to 2, assuming
GitHub's hosted runner had 4 vCPUs to spare.

That assumption was wrong: GitHub's standard hosted `ubuntu-latest` runner is
**2 vCPUs**. Two concurrent Chromium instances doing GPU-less canvas
rendering oversubscribed that CPU. The actual CI run took **19.4 minutes and
still failed 9 tests to timeouts** — worse than a plain serial run. Reverted
back to `workers: 1`; real parallelism has to come from separate runners
(separate CI jobs), not more threads fighting over one runner's CPU.

## Attempt 2: plain `--shard=N/M` — safe, but landed unevenly

Playwright's `--shard=N/M` splits the *complete* discovered test list into N
contiguous chunks and runs one per CI job (one job = one full runner). This
is safe by construction: every test lands in exactly one shard automatically,
with no file list to maintain, so a newly added spec can never be silently
dropped from CI.

The catch: `--shard` splits the list in **file-discovery (alphabetical)
order**, not by duration. This suite's heaviest specs (`ring-menu`,
`settlement-interactions`, `shrine-build`, `trade`,
`world-map-interactions`) all sort late alphabetically, so a **3-way** split
dumped nearly all of them into one shard:

| shard | wall-clock |
|---|---|
| 1 | 5m17s |
| 2 | 3m39s |
| 3 | **14m10s** ← sets the job's floor |

The job can't finish before its slowest shard, so despite running on 3
separate runners, the 3-way split only beat the ~19-22min serial baseline by
about 1.4x, not 3x.

Widening to **6-way** shrank the worst case (a chunk can now absorb at most
~2-3 heavy files instead of ~5) but did not fix the underlying cause:

| shard | wall-clock |
|---|---|
| 1 | 1m55s |
| 2 | 5m33s |
| 3 | 2m16s |
| 4 | 5m03s |
| 5 | 6m25s |
| 6 | **8m30s** ← still the straggler |

Workflow wall-clock dropped to ~8.5 minutes — a real, correct ~2.5x
speedup over serial, achieved on 6 genuinely independent runners (GitHub
Actions gives every `matrix` entry its own fresh VM; jobs are never shared
between shards). But it was still bounded by one uneven shard, and more
shards means more redundant fixed overhead per job (checkout, submodule
init, `npm ci`, Playwright browser install, and the production build — each
paid again by every shard, in parallel, but still a floor under how fast
even a perfectly balanced split could go).

## Current approach: duration-tagged groups, sized from real CI data

The actual fix for the imbalance is to bin-pack by *measured duration*
instead of relying on alphabetical order. Per-file total durations were
read directly from a CI run's logs (not guessed, and not reused from a
stale local run — the ring-menu suite had since been rewritten):

| file | total duration |
|---|---|
| `ring-menu.spec.ts` | 370.6s (9 tests) |
| `settlement-interactions.spec.ts` | 305.5s (6 tests) |
| `army-overlay.spec.ts` | 213.2s (5 tests) |
| `world-map-interactions.spec.ts` | 135.4s (4 tests) |
| `trade.spec.ts` | 112.4s (2 tests) |
| `landing.spec.ts` | 73.0s (4 tests) |
| `shrine-build.spec.ts` | 60.0s (1 test) |
| `fog-drift.spec.ts` | 58.7s (1 test) |
| `found-settlement.spec.ts` | 40.5s (1 test) |
| `settlement-expansion.spec.ts` | 17.3s (1 test) |
| everything else (11 files) | ~13.6s combined |

Greedy bin-packing (largest file first, always into the currently-smallest
bin) into 4 groups lands within ~35 seconds of each other:

| group | files | total |
|---|---|---|
| `@g1` | `ring-menu` (alone — it's the single heaviest file) | 370.6s |
| `@g2` | `settlement-interactions`, `settlement-expansion`, `admin-world-reseed`, `admin-god-mode`, `leaderboard`, `docs`, `register`, `guild`, `admin-activity`, `admin-scroll`, `admin-settlements-grant` | 335.7s |
| `@g3` | `army-overlay`, `landing`, `fog-drift` | 344.9s |
| `rest` | `world-map-interactions`, `trade`, `shrine-build`, `found-settlement` | 348.3s |

## 2026-09-12 rebalance: `rest` had grown into the straggler

The table above was a snapshot from when the groups were first introduced.
New specs (`dockyard-build`, `sawmill-build`, `i18n`, `zoom-transition`, more
`world-map-interactions` tests) landed untagged in the `rest` catch-all since,
and by run [34684032834](https://github.com/VanDooProject/bjarnoy/actions/runs/34684032834)
that had pushed `rest` to **14m**, well past `@g1`/`@g2`/`@g3` (~5-8m each) —
`rest` had become the new straggler `--shard` was replaced to avoid.

Per-file totals pulled from that run's job logs:

| file | total duration | group |
|---|---|---|
| `ring-menu.spec.ts` | 433.9s (9 tests, split across `@g1`/`@g2`/`@g3` — see the de-clustering note below) | mixed |
| `world-map-interactions.spec.ts` | 240.1s (4 tests) | mixed (see below) |
| `zoom-transition.spec.ts` | 210.0s (3 tests) | was `rest` |
| `settlement-interactions.spec.ts` | 320.0s (6 tests) | `@g2` |
| `trade.spec.ts` | 128.3s (2 tests) | `rest` |
| `army-overlay.spec.ts` | 119.4s (5 tests) | `@g3` |
| `dockyard-build.spec.ts` | 72.0s | `rest` |
| `landing.spec.ts` | 71.6s (6 tests) | `@g3` |
| `water-shader.spec.ts` | 89.3s (2 tests) | `@g1` |
| `sawmill-build.spec.ts` | 66.0s | `rest` |
| `shrine-build.spec.ts` | 66.0s | `rest` |
| `found-settlement.spec.ts` | 44.2s | `rest` |
| `world-map-fleet-orders.spec.ts` | 41.3s | `@g3` |
| `tower-border-expansion.spec.ts` | 38.2s | `@g2` |
| `fog-drift.spec.ts` | 29.8s | `@g3` |
| `settlement-expansion.spec.ts` | 20.4s | `@g2` |
| everything else (10 files) | ~14.5s combined | `@g2`/`rest` |

`rest`'s two heaviest files were `world-map-interactions` (240.1s) and
`zoom-transition` (210.0s), together nearly matching `rest`'s entire
14-minute total. Moving both out whole would have overshot `@g1`/`@g3`'s
targets, so:

- `zoom-transition.spec.ts` (three tests, all similar map-transition cost)
  moved to `@g3` whole, via a `{ tag: '@g3' }` on its `describe`.
- `world-map-interactions.spec.ts` kept 3 of its 4 tests untagged (`rest`)
  and moved only its heaviest test ("zooming with the wheel does not
  error", 96s) to `@g1`, tagged individually rather than at the
  `describe` — the same per-test pattern the original `ring-menu` split
  below uses, since moving the whole file would have overshot `@g1`.

Resulting totals (from the same run's per-test durations):

| group | total |
|---|---|
| `@g1` | 504.4s |
| `@g2` | 487.9s |
| `@g3` | 490.9s |
| `rest` | 520.0s |

All four groups land within ~32s of each other (~8.1-8.7 min), down from
`rest`'s 14-minute outlier. Re-verified with the partition check below:
70 tests total, split 10/31/18/11 across `@g1`/`@g2`/`@g3`/`rest`.

Implementation, in `frontend-ci.yml`'s `e2e` job matrix:

```yaml
matrix:
  include:
    - name: g1
      args: --grep @g1
    - name: g2
      args: --grep @g2
    - name: g3
      args: --grep @g3
    - name: rest
      args: --grep-invert "@g1|@g2|@g3"
```

`@g1`/`@g2`/`@g3` are applied as Playwright tags at each spec file's
`test.describe(...)` (or, for files with no `describe` wrapper, on each
individual `test(...)` call) — see the individual `e2e/*.spec.ts` files.
**`rest` is not a fourth tag.** It is defined as "everything that does not
carry `@g1`, `@g2`, or `@g3`", via `--grep-invert`. That makes the split
**safe by construction**, the same way plain `--shard` was: `@g1 ∪ @g2 ∪
@g3 ∪ rest` is always the complete test list, by definition, not by anyone
remembering to update a list. A newly added spec file with no tag
automatically runs — in `rest` — even if nobody tags it. The only thing an
untagged new file can get "wrong" is *balance* (it might make `rest` a bit
heavier than the others), never *coverage* (it will never silently stop
running).

Verify the partition is exact with:

```sh
cd src/frontend
npx playwright test --grep @g1 --list | tail -1
npx playwright test --grep @g2 --list | tail -1
npx playwright test --grep @g3 --list | tail -1
npx playwright test --grep-invert "@g1|@g2|@g3" --list | tail -1
npx playwright test --list | tail -1   # should equal the sum of the four above
```

## Follow-up: de-clustering budget-tight tests within a group

Duration-balancing groups isn't the whole story — *how many tight-margin
tests land sequentially in the same job* matters too, independent of the
group's total duration.

Shortly after the groups above first shipped, `@g1` (all of
`ring-menu.spec.ts`, 9 tests) started failing on
`ring-menu.spec.ts:138` ("hovering a building shows its cost, build time
and longhouse gate, and a locked one cannot be placed") — a 90s-budget
timeout, on unmodified test code, reproducing identically on one re-run.
That test measured at 66s in the reference run that produced the table
above (73% of its budget already used) — tight enough that ordinary
CI-runner load variance was enough to tip it over. `main`'s own CI (still
running the whole 56-test suite as one serial job at the time) had passed
the same, unmodified test a few hours earlier the same day, which is good
evidence this wasn't a regression in the test or the app — just an
unlucky moment for a test with little headroom to begin with.

`@g1` had three of the suite's tightest-margin tests back to back:
`ring-menu.spec.ts:22` (56.8s), `:138` (66.0s), and `ring menu touch
build`'s single test (54.6s) — each using more than half of its 90s
budget. Bundling several such tests sequentially in one job means a single
bout of runner slowness has more chances to tip *one of them* over, even
if the group's *average* duration is perfectly balanced against the other
three groups.

The fix was to stop tagging at the `describe` level for
`'ring menu drill-down'` and tag its 8 tests individually instead, moving
`:138` (the one that actually failed) into `@g2` — a group of 30 mostly
small/fast tests, where it's no longer sequentially adjacent to another
tight-margin test — and `:361` ("clicking elsewhere...", 26.4s) into
`@g3`, to keep `@g1`'s total from swinging too far from the others. `@g1`
kept `:22` and the touch-build test (`:413`) since both had passed
consistently.

This is a real, if partial, lesson for future re-balancing: when moving a
test between groups, look at the tests it would be sequentially adjacent
to, not just the group's running total — a duration-balanced group can
still concentrate risk if too many of its tests are individually close to
the timeout.

## 2026-12-12 rebalance: `@g2` had grown into the straggler

Main's Frontend CI runs on 2026-12-12 (e.g. [48950013619](https://github.com/VanDooProject/bjarnoy/actions/runs/48950013619))
took `@g1` 7–11m, `@g2` 22–34m, `@g3` 13–16m, `rest` 10–11m. Summed
per-test durations from run 48950013619: `@g1` 234s, `@g2` 1814s, `@g3`
825s, `rest` 542s.

Moved whole files out of `@g2` (tag change only), sized from that run's
per-test durations:

| file | duration | to |
|---|---|---|
| `docs.spec.ts` | ~194s | `@g1` |
| `settlement-interactions.spec.ts` | ~186s | `@g1` |
| `hud-panel-dock.spec.ts` | ~152s | `@g1` |
| `showcase.spec.ts` | ~88s | `@g1` |
| `mobile-pages.spec.ts` | ~138s | `rest` (untagged) |
| `quick-upgrade.spec.ts` (its three `@g2` blocks; the phone block stays `@g3`) | ~83s | `rest` |
| `wall-paint.spec.ts` | ~54s | `rest` |

Expected summed test time: `@g1` ~854s, `@g2` ~919s, `@g3` 825s, `rest`
~817s. Re-check against the next runs.

## When to re-balance

The group durations above are a snapshot, not a guarantee — they'll drift as
specs are added, removed, or change in cost. Re-balance when:

- A new spec file is consistently slow (multiple real WebGL/canvas
  interactions, not just a mocked API call) and lands in `rest` — tag it
  into whichever of `@g1`/`@g2`/`@g3` is currently lightest.
- One group's wall-clock in CI drifts noticeably above the others (check the
  `e2e` job's per-matrix-entry duration in recent runs).

To re-balance: pull each spec file's total duration from a recent CI run's
job logs (not a local run — this repo's e2e specs are consistently much
slower in CI than on a typical dev machine), then greedily bin-pack the
files into the 4 groups (largest file first, always into the
currently-smallest running total) and update the `tag` on any files that
moved. There is no tooling for this today; it was done by hand for the
table above.

## Visual specs are not part of this split

`e2e/visual/` runs in its own workflow (`visual.yml`) inside the pinned Playwright image; the `chromium` project
ignores it (`testIgnore: 'visual/**'`) and the visual projects only exist inside that image. They are not tagged and
never land in `rest`. See `docs/ci/visual-tests.md`.
