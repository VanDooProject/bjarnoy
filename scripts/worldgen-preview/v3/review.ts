// Builds the data for the V3 river/bog review artifact: real islands from the client generator, v2 as it is, and
// V3 variants from v3Generator.ts. Writes one JSON file the page draws from.
//
//   cd src/frontend && npx tsx ../../scripts/worldgen-preview/v3/review.ts --out /tmp/v3-review.json
import { writeFileSync } from 'node:fs';
import { generateRiversWithBogs } from '../../../src/frontend/src/lib/map/riverGenerator';
import { TILE_ORIENTATIONS, type Terrain } from '../../../src/frontend/src/lib/map/types';
import { DEFAULT_GENERATION, islandDepthAt, peakPlanAt, terrainAt, type WorldSeed } from '../../../src/frontend/src/lib/map/worldGenerator';
import { findLandmasses } from '../landmasses';
import { DIRS, V3_DEFAULTS, buildIsland, beachDistance, generateV3, type IslandInput, type IslandWater, type V3Params } from './v3Generator';

function opt(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : fallback;
}

const R4A = { tilesPerSpring: 250, maxSprings: 48, springSpacing: 6, cellSpacing: 16, mossRadius: 3, cellTries: 16 };
const R4B = { ...R4A, cellSpacing: 12, mossRadius: 2 };
const R6 = { ...R4B, dryPull: 150, mossCost: 4, lakePull: 120 };
const SPREAD = { ...R6, bogLayout: 'spread' as const, bogGap: 2, lakeMax: 6, mossRadius: 3, mossPatchFallback: false };
const D7 = { ...SPREAD, cellSpacing: 10, tilesPerSpring: 170 };
const G = { ...D7, riverAlgo: 'graph' as const };
const VARIANTS: { id: string; label: string; note: string; params: V3Params }[] = [
  { id: 'd7', label: 'Round 7 D (walk)', note: 'the chosen round 7 variant, for comparison', params: { ...D7 } },
  { id: 'a', label: 'Network A', note: 'one pass; shortest real-cost path, then 2 bend passes (runs of 2+, half of them 2 hexes wide)', params: { ...G } },
  { id: 'b', label: 'Network B: more lakes', note: 'as A; lake inlet counts 16 cheaper, new mouth 14 dearer', params: { ...G, lakeBonus: 16, mouthPenalty: 14 } },
  { id: 'c', label: 'Network C: calmer', note: 'one bend pass, runs of 3+, mostly 1 hex wide', params: { ...G, meanderPasses: 1, meanderRun: 3, meanderBig: 0.25 } },
  { id: 'd', label: 'Network D: wilder', note: '3 bend passes, bends right after each other', params: { ...G, meanderPasses: 3, meanderGap: 0, meanderBig: 0.7 } },
];

interface PanelOut {
  id: string;
  label: string;
  note: string;
  ms: number;
  rivers: number[][]; // [tile, next] pairs as flat [a,b,flow]
  springs: number[];
  bog: [number, number][]; // tile, 0 moss 1 lake 2 shore
  lakes: { tiles: number[]; role: string }[];
  stats: Record<string, string | number>;
}

