# Known e2e flake patterns

What earlier flake hunts found about the `e2e` jobs in `frontend-ci.yml`, so the next one starts here instead of
re-measuring it. Add to it when a flake turns out to have a cause that is not obvious from its error message.

## Check the runner first: the same shard runs at very different speeds

The `ubuntu-latest` jobs do not all get equally fast machines, and the map specs (software-rendered WebGL) feel it
most. The g1 shard over 35 runs (2026-12-14/15):

| g1 shard total | `docs.spec.ts` (test 1) | `water-shader.spec.ts` :197 / :250 | water-shader |
|---|---|---|---|
| 10.2–10.9 min | 6.5–8.4 s | 16–21 s / 22–28 s | passed every run |
| 12.1–14.1 min | 7.7–11.1 s | 21–26 s / 28–35 s | passed every run |
| 14.9–16.4 min | 9.6–12.3 s | 32–34 s / 37–44 s before #1054; 22–29 s when failing | failed in all 7 runs from #1054's branch run to #1063 |
| 21.3–22.8 min | 8.3–12.1 s | 40–55 s / 51–60 s | passed every run |

Every `water-shader.spec.ts` failure in that window was in the 15-16 min band, and the first run in that band after
#1063 passed (15.9 min, 35.6 s / 41.5 s). So when a test fails in some runs only, compare the failing runs' shard total
and first test time with passing runs before reading code. The job logs have both
(`gh api repos/VanDooProject/bjarnoy/actions/jobs/<job id>/logs`):

```bash
WF=$(gh api repos/VanDooProject/bjarnoy/actions/workflows --jq '.workflows[] | select(.name=="Frontend CI") | .id')
for run in $(gh api "repos/VanDooProject/bjarnoy/actions/workflows/$WF/runs?per_page=30" --jq '.workflow_runs[].id'); do
  job=$(gh api "repos/VanDooProject/bjarnoy/actions/runs/$run/jobs" --jq '.jobs[] | select(.name | startswith("e2e (g1")) | .id')
  [ -n "$job" ] || continue
  gh api "repos/VanDooProject/bjarnoy/actions/jobs/$job/logs" > "/tmp/$job.log"
  echo "$run $(grep -o '[0-9]* passed ([0-9.]*m)' "/tmp/$job.log") | $(grep -E '(✓|✘) +1 ' "/tmp/$job.log" | grep -o '([0-9.]*s)$') | $(grep -c '  ✘ ' "/tmp/$job.log") failed"
done
```

The same listing also shows when a flake started: the first failing run names the PR (its branch run often fails
before the merge does). For `water-shader.spec.ts` that was #1054's own branch run.

## A counter poll that always reads the same value: the page is not answering

Symptom: an `expect.poll` over `page.evaluate` (a frame count, the camera zoom, a load phase) times out, and its
`Received` is the same in every failure. `water-shader.spec.ts` read `Received: 4` in all 8 failures, as
"the map never drew 2 more frames".

