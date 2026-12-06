// Mountain generation version 1 against version 2, measured with the real generators over several seeds:
// mountain share of the green islands, v2 pieces per size and kind, springs and rivers per island, the look
// and tier of the springs that start a river, rivers crossing mountains (v2: gorges only), land cut off by
// mountains and wide rivers (the pathing-stats definition), valley candidates, dropped and truncated rivers
// and wall time. Prints Markdown tables.
//   cd src/frontend && npx tsx ../../scripts/worldgen-preview/mountain-stats.ts --seeds 1-8 --radius 1000
import { coordKey } from '../../src/frontend/src/lib/hex/coords';
import { DEFAULT_GENERATION, MOUNTAIN_GEN_V1, MOUNTAIN_GEN_V2, peakPlanAt, terrainAt, type WorldSeed } from '../../src/frontend/src/lib/map/worldGenerator';
import { findLandmasses } from './landmasses';
import { cutoffRegions } from './pathing-cutoff';
import { buildPathingWorld } from './pathing-world';
import { computeRivers } from './rivers';

const MIN_REGION = 10; // pathing-cutoff.ts's smallest size bucket starts at 10 hexes
const SIZES = [1, 2, 3, 4, 7, 10, 12, 19];
const KINDS = ['core', 'main', 'arm', 'foothill'] as const;

function parseSeeds(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(',')) {
    const [a, b] = part.split('-').map(Number) as [number, number | undefined];
    for (let s = a; s <= (b ?? a); s++) out.push(s);
  }
  return out;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : 0);
const median = (a: number[]) => {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '-');

export interface VersionStats {
  islands: number;
  land: number;
  mountains: number;
  shares: number[];
  springs: number[];
  rivers: number[];
  pieces: Map<number, number>;
  kinds: Map<string, number>;
  looks: Map<string, number>;
  tiers: Map<string, number>;
  startedRivers: number;
  mountainCrossings: number;
  gorgeCrossings: number;
  otherCrossings: number;
  cutHexes: number;
  cutRegions: number;
  cutRegionsBig: number;
  valleyCandidates: number;
  dropped: number;
  truncated: number;
  msPerSeed: number[];
}

function bump(m: Map<string, number>, k: string) {
  m.set(k, (m.get(k) ?? 0) + 1);
}

export function measure(version: number, seeds: readonly number[], radius: number): VersionStats {
  const v: VersionStats = {
    islands: 0, land: 0, mountains: 0, shares: [], springs: [], rivers: [], pieces: new Map(), kinds: new Map(), looks: new Map(), tiers: new Map(),
    startedRivers: 0, mountainCrossings: 0, gorgeCrossings: 0, otherCrossings: 0, cutHexes: 0, cutRegions: 0, cutRegionsBig: 0, valleyCandidates: 0,
    dropped: 0, truncated: 0, msPerSeed: [],
  };
  for (const seed of seeds) {
    const world: WorldSeed = { seed, generation: { ...DEFAULT_GENERATION, worldRadius: radius, mountainGenVersion: version } };
    const t0 = performance.now();
    const islands = findLandmasses(world, false, true).landmasses.filter((l) => l.tiles >= 6);
    const pw = buildPathingWorld(world); // terrain + rivers + bogs (computeRivers, cached)
    v.msPerSeed.push(performance.now() - t0);
    const field = computeRivers(world);
    for (const pi of field.perIsland) {
      v.springs.push(pi.stats.springs);
      v.rivers.push(pi.stats.rivers);
      for (const slot of pi.springLooks.values()) {
        bump(v.looks, slot.look);
        bump(v.tiers, slot.tier);
        v.startedRivers++;
      }
    }
    v.valleyCandidates += field.stats.valleyCandidates;
    v.dropped += field.stats.droppedRivers;
    v.truncated += field.stats.truncatedBranches;
    islands.forEach((island, index) => {
      const tiles = island.tileList!;
      const mountains = tiles.filter((c) => terrainAt(c.q, c.r, world) === 'mountain').length;
      v.islands++;
      v.land += tiles.length;
      v.mountains += mountains;
      v.shares.push(mountains / tiles.length);
      const plan = peakPlanAt(tiles[0]!.q, tiles[0]!.r, world);
      if (plan) {
        for (const p of plan.pieces) {
          v.pieces.set(p.cells.length, (v.pieces.get(p.cells.length) ?? 0) + 1);
          bump(v.kinds, p.kind);
        }
      }
      const gorges = new Set((plan?.gorges ?? []).map((g) => coordKey(g)));
      for (const t of tiles) {
        const tile = pw.riverAt(t);
        if (!tile || tile.shape === 'spring' || terrainAt(t.q, t.r, world) !== 'mountain') continue;
        v.mountainCrossings++;
        if (gorges.has(coordKey(t))) v.gorgeCrossings++;
        else v.otherCrossings++;
      }
      for (const r of cutoffRegions(tiles, pw, index)) {
        v.cutRegions++;
        v.cutHexes += r.tiles.length;
        if (r.tiles.length >= MIN_REGION) v.cutRegionsBig++;
      }
    });
    console.error(`v${version} seed ${seed}: ${islands.length} islands, ${v.msPerSeed[v.msPerSeed.length - 1]!.toFixed(0)} ms`);
  }
  return v;
}

