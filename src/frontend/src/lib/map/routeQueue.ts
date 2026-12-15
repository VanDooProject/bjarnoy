// A route cache with a time-sliced job queue: the send picker asks for the route of every field army, and a search that finds no route can
// run for a second or more. Asking never blocks: `routeOrQueue` answers from the cache or says "pending" (`undefined`) and queues the
// search, which the runner works off in ~8 ms slices between yields to the event loop. Every finished job bumps `routeCacheVersion`, so
// computeds that read it re-run once the answer is there.
//
// A short search must not wait behind long ones: a search that has not run yet gets its first step before a started one goes on, and then
// the oldest search that has worked less than `QUICK_MS` goes before the long ones (most searches end within that). The send picker relies on
// that: a fleet's way home is asked only once its outbound leg is known, and at the back of the queue it would wait for every other fleet's
// long sea search, so no row would show a travel time until the last search ended.
import { shallowRef } from 'vue';
import type { AxialCoord } from '../hex/coords';

export interface RouteResult {
  path: AxialCoord[];
  cost: number;
}

export type RouteJob = Generator<void, RouteResult | null, void>;

/** Time the runner works before it yields to the event loop, on a page that gets back to it quickly. */
export const SLICE_MS = 8;

/**
 * The most a slice may last. A slice lasts as long as the page was away since the previous one (drawing a frame, other tasks), at least
 * `SLICE_MS`: where frames are cheap that stays at `SLICE_MS`, and where they are slow (a weak GPU, software rendering) the searches still
 * get about half of the main thread instead of the scraps between frames.
 */
export const MAX_SLICE_MS = 50;

/**
 * Work a search gets before it counts as long and waits behind the shorter ones. A ~300-hex open-sea route (reverse probe, search and
 * smoothing) takes ~80 ms in the browser; the long searches the picker meets (around a coast) take a second or more.
 */
export const QUICK_MS = 100;

/** Bumped whenever a queued search finishes; read it inside a computed to depend on the cache. */
export const routeCacheVersion = shallowRef(0);

const cache = new Map<string, RouteResult | null>();
const queued = new Set<string>();
const queue: Array<{ key: string; job: RouteJob; started: boolean; workedMs: number }> = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** When the previous slice ended, while the queue had work left; `null` once it ran empty. */
let lastSliceEnd: number | null = null;
let epoch = 0;

export function routeKey(from: AxialCoord, to: AxialCoord, fleet: boolean): string {
  return `${from.q},${from.r}|${to.q},${to.r}|${fleet ? 'f' : 'l'}`;
}

/** The cached route (or `null` for none), or `undefined` while it is still being searched; the search is queued once per key. */
export function routeOrQueue(key: string, start: () => RouteJob): RouteResult | null | undefined {
  if (cache.has(key)) return cache.get(key);
  if (!queued.has(key)) {
    queued.add(key);
    queue.push({ key, job: start(), started: false, workedMs: 0 });
    schedule();
  }
  return undefined;
}

/** Forgets every cached route and abandons the queue (a search in flight is dropped); readers of `routeCacheVersion` re-run. */
export function clearRouteCache(): void {
  epoch++;
  cache.clear();
  queued.clear();
  queue.length = 0;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  lastSliceEnd = null;
  routeCacheVersion.value++;
}

function schedule(): void {
  if (timer === null) timer = setTimeout(run, 0);
}

function run(): void {
  timer = null;
  const myEpoch = epoch;
  const start = performance.now();
  const away = lastSliceEnd === null ? 0 : start - lastSliceEnd;
  const deadline = start + Math.min(MAX_SLICE_MS, Math.max(SLICE_MS, away));
  while (queue.length > 0 && performance.now() < deadline) {
    // The oldest search that has not run yet, else the oldest one still under `QUICK_MS`, else the oldest.
    let index = queue.findIndex((entry) => !entry.started);
    if (index < 0) index = Math.max(0, queue.findIndex((entry) => entry.workedMs < QUICK_MS));
    const entry = queue[index]!;
    entry.started = true;
    let step: IteratorResult<void, RouteResult | null>;
    const stepStart = performance.now();
    try {
      step = entry.job.next();
      entry.workedMs += performance.now() - stepStart;
    } catch {
      // A throwing search must not wedge the queue: drop it and answer "no route" for its key.
      if (myEpoch !== epoch) return;
      finish(index, null);
      continue;
    }
    if (myEpoch !== epoch) return;
    if (step.done) finish(index, step.value);
  }
  if (queue.length > 0) {
    lastSliceEnd = performance.now();
    schedule();
  } else lastSliceEnd = null;
}

function finish(index: number, result: RouteResult | null): void {
  const [entry] = queue.splice(index, 1);
  queued.delete(entry!.key);
  cache.set(entry!.key, result);
  routeCacheVersion.value++;
}