function stats(isl: IslandInput, w: IslandWater & { drySpots?: number[] }, beach: Int32Array, ms: number): Record<string, string | number> {
  const land = isl.terrain.length;
  // sinuosity per river: walk from each spring until a mouth / join end
  const sin: number[] = [];
  for (const s of w.springs) {
    let x = s;
    let steps = 0;
    const seen = new Set<number>();
    while (x >= 0 && !seen.has(x)) {
      seen.add(x);
      const nx = w.riverNext.get(x);
      if (nx === undefined || nx < 0) break;
      x = nx;
      steps++;
    }
    const a = isl.tiles[s]!;
    const b = isl.tiles[x]!;
    const d = (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
    if (d >= 4) sin.push(steps / d);
  }
  sin.sort((p, q) => p - q);
  // longest run of river tiles 1-2 hexes behind the beach, not counting the last 4 tiles before the river's end
  let longestRun = 0;
  for (const s of w.springs) {
    const path: number[] = [];
    let x = s;
    const seen = new Set<number>();
    while (x >= 0 && !seen.has(x)) {
      seen.add(x);
      path.push(x);
      const nx = w.riverNext.get(x);
      if (nx === undefined) break;
      x = nx;
    }
    let run = 0;
    for (let k = 0; k < path.length - 4; k++) {
      const t = path[k]!;
      if (beach[t]! <= 2 && !w.bog.has(t)) run++;
      else run = 0;
      longestRun = Math.max(longestRun, run);
    }
  }
  const mouths = new Set<number>();
  for (const [t, nx] of w.riverNext) if (nx < 0 && isl.coastal[t]) mouths.add(t);
  let hug = 0;
  let river = 0;
  for (const t of w.riverNext.keys()) {
    if (w.bog.has(t)) continue;
    river++;
    if (beach[t]! >= 1 && beach[t]! <= 2) hug++;
  }
  // distance to plain moss over green land
  const md = new Int32Array(land).fill(-1);
  const q: number[] = [];
  for (const [t, k] of w.bog) {
    if (k === 'moss') {
      md[t] = 0;
      q.push(t);
    }
  }
  for (let h = 0; h < q.length; h++) {
    const i = q[h]!;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j >= 0 && md[j]! < 0) {
        md[j] = md[i]! + 1;
        q.push(j);
      }
    }
  }
  const green: number[] = [];
  let unreached = 0;
  for (let i = 0; i < land; i++) {
    if (isl.terrain[i] !== 'grass' && isl.terrain[i] !== 'forest') continue;
    if (md[i]! < 0) unreached++;
    else green.push(md[i]!);
  }
  green.sort((a, b) => a - b);
  const pct = (arr: number[], p: number) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))]! : NaN);
  const roles: Record<string, number> = { river: 0, still: 0, spawn: 0, sink: 0 };
  for (const l of w.lakes) roles[l.role] = (roles[l.role] ?? 0) + 1;
  const bogTiles = w.bog.size;
  const greenLand = green.length + unreached;
  const farFromMoss = green.filter((d) => d > 12).length + unreached;
  return {
    'time ms': ms.toFixed(1),
    rivers: w.springs.length,
    'rivers ending inland (must be 0)': [...w.riverNext].filter(([t, nx]) => nx < 0 && !isl.coastal[t] && !w.bog.has(t)).length,
    'springs on the busiest delta': (() => { const per = new Map<number, number>(); for (const sp of w.springs) { let x = sp; const seen = new Set<number>(); while ((w.riverNext.get(x) ?? -1) >= 0 && !seen.has(x)) { seen.add(x); x = w.riverNext.get(x)!; } per.set(x, (per.get(x) ?? 0) + 1); } return Math.max(0, ...per.values()); })(),
    'deltas (springs per delta)': `${mouths.size} (${mouths.size ? (w.springs.length / mouths.size).toFixed(1) : '–'})`,
    'longest run behind the beach (tiles)': longestRun,
    'median sinuosity': sin.length ? pct(sin, 0.5).toFixed(2) : '–',
    'river tiles 1–2 hexes behind the beach': river ? `${((hug * 100) / river).toFixed(0)}%` : '–',
    'bog share of land': `${((bogTiles * 100) / land).toFixed(1)}%`,
    'lakes: river / still / spawn / sink': `${roles.river} / ${roles.still} / ${roles.spawn} / ${roles.sink}`,
    'moss patches (no water)': w.mossPatches,
    'widening tiles (stream to river before a bog)': (w as { widen?: number[] }).widen?.length ?? '–',
    'streams on moss (must be 0)': [...w.riverNext.keys()].filter((t) => (w.bog.get(t) === 'moss' || w.bog.get(t) === 'shore') && (w.flow.get(t) ?? 0) < 2).length,
    ...(w.drySpots ? { 'dry spots with a river / all': `${w.drySpots.filter((x) => w.riverNext.has(x)).length} / ${w.drySpots.length}` } : {}),
    'distance to moss p50 / p95': greenLand ? `${pct(green, 0.5)} / ${unreached / greenLand > 0.05 ? '∞' : pct(green, 0.95)}` : '–',
    'green land > 12 from moss': greenLand ? `${((farFromMoss * 100) / greenLand).toFixed(0)}%` : '–',
  };
}

