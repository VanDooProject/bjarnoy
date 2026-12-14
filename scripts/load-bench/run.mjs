#!/usr/bin/env node
// Load benchmark orchestrator. See README.md. Zero npm dependencies of its own: Playwright is borrowed from
// src/frontend/node_modules (only needed without --no-browser).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { ApiClient, Recorder } from './lib/api.mjs';
import { FrameCollector } from './lib/frames.mjs';
import { launchBrowserPlayer } from './lib/browser.mjs';
import {
  SimPlayer,
  pushStats,
  clearQueues,
  fallbackTemplate,
  fireBurst,
  loadCatalogue,
  loginAdmin,
  pickWorld,
  createWorlds,
  regrantAll,
  setupAll,
  tallyBurst,
  templateFromBrowser,
} from './lib/players.mjs';
import { buildFrameStats, buildRequestStats, buildSteadyStats, buildServerStats, renderSummary } from './lib/report.mjs';
import { DockerSampler, MachineSampler, NativePgSampler, ProcessSampler, machineInfo } from './lib/server-stats.mjs';
import { log, randomHex, sleep } from './lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

// ------------------------------------------------------------------------------------------------ CLI

const DEFAULTS = {
  base: null,
  stack: path.join(os.tmpdir(), 'bjarnoy-bench', 'api', 'bench-stack.json'),
  users: 50,
  burst: 60,
  'burst-window': 3000,
  bursts: 3,
  'phase-seconds': 60,
  out: null,
  headless: false,
  'no-browser': false,
  'no-push': false,
  channel: null,
  'setup-concurrency': 8,
  'new-worlds': 0,
  'world-radius': null,
  'world-max-players': null,
  'order-every': 0,
  'admin-user': null,
  'admin-password': null,
  pid: null,
  help: false,
};
const BOOLEAN = new Set(['headless', 'no-browser', 'no-push', 'help']);
const NUMBER = new Set(['users', 'burst', 'burst-window', 'bursts', 'phase-seconds', 'setup-concurrency', 'pid', 'new-worlds', 'world-radius', 'world-max-players', 'order-every']);

function parseArgs(argv) {
  const args = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i];
    if (!token.startsWith('--')) throw new Error(`unexpected argument ${token}`);
    token = token.slice(2);
    let value = null;
    const eq = token.indexOf('=');
    if (eq >= 0) {
      value = token.slice(eq + 1);
      token = token.slice(0, eq);
    }
    if (!(token in DEFAULTS)) throw new Error(`unknown flag --${token}`);
    if (BOOLEAN.has(token)) {
      args[token] = value === null ? true : value !== 'false';
      continue;
    }
    if (value === null) value = argv[++i];
    if (value === undefined) throw new Error(`--${token} needs a value`);
    args[token] = NUMBER.has(token) ? Number(value) : value;
    if (NUMBER.has(token) && !Number.isFinite(args[token])) throw new Error(`--${token} must be a number`);
  }
  return args;
}

const HELP = `node scripts/load-bench/run.mjs [flags]
  --base <url>             API origin (default: baseUrl from the stack file, else http://127.0.0.1:5290)
  --stack <file>           bench-stack.json written by stack.ps1 (default $TEMP/bjarnoy-bench/api/bench-stack.json)
  --users <n>              simulated players besides the browser player (default 50)
  --burst <n>              build POSTs per settlement per burst (default 60)
  --burst-window <ms>      spread of one burst (default 3000)
  --bursts <n>             number of bursts (default 3)
  --phase-seconds <s>      length of the idle, players and recovery phases (default 60)
  --out <dir>              result directory (default scripts/load-bench/results/<timestamp>/)
  --headless               run the browser headless (default: headed, real GPU)
  --no-browser             load only, no browser, no frame data
  --no-push                players do not hold GET /worlds/{id}/events (for a backend from before the push channel)
  --channel <name>         use an installed browser (chrome, msedge) instead of Playwright's Chromium
  --setup-concurrency <n>  parallel player setups (default 8)
  --new-worlds <n>         create n worlds (admin API) and spread the players round-robin over them (default 0: one existing joinable world)
  --world-radius <r>       radius of the created worlds (default: the API's default)
  --world-max-players <m>  max players of each created world (default ceil(users / n) + 10)
  --order-every <s>        during the players phase every player posts one build order every s seconds (default 0 = off)
  --admin-user/--admin-password/--pid   when there is no stack file`;

