// Aggregation of raw samples into results.json sections, and the summary.md renderer.
import { countBy, distribution } from './stats.mjs';
import { summarizeFrames } from './frames.mjs';
import { aggregateByPhase } from './server-stats.mjs';

/** Summary of request samples that all belong to one (phase, label) cell or one whole phase. */
export function summarizeRequests(samples, durationS) {
  const lat = samples.filter((s) => s.status > 0 && !s.error).map((s) => s.ms);
  const d = distribution(lat);
  return {
    count: samples.length,
    reqPerSec: durationS > 0 ? samples.length / durationS : NaN,
    p50: d.p50,
    p90: d.p90,
    p95: d.p95,
    p99: d.p99,
    max: d.max,
    mean: d.mean,
    statuses: countBy(samples, (s) => (s.status === 0 ? `error(${String(s.error ?? '').replace(/\d+/g, 'N').slice(0, 40)})` : String(s.status))),
    errors: samples.filter((s) => s.status === 0 || s.error).length,
    serverErrors: samples.filter((s) => s.status >= 500).length,
  };
}

/**
 * @param {Array} samples recorder samples
 * @param {Array<{name:string,start:number,end:number}>} phases
 * @returns {{byPhase: object, byLabel: object}} byLabel cells also carry the raw latencies (ms, completed requests only)
 */
export function buildRequestStats(samples, phases) {
  const durationOf = Object.fromEntries(phases.map((p) => [p.name, Math.max(0, (p.end - p.start) / 1000)]));
  const byPhaseSamples = {};
  for (const s of samples) (byPhaseSamples[s.phase] ??= []).push(s);

  const byPhase = {};
  const byLabel = {};
  for (const [phase, list] of Object.entries(byPhaseSamples)) {
    const dur = durationOf[phase] ?? 0;
    byPhase[phase] = { durationS: dur, ...summarizeRequests(list, dur) };
    const labels = {};
    for (const s of list) (labels[s.label] ??= []).push(s);
    byLabel[phase] = {};
    for (const [label, ls] of Object.entries(labels)) {
      byLabel[phase][label] = {
        ...summarizeRequests(ls, dur),
        rejections: countBy(ls.filter((s) => s.rejection), (s) => s.rejection),
        latenciesMs: ls.filter((s) => s.status > 0 && !s.error).map((s) => round(s.ms, 2)),
      };
    }
  }
  return { byPhase, byLabel };
}

/** Steady build orders (--order-every): outcome counts and latency of every `builds-steady` request. */
export function buildSteadyStats(samples) {
  const list = samples.filter((s) => s.label === 'builds-steady');
  const done = list.filter((s) => s.status > 0 && !s.error);
  const d = distribution(done.map((s) => s.ms));
  const share = (ms) => (list.length > 0 ? done.filter((s) => s.ms <= ms).length / list.length : NaN);
  return {
    sent: list.length,
    accepted: list.filter((s) => s.status >= 200 && s.status < 300).length,
    rejected: countBy(list.filter((s) => s.status === 409), (s) => s.rejection ?? 'unknown'),
    otherStatus: countBy(done.filter((s) => s.status >= 300 && s.status !== 409 && s.status < 500), (s) => String(s.status)),
    serverErrors: list.filter((s) => s.status >= 500).length,
    networkErrors: list.filter((s) => s.status === 0 || s.error).length,
    p50: d.p50,
    p95: d.p95,
    p99: d.p99,
    max: d.max,
    within1s: share(1000),
    within5s: share(5000),
  };
}

export function buildFrameStats(collector, phases) {
  const out = {};
  for (const p of phases) {
    const bucket = collector.byPhase[p.name];
    if (!bucket) continue;
    out[p.name] = { ...summarizeFrames(bucket), intervalsMs: bucket.frames.map((v) => round(v, 2)) };
  }
  return out;
}

export function buildServerStats({ processSamples, dockerSamples, machineSamples = [] }) {
  return {
    machine: { cpuPct: aggregateByPhase(machineSamples, 'cpuPct') },
    api: {
      cpuPct: aggregateByPhase(processSamples, 'cpuPct'),
      cpuCores: aggregateByPhase(processSamples, 'cpuCores'),
      workingSetMB: aggregateByPhase(processSamples, 'wsMB'),
      samples: processSamples,
    },
    postgres: {
      cpuPctOfOneCore: aggregateByPhase(dockerSamples, 'cpuPct'),
      memMB: aggregateByPhase(dockerSamples, 'memMB'),
      samples: dockerSamples,
    },
  };
}