function panel(id: string, label: string, note: string, isl: IslandInput, w: IslandWater, ms: number, beach: Int32Array): PanelOut {
  const rivers: number[][] = [];
  for (const [a, b] of w.riverNext) rivers.push([a, b, w.flow.get(a) ?? 1]);
  return {
    id,
    label,
    note,
    ms,
    rivers,
    springs: w.springs,
    bog: [...w.bog].map(([t, k]) => [t, k === 'moss' ? 0 : k === 'lake' ? 1 : 2]),
    lakes: w.lakes.map((l) => ({ tiles: l.tiles, role: l.role })),
    stats: stats(isl, w, beach, ms),
  };
}

function v2Water(isl: IslandInput, world: WorldSeed, islandIndex: number): [IslandWater, number] {
  const index = new Map<string, number>();
  isl.tiles.forEach((t, i) => index.set(`${t.q},${t.r}`, i));
  const plan = peakPlanAt(isl.tiles[0]!.q, isl.tiles[0]!.r, world);
  const t0 = performance.now();
  const gen = generateRiversWithBogs(
    isl.tiles,
    (c) => terrainAt(c.q, c.r, world),
    (c) => islandDepthAt(c.q, c.r, world),
    (c) => terrainAt(c.q, c.r, world) !== 'sea',
    world.seed,
    islandIndex,
    false,
    true,
    undefined,
    plan,
    { bogReach: world.generation.bogReach, bogGuaranteeMinTiles: world.generation.bogGuaranteeMinTiles },
  );
  const ms = performance.now() - t0;
  const riverNext = new Map<number, number>();
  const flow = new Map<number, number>();
  const springs: number[] = [];
  const link = (q: number, r: number, out: string | null, ins: unknown[], width?: string) => {
    const i = index.get(`${q},${r}`);
    if (i === undefined) return;
    let next = -1;
    if (out) {
      const d = DIRS[TILE_ORIENTATIONS.indexOf(out as never)]!;
      next = index.get(`${q + d[0]},${r + d[1]}`) ?? -1;
    }
    riverNext.set(i, next);
    flow.set(i, width === 'stream' ? 1 : 3);
    if (ins.length === 0) springs.push(i);
  };
  for (const t of gen.rivers) link(t.q, t.r, t.outDirection, t.inDirections, t.width);
  const bog = new Map<number, 'moss' | 'lake' | 'shore'>();
  const lakeTiles: number[] = [];
  for (const b of gen.bogs) {
    const i = index.get(`${b.q},${b.r}`);
    if (i === undefined) continue;
    if (b.kind === 'creek' || b.kind === 'creekspring') {
      link(b.q, b.r, b.outDirection, b.kind === 'creekspring' ? [] : b.inDirections, 'river');
      if (b.kind === 'creekspring') springs.pop();
    }
    bog.set(i, b.kind === 'bog' || b.kind === 'creek' || b.kind === 'creekspring' ? 'moss' : b.kind === 'lake' ? 'lake' : 'shore');
    if (b.kind === 'lake') lakeTiles.push(i);
  }
  // group lake tiles into lakes
  const lakes: IslandWater['lakes'] = [];
  const seen = new Set<number>();
  const lakeSet = new Set(lakeTiles);
  for (const s of lakeTiles) {
    if (seen.has(s)) continue;
    const tiles: number[] = [];
    const st = [s];
    seen.add(s);
    while (st.length) {
      const x = st.pop()!;
      tiles.push(x);
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[x * 6 + d]!;
        if (j >= 0 && lakeSet.has(j) && !seen.has(j)) {
          seen.add(j);
          st.push(j);
        }
      }
    }
    lakes.push({ anchor: tiles[0]!, tiles, role: 'river' });
  }
  return [{ riverNext, springs, flow, bog, lakes, mossPatches: 0 }, ms];
}