function main(): void {
  const args = process.argv.slice(2);
  const opt = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1]! : d);
  const seeds = parseSeeds(opt('seeds', '1-8'));
  const radius = Number(opt('radius', '1000'));
  const a = measure(MOUNTAIN_GEN_V1, seeds, radius);
  const b = measure(MOUNTAIN_GEN_V2, seeds, radius);
  const row = (name: string, f: (v: VersionStats, two: boolean) => string) => `| ${name} | ${f(a, false)} | ${f(b, true)} |`;
  const n1 = (x: number) => x.toFixed(1);
  const lines = [
    `Mountain generation v1 vs v2, seeds ${seeds[0]}-${seeds[seeds.length - 1]}, radius ${radius}`,
    '',
    '| metric | v1 | v2 |',
    '|---|---|---|',
    row('green islands (>= 6 hexes) / land hexes', (v) => `${v.islands} / ${v.land}`),
    row('mountain hexes', (v) => String(v.mountains)),
    row('mountain share, whole sample (mountain / land hexes, sand incl.)', (v) => pct(v.mountains, v.land)),
    row('mountain share, median over islands (all islands)', (v) => `${(100 * median(v.shares)).toFixed(1)}%`),
    row('mountain share, median over islands with mountains', (v) => `${(100 * median(v.shares.filter((x) => x > 0))).toFixed(1)}%`),
    row('springs per island, mean / median', (v) => `${n1(mean(v.springs))} / ${n1(median(v.springs))}`),
    row('springs per island with springs, mean / median', (v) => `${n1(mean(v.springs.filter((x) => x > 0)))} / ${n1(median(v.springs.filter((x) => x > 0)))}`),
    row('rivers per island, mean / median', (v) => `${n1(mean(v.rivers))} / ${n1(median(v.rivers))}`),
    row('rivers per island with rivers, mean / median', (v) => `${n1(mean(v.rivers.filter((x) => x > 0)))} / ${n1(median(v.rivers.filter((x) => x > 0)))}`),
    row('river tiles on a mountain, not spring tiles', (v) => String(v.mountainCrossings)),
    row('  of those on gorge tiles', (v, two) => (two ? String(v.gorgeCrossings) : '-')),
    row('  of those on any other mountain hex', (v, two) => (two ? String(v.otherCrossings) : '-')),
    row(`cut-off walkable hexes (regions outside the largest)`, (v) => String(v.cutHexes)),
    row(`cut-off regions total / >= ${MIN_REGION} hexes`, (v) => `${v.cutRegions} / ${v.cutRegionsBig}`),
    row('valley candidates (river stats)', (v) => String(v.valleyCandidates)),
    row('dropped rivers', (v) => String(v.dropped)),
    row('truncated branches', (v) => String(v.truncated)),
    row('wall time per seed, terrain + rivers (mean / max ms)', (v) => `${v.msPerSeed.length ? mean(v.msPerSeed).toFixed(0) : 0} / ${Math.max(0, ...v.msPerSeed).toFixed(0)}`),
    '',
    'v2 placed pieces per size (cells) and kind',
    '',
    `| size | ${SIZES.join(' | ')} | all |`,
    `|---|${SIZES.map(() => '---').join('|')}|---|`,
    `| pieces | ${SIZES.map((s) => b.pieces.get(s) ?? 0).join(' | ')} | ${sum([...b.pieces.values()])} |`,
    '',
    `| kind | ${KINDS.join(' | ')} |`,
    `|---|${KINDS.map(() => '---').join('|')}|`,
    `| pieces | ${KINDS.map((k) => b.kinds.get(k) ?? 0).join(' | ')} |`,
    '',
    `v2 springs that start a river: ${b.startedRivers}`,
    '',
    '| look | rivers started | share |',
    '|---|---|---|',
    ...[...b.looks].sort((x, y) => y[1] - x[1]).map(([k, n]) => `| ${k} | ${n} | ${pct(n, b.startedRivers)} |`),
    '',
    '| tier | rivers started | share |',
    '|---|---|---|',
    ...[...b.tiers].sort((x, y) => y[1] - x[1]).map(([k, n]) => `| ${k} | ${n} | ${pct(n, b.startedRivers)} |`),
  ];
  console.log(lines.join('\n'));
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) main();