// ------------------------------------------------------------------------------------------------ markdown

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${(100 * v).toFixed(1)} %` : '-');
const fmt = (v, digits = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '-');
export function round(v, digits = 1) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function table(headers, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map((_, i) => (i === 0 ? '---' : '---:'))), ...rows.map(line)].join('\n');
}

const statusText = (statuses) =>
  Object.entries(statuses)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(' ') || '-';

export function renderSummary(r) {
  const out = [];
  const m = r.meta;
  out.push(`# Load benchmark ${m.runId}`, '');
  out.push(
    `- Started ${m.startedAt}, finished ${m.finishedAt ?? 'n/a'}${m.aborted ? ' (**aborted: partial results**)' : ''}`,
    `- Commit \`${m.git}\`, ${(m.worlds?.length ?? 0) > 1 ? `${m.worlds.length} worlds: ${m.worlds.map((w) => `\`${w.name}\` (${w.id})`).join(', ')}` : `world \`${m.world?.name ?? '?'}\` (${m.world?.id ?? '?'})`}`,
    `- Players: ${m.players.ready} ready of ${m.players.requested} requested${m.players.failed.length ? `, ${m.players.failed.length} failed setup` : ''}; ` +
      `browser player: ${m.browser.enabled ? `yes (${m.browser.version}, headless=${m.browser.headless})` : 'no'}`,
    `- Machine: ${m.machine.os}, ${m.machine.cpuModel}, ${m.machine.logicalCores} logical cores, ${m.machine.totalRamGB} GB RAM, node ${m.machine.node}`,
  );
  if (m.browser.enabled) out.push(`- WebGL renderer: ${m.browser.webglRenderer}`);
  out.push(`- Parameters: \`${JSON.stringify(m.args)}\``);
  if (m.pollTemplate) {
    out.push(`- Poll template: ${m.pollTemplate.source}, ${m.pollTemplate.entries.length} URLs per player`);
  }
  if (m.push) {
    const ev = Object.entries(m.push.events).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
    out.push(`- Push stream (GET /worlds/{id}/events): ${m.push.connects} opened, ${m.push.connectFailures} refused or failed, ${m.push.drops} closed; events: ${ev}; ${m.push.refetches} refetches`);
  }
  out.push('');

  // ---- setup
  out.push('## Setup (not load)', '');
  out.push(`Wall time of the whole setup stage: ${fmt(r.setup.wallMs / 1000)} s for ${m.players.ready + m.players.failed.length} players.`, '');
  out.push(
    table(
      ['Request', 'n', 'p50 ms', 'p95 ms', 'max ms', 'errors'],
      Object.entries(r.setup.byLabel).map(([label, c]) => [label, c.count, fmt(c.p50), fmt(c.p95), fmt(c.max), c.errors]),
    ),
    '',
  );

  const measured = r.phases.filter((p) => p.name !== 'setup').map((p) => p.name);
  const loadPhases = measured.filter((n) => r.requests.byPhase[n]);

  // ---- backend per phase
  out.push('## Backend per phase (load generator)', '');
  out.push(
    table(
      ['Phase', 'dur s', 'req/s', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms', 'errors', '5xx'],
      loadPhases.map((n) => {
        const c = r.requests.byPhase[n];
        return [n, fmt(c.durationS, 0), fmt(c.reqPerSec, 1), fmt(c.p50), fmt(c.p95), fmt(c.p99), fmt(c.max), c.errors, c.serverErrors];
      }),
    ),
    '',
  );

  // ---- per label, players + burst phases
  out.push('## Per route (players and burst phases)', '');
  for (const n of loadPhases.filter((p) => p === 'players' || p.startsWith('burst-'))) {
    const cells = r.requests.byLabel[n] ?? {};
    out.push(`### ${n}`, '');
    out.push(
      table(
        ['Route', 'n', 'req/s', 'p50', 'p90', 'p95', 'p99', 'max', 'errors', 'statuses'],
        Object.entries(cells)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([label, c]) => [label, c.count, fmt(c.reqPerSec, 2), fmt(c.p50), fmt(c.p90), fmt(c.p95), fmt(c.p99), fmt(c.max), c.errors, statusText(c.statuses)]),
      ),
      '',
    );
  }

  // ---- bursts
  out.push('## Build bursts', '');
  if (r.bursts.length === 0) out.push('No burst ran.', '');
  else {
    const reasons = [...new Set(r.bursts.flatMap((b) => Object.keys(b.rejected)))].sort();
    out.push(
      table(
        ['Burst', 'settlements', 'fired', 'accepted', ...reasons.map((x) => `rej ${x}`), 'other status', '5xx', 'net errors', 'within 1 s', 'within 5 s', 'first-to-last response ms', 'first request to last response ms'],
        r.bursts.map((b) => [
          b.k,
          b.settlements,
          b.fired,
          b.accepted,
          ...reasons.map((x) => b.rejected[x] ?? 0),
          statusText(b.otherStatus),
          b.serverErrors,
          b.networkErrors,
          pct(b.within1s),
          pct(b.within5s),
          fmt(b.firstToLastResponseMs, 0),
          fmt(b.firstRequestToLastResponseMs, 0),
        ]),
      ),
      '',
    );
  }

  // ---- steady orders
  if (r.steadyOrders) {
    const s = r.steadyOrders;
    out.push('## Steady build orders (players phase, --order-every)', '');
    out.push(
      table(
        ['sent', 'accepted', 'rejections', 'other status', '5xx', 'net errors', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms', 'within 1 s', 'within 5 s'],
        [[s.sent, s.accepted, statusText(s.rejected), statusText(s.otherStatus), s.serverErrors, s.networkErrors, fmt(s.p50), fmt(s.p95), fmt(s.p99), fmt(s.max), pct(s.within1s), pct(s.within5s)]],
      ),
      '',
    );
  }

  // ---- server
  out.push('## Server resources per phase', '');
  out.push('Machine CPU is everything on the host, other programs included. API CPU is percent of the whole machine (all logical cores = 100); "cores" is busy cores. Postgres CPU is percent of ONE core (docker stats, or the sum of all postgres processes with -PgBin).', '');
  const sv = r.server;
  out.push(
    table(
      ['Phase', 'Machine CPU % mean', 'Machine CPU % max', 'API CPU % mean', 'API CPU % max', 'API cores max', 'API WS MB mean', 'API WS MB max', 'PG CPU % mean', 'PG CPU % max', 'PG mem MB max'],
      measured.map((n) => {
        const a = sv.api.cpuPct[n];
        const c = sv.api.cpuCores[n];
        const w = sv.api.workingSetMB[n];
        const pc = sv.postgres.cpuPctOfOneCore[n];
        const pm = sv.postgres.memMB[n];
        const mc = sv.machine?.cpuPct?.[n];
        return [n, fmt(mc?.mean), fmt(mc?.max), fmt(a?.mean), fmt(a?.max), fmt(c?.max, 2), fmt(w?.mean, 0), fmt(w?.max, 0), fmt(pc?.mean), fmt(pc?.max), fmt(pm?.max, 0)];
      }),
    ),
    '',
  );

  // ---- frames
  if (m.browser.enabled) {
    out.push('## Frontend frames per phase (browser player)', '');
    out.push(
      table(
        ['Phase', 'frames', 'median ms', 'MAD ms', 'p95 ms', 'p99 ms', 'max ms', 'fps', '>50 ms', '>100 ms', 'long tasks', 'long task ms', 'JS heap MB'],
        measured
          .filter((n) => r.frames[n])
          .map((n) => {
            const f = r.frames[n];
            return [n, f.frames, fmt(f.medianMs), fmt(f.madMs), fmt(f.p95Ms), fmt(f.p99Ms), fmt(f.maxMs), fmt(f.fps), f.over50ms, f.over100ms, f.longTasks, fmt(f.longTaskTotalMs, 0), fmt(f.heapMeanMB, 0)];
          }),
      ),
      '',
    );

    out.push("## Browser's own API requests per phase", '');
    out.push(
      table(
        ['Phase', 'n', 'req/s', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms', 'errors', '5xx'],
        measured
          .filter((n) => r.browserRequests.byPhase[n])
          .map((n) => {
            const c = r.browserRequests.byPhase[n];
            return [n, c.count, fmt(c.reqPerSec, 2), fmt(c.p50), fmt(c.p95), fmt(c.p99), fmt(c.max), c.errors, c.serverErrors];
          }),
      ),
      '',
    );
  }

  // ---- event loop
  out.push('## Load generator event-loop lag (ms)', '');
  out.push('If these are large the generator, not the server, is the bottleneck.', '');
  out.push(
    table(
      ['Phase', 'mean', 'p50', 'p99', 'max'],
      measured.filter((n) => r.eventLoop[n]).map((n) => [n, fmt(r.eventLoop[n].mean, 2), fmt(r.eventLoop[n].p50, 2), fmt(r.eventLoop[n].p99, 2), fmt(r.eventLoop[n].max, 2)]),
    ),
    '',
  );

  if (m.players.failed.length) {
    out.push('## Failed player setups', '');
    for (const f of m.players.failed) out.push(`- player ${f.index}: ${f.error}`);
    out.push('');
  }
  return out.join('\n');
}
