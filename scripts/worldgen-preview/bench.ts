// World generation benchmark, client side: the real client generator (`worldGenerator.ts` and the per-island ports)
// timed per stage, per world (seed x generation version x radius). Prints Markdown. The server half is
// `src/backend/tools/Bjarnoy.WorldGenBench`; both are described in docs/tech/performance.md, "World generation benchmark".
//
//   cd src/frontend && npx tsx ../../scripts/worldgen-preview/bench.ts --seeds 1 --versions 1,2 --radii 1000,2000,4000
//
// What a live world costs the client is the first three columns groups: island shapes, peak plans (version 2) and
// per-hex terrain. The per-island passes (rivers and bogs, giants, camps) run on the client only in demo mode; they are
// timed on a sample of islands (`--sample`) and given per 1,000 hexes so a whole world can be estimated from them.
import { coordKey, type AxialCoord } from '../../src/frontend/src/lib/hex/coords';
import { placeCamps, placeWhaleRoads } from '../../src/frontend/src/lib/map/campPlacement';
import { placeGiants } from '../../src/frontend/src/lib/map/giantPlacement';
import { generateRiversWithBogs } from '../../src/frontend/src/lib/map/riverGenerator';
import {
  DEFAULT_GENERATION,
  enumerateIslandShapes,
  islandDepthAt,
  peakPlanAt,
  peakPlanFor,
  terrainAt,
  type WorldSeed,
} from '../../src/frontend/src/lib/map/worldGenerator';
import { findLandmasses } from './landmasses';

const MINIMUM_ISLAND_TILES = 6; // WorldGenerationOptions.MinimumIslandTiles

function parseList(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(',')) {
    const dash = part.indexOf('-', 1);
    if (dash < 0) {
      out.push(Number(part));
      continue;
    }
    for (let s = Number(part.slice(0, dash)); s <= Number(part.slice(dash + 1)); s++) out.push(s);
  }
  return out;
}

function opt(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : fallback;
}

function time<T>(fn: () => T): [T, number] {
  const t0 = performance.now();
  const result = fn();
  return [result, performance.now() - t0];
}

export interface ClientBenchRow {
  seed: number;
  version: number;
  radius: number;
  greenShapes: number;
  wastedShapes: number;
  islands: number;
  landHexes: number;
  shapesMs: number;
  peakPlans: number;
  peakPlansMs: number;
  slowestPeakPlanMs: number;
  scanMs: number;
  terrainUsPerHex: number;
  sampled: number;
  sampledHexes: number;
  riversMsPerKHex: number;
  giantsMsPerKHex: number;
  campsMsPerKHex: number;
}

/**
 * One world, cold: every cache of the generator is keyed by seed and generation constants, and each row has its own
 * radius (a generation constant), so nothing carries over from an earlier row.
 */