The map had not stopped. Once a settlement frame (water and fog on, antialias on) costs more than ~1.6 s, the render
loop leaves the main thread no idle time between frames: `framePacing.ts` counts a frame as at most 1 s
(`MAX_FRAME_MS`), so the paced period (1.6 × 1 s) is shorter than the frame itself. Every `page.evaluate` waits for a
gap that does not come: 4-7 s a round trip, measured in a local reproduction (below). A 5 s poll gets its first read
back and nothing after it. That the 15-16 min runners' frames cross 1.6 s is inferred from the reproduction and the
run times, not measured on CI (the traces can't be fetched, see the last section). The 1 s cap is still in
`framePacing.ts` as of 2026-12-15.

What to do in a spec: wait inside the page instead of polling over round trips. `waitForRenderedFrames` awaits
`whenFrameRendered()` once per frame in one `evaluate` (#1063); `whenDoubleTapZoomDone` does the same for a zoom. One
round trip that resolves in the render loop does not depend on the page answering in between.

Telling the two apart: record in the page and read it once at the end, rather than polling. A ticker listener on
`window.__settlementRenderer().app.ticker` that pushes `performance.now()`, a `PerformanceObserver` for `longtask`, and a
`requestAnimationFrame` loop that logs its timestamps. If ticks keep coming while the long tasks fill the whole time
between them, the loop is starving the page; if ticks stop while the main thread is idle, the loop really stopped.

## A ring menu's layer swap outlasts its 5 s: building art is still loading

`RingMenuComponent.settledLayer` times out with the backdrop still at `data-swapping` (harbour-build and palisade-build, December
2026). Both specs put buildings into the model and opened the ring right after. A building family's art is fetched when the map
first draws it, a page at a time (#1092), and on a software renderer the draw that uploads a page blocks the page for 1-3 s
(measured on one CPU at `deviceScaleFactor: 2`). The swap waits on animation frames, so a few such draws in a row use up the 5 s.
Which draws the two CI runs hit is inferred from that reproduction, not read from a trace.

What to do: `whenBuildingArtDrawn(page)` (`e2e/support/renderer.ts`) after putting buildings into the model. `standBuildings`,
`standTowerTowardCoast` and `standBuildingAt` do it themselves. Two things that did not help: ending the ring's animations by a
timer (timers get no turn either), and a pacing gap after each slow frame (the pages then upload in one longer draw).

## The map draws one frame more than expected: a water mask landed late

Symptom: a spec that asserts an idle map does not draw (`drawnFrames`) reads one more than it expects
(`ring-hides-markers.spec.ts`, December 2026: expected 5, received 6).

`getLoadState()` is `'ready'` once the building art is in. The water's masks are not part of it: a worker bakes the water mask,
another solves the flow of the river hexes in view (118 cells in one demo run, drawn together after the last one), and the mask
atlases decode lazily. What lands draws the map once more. In a local run on two cores the river flow was still out when the spec
clicked the settlement, and its draw came after the ring's own. That CI's extra frame was this one is inferred: holding the worker's
reply until the measured window gives the same failure, but the CI trace could not be read (last section).

What to do: `waitForMapSettled(page)` (`e2e/support/render.ts`) before the part that must not draw. And wait for a fade by the alpha it
moves, not by something that hides because of it: the suite runs with reduced motion, where the settlement badge hides on the first
tick of the ring's marker fade while the fade itself goes on drawing.

To reproduce the late mask, wrap `window.Worker` in an init script and hold the messages of the `riverRipple` worker until the spec is
inside its measured window: the extra frame then comes every time. To see what asked for a draw, replace `renderRequested` on
`window.__settlementRenderer()` with an accessor that records `new Error().stack`.

## Reproducing a slow runner locally

These did **not** reproduce the water-shader failure in a cloud sandbox: the spec alone (10 runs), `taskset -c 0,1`
(2 CPUs), `taskset -c 0` (1 CPU, ~1 min a test but passing), Playwright's full Chromium or the headless shell, and the
whole g1 shard on 2 CPUs (129/129). The sandbox's cores are faster per frame for the software renderer than the slow
class.

What did: the headless shell (what CI launches: `chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell`
under `/opt/pw-browsers`, set as `executablePath` locally and uncommitted), `taskset -c 0,1`, and
`test.use({ deviceScaleFactor: 2 })` in a throwaway spec. Four times the pixels raises the renderer's frame cost to
~2 s while the JavaScript stays the same, which is the slow runner's balance: frames back to back, round trips 4-7 s.

## CI artifacts are out of reach from a cloud sandbox

The Playwright report and traces uploaded by a failed e2e job (`playwright-report-<shard>`) redirect to
`*.blob.core.windows.net`, which the sandbox proxy blocks. Job logs work. Plan the diagnosis around the log and a
local reproduction, or ask for the trace to be downloaded by hand.