// ------------------------------------------------------------------------------------------------ main

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  let stack = {};
  if (fs.existsSync(args.stack)) {
    stack = JSON.parse(fs.readFileSync(args.stack, 'utf8').replace(/^﻿/, '')); // PowerShell 5.1 writes a BOM
  } else if (!args['admin-user']) {
    throw new Error(`stack file ${args.stack} not found (run stack.ps1, or pass --admin-user/--admin-password)`);
  }
  if (args['admin-user']) stack.adminUser = args['admin-user'];
  if (args['admin-password']) stack.adminPassword = args['admin-password'];
  if (args.pid) stack.apiPid = args.pid;
  const base = (args.base ?? stack.baseUrl ?? 'http://127.0.0.1:5290').replace(/\/+$/, '');
  if (!stack.adminUser || !stack.adminPassword) throw new Error('admin credentials missing');

  const runId = randomHex(3);
  const startedAt = new Date();
  const outDir = path.resolve(args.out ?? path.join(here, 'results', startedAt.toISOString().replace(/[:.]/g, '-')));
  fs.mkdirSync(outDir, { recursive: true });

  const abort = new AbortController();
  const { signal } = abort;
  let sigints = 0;
  process.on('SIGINT', () => {
    sigints += 1;
    if (sigints > 1) process.exit(130);
    log('Ctrl+C: stopping after the current step, partial results will be written (press again to quit now)');
    abort.abort();
  });

  // ---- phase bookkeeping
  const phases = [];
  const eventLoop = {};
  const loopHistogram = monitorEventLoopDelay({ resolution: 10 });
  loopHistogram.enable();
  let current = null;
  const getPhase = () => current?.name ?? 'setup';
  const frames = new FrameCollector();
  function closePhase() {
    if (!current) return;
    current.end = Date.now();
    const h = loopHistogram;
    eventLoop[current.name] = { mean: h.mean / 1e6, p50: h.percentile(50) / 1e6, p99: h.percentile(99) / 1e6, max: h.max / 1e6 };
    h.reset();
  }
  async function setPhase(name, note = '') {
    closePhase();
    current = { name, start: Date.now(), end: null };
    phases.push(current);
    log(`phase ${name}${note ? ` (${note})` : ''}`);
    await frames.setPhase(name);
  }

  // ---- clients and samplers
  const recorder = new Recorder();
  const browserRecorder = new Recorder();
  const api = new ApiClient({ base, recorder, getPhase });
  const machineSampler = new MachineSampler({ getPhase });
  const processSampler = stack.apiPid ? new ProcessSampler({ pid: stack.apiPid, getPhase, scriptDir: outDir }) : null;
  // stack.ps1 -PgBin runs Postgres from native binaries (no container): sum the postgres processes instead.
  const dockerSampler = stack.pgBin
    ? new NativePgSampler({ getPhase, scriptDir: outDir })
    : new DockerSampler({ container: stack.pgContainer ?? 'bjarnoy-bench-pg', getPhase });

  const meta = {
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    aborted: false,
    args: { ...args, 'admin-password': args['admin-password'] ? '***' : null },
    git: gitCommit(),
    machine: machineInfo(),
    world: null,
    worlds: [],
    players: { requested: args.users + 1, ready: 0, failed: [] },
    browser: { enabled: !args['no-browser'], headless: args.headless, version: null, webglRenderer: null },
    pollTemplate: null,
  };
  const setup = { wallMs: 0, playersWallMs: 0, browserWallMs: 0, stepTimings: {} };
  const bursts = [];
  let players = [];
  let simPlayers = [];
  let browserSession = null;
  let fatal = null;

  try {
    log(`run ${runId} against ${base}, output ${outDir}`);
    await setPhase('setup');
    machineSampler.start();
    processSampler?.start();
    dockerSampler.start();

    // ---- setup
    const health = await api.call({ path: '/health' });
    if (health.status !== 200) throw new Error(`GET /health answered ${health.status} ${health.error ?? ''}: is the stack up?`);

    const adminToken = await loginAdmin(api, stack);
    let worlds;
    if (args['new-worlds'] > 0) {
      const n = args['new-worlds'];
      worlds = await createWorlds(api, adminToken, {
        count: n,
        radius: args['world-radius'],
        maxPlayers: args['world-max-players'] ?? Math.ceil((args.users + 1) / n) + 10,
        runId,
        log,
      });
    } else {
      worlds = [await pickWorld(api, adminToken)];
    }
    meta.world = worlds[0];
    meta.worlds = worlds;
    const catalogue = await loadCatalogue(api);
    log(`${worlds.length} world(s): ${worlds.map((w) => `${w.name} (${w.id})`).join(', ')}; ${catalogue.placeable.length} placeable level-1 buildings`);

    const RESOURCES = 1e6;
    const setupStart = Date.now();
    log(`setting up ${args.users + 1} players (concurrency ${args['setup-concurrency']})`);
    const result = await setupAll(
      { api, adminToken, worlds, runId, catalogue, burstSize: args.burst, resources: RESOURCES },
      args.users + 1,
      args['setup-concurrency'],
      log,
    );
    players = result.players;
    meta.players.ready = players.length;
    meta.players.failed = result.failures;
    setup.playersWallMs = Date.now() - setupStart;
    for (const p of players) {
      for (const t of p.timings) (setup.stepTimings[t.step] ??= []).push(t.ms);
    }
    log(`${players.length} of ${args.users + 1} players ready in ${(setup.playersWallMs / 1000).toFixed(1)} s`);
    if (players.length === 0) throw new Error('no player could be set up');

    // ---- browser player
    const wantBrowser = !args['no-browser'];
    const browserPlayer = wantBrowser ? players[0] : null;
    const capture = { active: false, requests: [] };
    if (wantBrowser && !signal.aborted) {
      const t0 = Date.now();
      try {
        browserSession = await launchBrowserPlayer({
          repoRoot,
          base,
          player: browserPlayer,
          headless: args.headless,
          channel: args.channel ?? undefined,
          frames,
          recorder: browserRecorder,
          getPhase,
          capture,
          log,
          signal,
        });
        meta.browser.version = browserSession.version;
        meta.browser.webglRenderer = browserSession.webglRenderer;
      } catch (err) {
        log(`browser could not be started, continuing without it: ${err?.message ?? err}`);
        meta.browser.enabled = false;
        await browserSession?.close?.();
        browserSession = null;
      }
      setup.browserWallMs = Date.now() - t0;
    } else {
      meta.browser.enabled = false;
    }
    setup.wallMs = Date.now() - setupStart;

    // ---- phases
    const phaseMs = args['phase-seconds'] * 1000;
    let template = null;

    if (browserSession && !signal.aborted) {
      await setPhase('idle', `${args['phase-seconds']} s, browser only`);
      capture.active = true;
      const captureMs = Math.min(12_000, phaseMs);
      await sleep(captureMs, signal);
      capture.active = false;
      const fromBrowser = templateFromBrowser(capture.requests, { settlementId: browserPlayer.settlementId, worldId: browserPlayer.worldId });
      template = { source: 'browser', ...fromBrowser };
      if (template.entries.length === 0) {
        log('warning: the browser showed no repeated GETs in the capture window; using the built-in template');
        template = { source: 'fallback (browser captured nothing)', ...fallbackTemplate({ push: !args['no-push'] }) };
      }
      await sleep(phaseMs - captureMs, signal);
    }
    if (!template) template = { source: args['no-push'] ? 'fallback (pollLive in world.ts)' : 'fallback (push channel + messages poll)', ...fallbackTemplate({ push: !args['no-push'] }) };
    meta.pollTemplate = { source: template.source, entries: template.entries, dropped: template.dropped };
    log(`poll template (${template.source}): ${template.entries.length} URLs${template.dropped.length ? `, ${template.dropped.length} dropped (foreign ids)` : ''}`);

    simPlayers = players
      .filter((p) => p !== browserPlayer)
      .map((player) => new SimPlayer({ player, api, template, push: !args['no-push'], orderEverySeconds: args['order-every'] }));

    if (!signal.aborted) {
      await setPhase('players', `${simPlayers.length} polling players, ${args['phase-seconds']} s`);
      simPlayers.forEach((s) => {
        s.start();
        s.startOrders();
      });
      await sleep(phaseMs, signal);
      simPlayers.forEach((s) => s.stopOrders());
    }

    for (let k = 1; k <= args.bursts && !signal.aborted; k++) {
      await setPhase(`burst-${k}`, `${players.length} settlements x ${args.burst} builds over ${args['burst-window']} ms, then 20 s cool-down`);
      const burst = await fireBurst({ players, api, windowMs: args['burst-window'], signal });
      const tally = { k, settlements: players.length, ...tallyBurst(burst) };
      bursts.push(tally);
      log(
        `burst ${k}: ${tally.accepted}/${tally.fired} accepted, rejected ${JSON.stringify(tally.rejected)}, 5xx ${tally.serverErrors}, ` +
          `net errors ${tally.networkErrors}, first-to-last response ${tally.firstToLastResponseMs ?? '-'} ms`,
      );
      await sleep(20_000, signal);
      if (signal.aborted) break;

      await setPhase(`settle-${k}`, 'admin clears the queues, refills resources, 10 s');
      const cleared = await clearQueues({ players, api, adminToken });
      const failedClears = cleared.filter((c) => !c.ok).length;
      if (failedClears) {
        const reasons = {};
        for (const c of cleared.filter((r) => !r.ok)) reasons[c.error?.message ?? String(c.error)] = (reasons[String(c.error?.message ?? c.error)] ?? 0) + 1;
        log(`warning: ${failedClears} queue clears failed ${JSON.stringify(reasons)}`);
      }
      await regrantAll({ players, api, adminToken, amount: RESOURCES });
      await sleep(10_000, signal);
    }

    if (!signal.aborted) {
      await setPhase('recovery', `${args['phase-seconds']} s`);
      await sleep(phaseMs, signal);
    }
  } catch (err) {
    fatal = err;
    log(`FATAL: ${err?.stack ?? err}`);
  } finally {
    meta.push = args['no-push'] ? null : pushStats;
    meta.aborted = signal.aborted || fatal !== null;
    meta.finishedAt = new Date().toISOString();
    closePhase();
    simPlayers.forEach((s) => s.stop());
    machineSampler.stop();
    processSampler?.stop();
    dockerSampler.stop();
    loopHistogram.disable();
    if (browserSession) await browserSession.close().catch(() => {});
    api.destroy();

    // ---- results
    const requestStats = buildRequestStats(recorder.samples, phases);
    const browserStats = buildRequestStats(browserRecorder.samples, phases);
    const setupLabels = {};
    for (const [label, c] of Object.entries(requestStats.byLabel.setup ?? {})) {
      const { latenciesMs, ...rest } = c;
      setupLabels[label] = rest;
    }
    const results = {
      meta,
      fatal: fatal ? String(fatal?.stack ?? fatal) : null,
      phases: phases.map((p) => ({ ...p, durationS: p.end ? (p.end - p.start) / 1000 : null })),
      setup: { ...setup, byLabel: setupLabels },
      requests: requestStats,
      browserRequests: { byPhase: browserStats.byPhase, byLabel: browserStats.byLabel },
      bursts,
      steadyOrders: args['order-every'] > 0 ? buildSteadyStats(recorder.samples) : null,
      server: buildServerStats({ processSamples: processSampler?.samples ?? [], dockerSamples: dockerSampler.samples, machineSamples: machineSampler.samples }),
      frames: buildFrameStats(frames, phases),
      eventLoop,
      notes: {
        processSamplerStderr: processSampler?.stderr || null,
        dockerSamplerLastError: dockerSampler.lastError ?? (dockerSampler.stderr || null),
        postgres: stack.pgBin ? `native ${stack.pgBin}` : `container ${stack.pgContainer ?? 'bjarnoy-bench-pg'}`,
      },
    };
    fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results));
    fs.writeFileSync(path.join(outDir, 'summary.md'), renderSummary(results));
    log(`wrote ${path.join(outDir, 'results.json')} and summary.md`);
  }
  if (fatal) process.exitCode = 1;
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