export function benchWorld(seed: number, version: number, radius: number, sample: number): ClientBenchRow {
  const world: WorldSeed = { seed, generation: { ...DEFAULT_GENERATION, worldRadius: radius, generationVersion: version } };

  // 1. Island shapes: the cell grid, on the client used by every terrain read.
  const [[green, wasted], shapesMs] = time(() => [enumerateIslandShapes(world), enumerateIslandShapes(world, true)] as const);

  // 2. Peak plans (version 2): one per green island, built on its first terrain read. Built here up front so the scan
  //    below measures terrain alone; on a live client this cost lands wherever an island's terrain is first read.
  let slowestPeakPlanMs = 0;
  let peakPlans = 0;
  const [, peakPlansMs] = time(() => {
    for (const shape of green) {
      const [plan, ms] = time(() => peakPlanFor(shape, world));
      if (plan) peakPlans++;
      if (ms > slowestPeakPlanMs) slowestPeakPlanMs = ms;
    }
  });

  // 3. Landmass scan (the backend's island finding: stride-2 box scan plus flood fill), then one more terrainAt over
  //    every land hex for the steady per-hex cost.
  const [{ landmasses }, scanMs] = time(() => findLandmasses(world, false, true));
  const kept = landmasses.filter((l) => l.tiles >= MINIMUM_ISLAND_TILES);
  let landHexes = 0;
  const [, terrainMs] = time(() => {
    for (const l of kept) {
      for (const t of l.tileList!) {
        terrainAt(t.q, t.r, world);
        landHexes++;
      }
    }
  });

  // 4. Per-island passes on an even sample of islands (by index), in the backend's order: rivers and bogs, giants,
  //    camps and whale roads.
  const step = Math.max(1, Math.floor(kept.length / Math.max(1, sample)));
  let riversMs = 0;
  let giantsMs = 0;
  let campsMs = 0;
  let sampled = 0;
  let sampledHexes = 0;
  for (let index = 0; index < kept.length && sampled < sample; index += step) {
    const tiles: AxialCoord[] = kept[index]!.tileList!;
    const terrainOf = (c: AxialCoord) => terrainAt(c.q, c.r, world);
    const isLand = (c: AxialCoord) => terrainAt(c.q, c.r, world) !== 'sea';
    const plan = peakPlanAt(tiles[0]!.q, tiles[0]!.r, world);
    const [generated, r] = time(() =>
      generateRiversWithBogs(tiles, terrainOf, (c) => islandDepthAt(c.q, c.r, world), isLand, seed, index, false, true, undefined, plan, {
        bogReach: world.generation.bogReach,
        bogGuaranteeMinTiles: world.generation.bogGuaranteeMinTiles,
      }),
    );
    const riverKeys = new Set(generated.rivers.map(coordKey));
    const [giants, g] = time(() => placeGiants(tiles, terrainOf, seed, index, (c) => riverKeys.has(coordKey(c)), false, plan));
    const plainBog = new Set(generated.bogs.filter((t) => t.kind === 'bog').map(coordKey));
    const [, c] = time(() => {
      placeCamps(tiles, terrainOf, generated.rivers, giants.map((p) => p.anchor), seed, index, false, plainBog);
      placeWhaleRoads(tiles, isLand, seed, index);
    });
    riversMs += r;
    giantsMs += g;
    campsMs += c;
    sampled++;
    sampledHexes += tiles.length;
  }
  const perK = (ms: number) => (sampledHexes ? (ms * 1000) / sampledHexes : 0);

  return {
    seed,
    version,
    radius,
    greenShapes: green.length,
    wastedShapes: wasted.length,
    islands: kept.length,
    landHexes,
    shapesMs,
    peakPlans,
    peakPlansMs,
    slowestPeakPlanMs,
    scanMs,
    terrainUsPerHex: landHexes ? (terrainMs * 1000) / landHexes : 0,
    sampled,
    sampledHexes,
    riversMsPerKHex: perK(riversMs),
    giantsMsPerKHex: perK(giantsMs),
    campsMsPerKHex: perK(campsMs),
  };
}

function main() {
  const seeds = parseList(opt('--seeds', '1'));
  const versions = parseList(opt('--versions', '1,2'));
  const radii = parseList(opt('--radii', '1000,2000,4000'));
  const sample = Number(opt('--sample', '20'));

  // Warm-up: JIT the generator paths on a small world of each version (its own radius, so it shares no cache).
  for (const v of versions) benchWorld(1, v, 400, 3);

  console.log(`machine: node ${process.version}, ${process.platform} ${process.arch}, single thread`);
  console.log();
  console.log(
    '| seed | v | radius | green+wasted shapes | islands | land hexes | shapes ms | peak plans | peak plans ms | slowest plan ms | scan ms | terrain µs/hex | sampled islands (hexes) | rivers+bogs ms/1k hex | giants ms/1k hex | camps ms/1k hex |',
  );
  console.log('|' + '---:|'.repeat(16));
  const f = (n: number, d = 0) => n.toFixed(d);
  for (const seed of seeds) {
    for (const version of versions) {
      for (const radius of radii) {
        const row = benchWorld(seed, version, radius, sample);
        console.log(
          `| ${row.seed} | ${row.version} | ${row.radius} | ${row.greenShapes}+${row.wastedShapes} | ${row.islands} | ${row.landHexes} | ${f(row.shapesMs)} | ${row.peakPlans} | ${f(row.peakPlansMs)} | ${f(row.slowestPeakPlanMs)} | ${f(row.scanMs)} | ${f(row.terrainUsPerHex, 2)} | ${row.sampled} (${row.sampledHexes}) | ${f(row.riversMsPerKHex, 1)} | ${f(row.giantsMsPerKHex, 1)} | ${f(row.campsMsPerKHex, 1)} |`,
        );
      }
    }
  }
}

main();
