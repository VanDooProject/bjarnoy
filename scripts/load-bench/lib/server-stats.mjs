// Server-side resource samplers: the API process (one long-lived PowerShell child) and the Postgres container
// (`docker stats`). Both tag samples with the phase that is current when the sample arrives.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PS_SCRIPT = (pid) => `
$ErrorActionPreference = 'Stop'
$cores = [Environment]::ProcessorCount
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$p = Get-Process -Id ${pid}
$prevCpu = $p.TotalProcessorTime.TotalSeconds
$prevT = $sw.Elapsed.TotalSeconds
while ($true) {
  Start-Sleep -Milliseconds 1000
  $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
  if (-not $p) { [Console]::Out.WriteLine('{"gone":true}'); [Console]::Out.Flush(); break }
  $cpu = $p.TotalProcessorTime.TotalSeconds
  $t = $sw.Elapsed.TotalSeconds
  $busy = ($cpu - $prevCpu) / ($t - $prevT)
  $prevCpu = $cpu
  $prevT = $t
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $line = '{"t":' + $ts + ',"cpuCores":' + $busy.ToString('0.####', [Globalization.CultureInfo]::InvariantCulture) + ',"cpuPct":' + (100 * $busy / $cores).ToString('0.###', [Globalization.CultureInfo]::InvariantCulture) + ',"wsMB":' + ($p.WorkingSet64 / 1MB).ToString('0.#', [Globalization.CultureInfo]::InvariantCulture) + ',"threads":' + $p.Threads.Count + '}'
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
`;

export class ProcessSampler {
  constructor({ pid, getPhase, scriptDir }) {
    this.pid = pid;
    this.getPhase = getPhase;
    this.scriptDir = scriptDir;
    this.samples = [];
    this.child = null;
    this.timer = null;
    this.buffer = '';
    this.stderr = '';
  }

  start() {
    if (process.platform !== 'win32') {
      this.startProc();
      return;
    }
    const file = path.join(this.scriptDir, 'server-sampler.ps1');
    fs.writeFileSync(file, PS_SCRIPT(this.pid), 'utf8');
    this.spawnScript(file);
  }

  /** Linux: sample /proc/<pid>/stat and /status once a second (same sample fields as the PowerShell sampler). */
  startProc() {
    const tck = 100; // USER_HZ; 100 on every Linux we run on
    const cores = os.cpus().length;
    const read = () => {
      const f = fs.readFileSync(`/proc/${this.pid}/stat`, 'utf8').split(') ')[1].split(' ');
      const st = fs.readFileSync(`/proc/${this.pid}/status`, 'utf8');
      return { cpu: (+f[11] + +f[12]) / tck, rss: +/VmRSS:\s+(\d+)/.exec(st)[1] / 1024, thr: +/Threads:\s+(\d+)/.exec(st)[1], t: performance.now() / 1000 };
    };
    let prev = read();
    this.timer = setInterval(() => {
      try {
        const c = read();
        const busy = (c.cpu - prev.cpu) / (c.t - prev.t);
        prev = c;
        this.samples.push({ t: Date.now(), cpuCores: busy, cpuPct: (100 * busy) / cores, wsMB: c.rss, threads: c.thr, phase: this.getPhase() });
      } catch (e) {
        this.stderr += String(e);
      }
    }, 1000);
  }

  spawnScript(file) {
    this.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try {
          const s = JSON.parse(line);
          if (!s.gone) this.samples.push({ ...s, phase: this.getPhase() });
        } catch {
          // partial line
        }
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (c) => {
      this.stderr += c;
    });
    this.child.on('error', (err) => {
      this.stderr += String(err);
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.child && !this.child.killed) this.child.kill();
    this.child = null;
  }
}

export class DockerSampler {
  constructor({ container, getPhase, everyMs = 2000 }) {
    this.container = container;
    this.getPhase = getPhase;
    this.everyMs = everyMs;
    this.samples = [];
    this.timer = null;
    this.busy = false;
    this.lastError = null;
  }

  start() {
    this.timer = setInterval(() => this.sample(), this.everyMs);
  }

  sample() {
    if (this.busy) return;
    this.busy = true;
    const phase = this.getPhase();
    execFile('docker', ['stats', '--no-stream', '--format', '{{json .}}', this.container], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      this.busy = false;
      if (err) {
        this.lastError = String(err.message ?? err);
        return;
      }
      try {
        const s = JSON.parse(stdout.trim().split('\n')[0]);
        this.samples.push({
          t: Date.now(),
          phase,
          cpuPct: parseFloat(String(s.CPUPerc).replace('%', '')), // % of ONE core (can exceed 100)
          memMB: parseMem(String(s.MemUsage).split('/')[0]),
        });
      } catch (e) {
        this.lastError = String(e);
      }
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

function parseMem(text) {
  const m = /([\d.]+)\s*([KMG]i?B)/i.exec(text.trim());
  if (!m) return NaN;
  const value = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (unit.startsWith('g')) return value * 1024;
  if (unit.startsWith('k')) return value / 1024;
  return value;
}

/**
 * Whole-machine CPU (all logical cores = 100) every 2 s from os.cpus() deltas: on a desktop that also runs other programs,
 * this shows when the host itself is the limit rather than the API or Postgres.
 */
export class MachineSampler {
  constructor({ getPhase, intervalMs = 2000 }) {
    this.getPhase = getPhase;
    this.intervalMs = intervalMs;
    this.samples = [];
    this.timer = null;
    this.last = null;
  }

  static totals() {
    let idle = 0;
    let all = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      all += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    return { idle, all };
  }

  start() {
    this.last = MachineSampler.totals();
    this.timer = setInterval(() => {
      const now = MachineSampler.totals();
      const all = now.all - this.last.all;
      if (all > 0) this.samples.push({ t: Date.now(), phase: this.getPhase(), cpuPct: (100 * (all - (now.idle - this.last.idle))) / all });
      this.last = now;
    }, this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

/** Per-phase mean/max of a numeric field. */
export function aggregateByPhase(samples, field) {
  const byPhase = {};
  for (const s of samples) {
    if (!Number.isFinite(s[field])) continue;
    (byPhase[s.phase] ??= []).push(s[field]);
  }
  const out = {};
  for (const [phase, values] of Object.entries(byPhase)) {
    out[phase] = { samples: values.length, mean: values.reduce((a, b) => a + b, 0) / values.length, max: Math.max(...values) };
  }
  return out;
}

// Native (non-docker) Postgres: one postmaster plus one backend per connection, all named postgres. Sums their CPU
// (per-PID deltas, so a backend that starts mid-interval counts its CPU since start) and private memory.
const PG_PS_SCRIPT = `
$ErrorActionPreference = 'Continue'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$prev = @{}
$prevT = $sw.Elapsed.TotalSeconds
$first = $true
while ($true) {
  Start-Sleep -Milliseconds 2000
  $procs = @(Get-Process -Name postgres -ErrorAction SilentlyContinue)
  $t = $sw.Elapsed.TotalSeconds
  $delta = 0.0
  $mem = 0
  $next = @{}
  foreach ($p in $procs) {
    try { $cpu = $p.TotalProcessorTime.TotalSeconds } catch { continue }
    $before = 0.0
    if ($prev.ContainsKey($p.Id)) { $before = $prev[$p.Id] }
    $delta += ($cpu - $before)
    $next[$p.Id] = $cpu
    $mem += $p.PrivateMemorySize64
  }
  $busy = $delta / ($t - $prevT)
  $prev = $next
  $prevT = $t
  if ($first) { $first = $false; continue }
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $inv = [Globalization.CultureInfo]::InvariantCulture
  [Console]::Out.WriteLine('{"t":' + $ts + ',"cpuPct":' + (100 * $busy).ToString('0.##', $inv) + ',"memMB":' + ($mem / 1MB).ToString('0.#', $inv) + ',"procs":' + $procs.Count + '}')
  [Console]::Out.Flush()
}
`;

/** Same sample shape as DockerSampler (cpuPct = percent of ONE core, memMB), for Postgres run from native binaries. */
export class NativePgSampler extends ProcessSampler {
  constructor({ getPhase, scriptDir }) {
    super({ pid: 0, getPhase, scriptDir });
    this.lastError = null;
  }

  start() {
    const file = path.join(this.scriptDir, 'pg-sampler.ps1');
    fs.writeFileSync(file, PG_PS_SCRIPT, 'utf8');
    this.spawnScript(file);
  }
}

export function machineInfo() {
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
    cpuModel: cpus[0]?.model ?? 'unknown',
    logicalCores: cpus.length,
    totalRamGB: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    node: process.version,
  };
}