function islandData(world: WorldSeed, name: string, tilesList: { q: number; r: number }[], islandIndex: number) {
  const plan = peakPlanAt(tilesList[0]!.q, tilesList[0]!.r, world);
  const springCells = (plan?.springs ?? []).map((s) => ({ q: s.cellQ, r: s.cellR, edge: s.edge }));
  const seed = world.seed + islandIndex * 104_729;
  const isl = buildIsland(tilesList, (q, r) => terrainAt(q, r, world), springCells, seed);
  const beach = beachDistance(isl);
  const panels: PanelOut[] = [];
  const [w2, ms2] = v2Water(isl, world, islandIndex);
  panels.push(panel('v2', 'v2 today', 'drainage per river, bog sites cut into rivers, guarantee', isl, w2, ms2, beach));
  for (const v of VARIANTS) {
    const params = { ...V3_DEFAULTS, ...v.params };
    generateV3(isl, params); // warm
    const t0 = performance.now();
    const w = generateV3(isl, params);
    const ms = performance.now() - t0;
    panels.push(panel(v.id, v.label, v.note, isl, w, ms, beach));
  }
  const T: Record<Terrain, number> = { sea: 0, sand: 1, grass: 2, forest: 3, mountain: 4, bog: 2, lake: 0, inlandlake: 0 };
  return {
    name,
    size: tilesList.length,
    q: isl.tiles.map((t) => t.q),
    r: isl.tiles.map((t) => t.r),
    terrain: isl.terrain.map((t) => T[t]),
    panels,
  };
}

function main() {
  const out = opt('--out', '/tmp/v3-review.json');
  const islands = [];
  // seed 1, version 2, radius 1000: three green islands of different sizes
  const w1: WorldSeed = { seed: 1, generation: { ...DEFAULT_GENERATION, worldRadius: 1000, generationVersion: 2 } };
  const found1 = findLandmasses(w1, false, true).landmasses.filter((l) => l.tiles >= 6);
  const pick = (target: number) => {
    let best = 0;
    for (let i = 0; i < found1.length; i++) if (Math.abs(found1[i]!.tiles - target) < Math.abs(found1[best]!.tiles - target)) best = i;
    return best;
  };
  for (const target of Number(opt('--small', '1')) ? [1500, 4000, 9000] : []) {
    const i = pick(target);
    console.error(`seed 1 island ${i}: ${found1[i]!.tiles} tiles`);
    islands.push(islandData(w1, `seed 1 · island ${i} · ${found1[i]!.tiles} hexes`, found1[i]!.tileList!, i));
  }
  if (Number(opt('--newpeaks', '1'))) {
    const wn: WorldSeed = { seed: 676522584, generation: { ...DEFAULT_GENERATION, worldRadius: 4000, generationVersion: 2 } };
    const foundN = findLandmasses(wn, false, true).landmasses.filter((l) => l.tiles >= 6);
    const i = Number(opt('--island', '904'));
    console.error(`NewPeaks island ${i}: ${foundN[i]!.tiles} tiles`);
    islands.push(islandData(wn, `NewPeaks · island ${i} · ${foundN[i]!.tiles} hexes`, foundN[i]!.tileList!, i));
  }
  writeFileSync(out, JSON.stringify({ variants: VARIANTS, islands }));
  for (const isl of islands) {
    console.error(isl.name);
    for (const p of isl.panels) console.error('  ', p.label, JSON.stringify(p.stats));
  }
}

main();
