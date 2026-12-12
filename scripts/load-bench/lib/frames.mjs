// In-page frame sampler. Installed with context.addInitScript so it exists before the app's own code runs.
//
// Records, each tagged with the current phase: every requestAnimationFrame interval, long tasks (PerformanceObserver
// 'longtask') and performance.memory.usedJSHeapSize once per second. The node side switches the tag with setPhase()
// and drains the buffers periodically so a crashed page loses little.
import { distribution, mad, mean, median, percentileSorted, sortedCopy } from './stats.mjs';

/** Source of the init script (a plain function body; no closures over node state). */
export const SAMPLER_SOURCE = `(() => {
  if (window.__bench) return;
  let phase0 = 'setup';
  try { phase0 = sessionStorage.getItem('__benchPhase') || 'setup'; } catch (_) { /* no storage */ }
  const bench = { phase: phase0, frames: [], longtasks: [], heap: [], last: null };
  window.__bench = bench;
  const loop = (ts) => {
    if (bench.last !== null) bench.frames.push([bench.phase, ts - bench.last]);
    bench.last = ts;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) bench.longtasks.push([bench.phase, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch (_) { /* longtask unsupported */ }
  setInterval(() => {
    const m = performance.memory;
    if (m) bench.heap.push([bench.phase, m.usedJSHeapSize]);
  }, 1000);
})();`;

export class FrameCollector {
  constructor() {
    /** @type {Record<string, {frames:number[], longtasks:number[], heap:number[]}>} */
    this.byPhase = {};
    this.page = null;
    this.timer = null;
    this.draining = null;
  }

  attach(page) {
    this.page = page;
    this.timer = setInterval(() => {
      this.draining = this.drain().catch(() => {});
    }, 5000);
  }

  bucket(phase) {
    return (this.byPhase[phase] ??= { frames: [], longtasks: [], heap: [] });
  }

  async setPhase(name) {
    if (!this.page) return;
    // Pull what the old tag collected first so the switch is exact for the samples already taken.
    await this.drain();
    await this.page.evaluate((n) => {
      if (window.__bench) window.__bench.phase = n;
      try { sessionStorage.setItem('__benchPhase', n); } catch (_) { /* no storage */ }
    }, name).catch(() => {});
  }

  async drain() {
    if (!this.page || this.page.isClosed()) return;
    const data = await this.page
      .evaluate(() => {
        const b = window.__bench;
        if (!b) return null;
        const out = { frames: b.frames, longtasks: b.longtasks, heap: b.heap };
        b.frames = [];
        b.longtasks = [];
        b.heap = [];
        return out;
      })
      .catch(() => null);
    if (!data) return;
    for (const [phase, ms] of data.frames) this.bucket(phase).frames.push(ms);
    for (const [phase, ms] of data.longtasks) this.bucket(phase).longtasks.push(ms);
    for (const [phase, bytes] of data.heap) this.bucket(phase).heap.push(bytes);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.draining;
    await this.drain();
  }
}

/** Summary of one phase's frame data (intervals in ms). */
export function summarizeFrames({ frames, longtasks, heap }) {
  const sorted = sortedCopy(frames);
  const med = percentileSorted(sorted, 50);
  return {
    frames: frames.length,
    medianMs: med,
    madMs: mad(frames),
    p95Ms: percentileSorted(sorted, 95),
    p99Ms: percentileSorted(sorted, 99),
    maxMs: sorted.length ? sorted[sorted.length - 1] : NaN,
    fps: med > 0 ? 1000 / med : NaN,
    over50ms: frames.filter((v) => v > 50).length,
    over100ms: frames.filter((v) => v > 100).length,
    longTasks: longtasks.length,
    longTaskTotalMs: longtasks.reduce((a, b) => a + b, 0),
    heapMeanMB: heap.length ? mean(heap) / 1048576 : NaN,
  };
}

export { distribution, median };
