import { DEFAULT_GENERATION, terrainAt, type WorldSeed } from '../../../../src/frontend/src/lib/map/worldGenerator';
import { findLandmasses } from '../../landmasses';
import { V3_DEFAULTS, buildIsland, generateV3, type V3Params } from '../v3Generator';

const R4A = { tilesPerSpring: 250, maxSprings: 48, springSpacing: 6, cellSpacing: 16, mossRadius: 3, cellTries: 16 };
const R4B = { ...R4A, cellSpacing: 12, mossRadius: 2 };
const R6 = { ...R4B, dryPull: 150, mossCost: 4, lakePull: 120 };
const SPREAD = { ...R6, bogLayout: 'spread' as const, bogGap: 2, lakeMax: 6, mossRadius: 3, mossPatchFallback: false };
const D7 = { ...SPREAD, cellSpacing: 10, tilesPerSpring: 170 };
const G = { ...D7, riverAlgo: 'graph' as const };
const params: V3Params = { ...V3_DEFAULTS, ...G };

function run(seed: number, radius: number, picks: number[]) {
  const w: WorldSeed = { seed, generation: { ...DEFAULT_GENERATION, worldRadius: radius, generationVersion: 2 } };
  const found = findLandmasses(w, false, true).landmasses.filter((l) => l.tiles >= 6);
  for (const idx of picks) {
    const list = found[idx]!.tileList!;
    const isl = buildIsland(list, (q, r) => terrainAt(q, r, w), [], seed + idx * 104_729);
    generateV3(isl, params);
    const times: number[] = [];
    let res = generateV3(isl, params);
    times.length = 0;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      res = generateV3(isl, params);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const cnt = [0, 0, 0];
    let bogChk = 0;
    for (const [t, kind] of res.bog) { const c = kind === 'moss' ? 0 : kind === 'lake' ? 1 : 2; cnt[c]!++; bogChk += t * 31 + c; }
    const roles: Record<string, number> = { river: 0, still: 0, spawn: 0, sink: 0 };
    for (const l of res.lakes) roles[l.role]!++;
    let riverChk = 0;
    for (const [t, nx] of res.riverNext) riverChk += t * 31 + nx;
    let springChk = 0;
    res.springs.forEach((s, k) => (springChk += (k + 1) * s));
    let lakeChk = 0;
    const roleN: Record<string, number> = { river: 0, still: 1, spawn: 2, sink: 3 };
    for (const l of res.lakes) { let s = 0; for (const t of l.tiles) s += t; lakeChk += s * 7 + l.anchor + roleN[l.role]!; }
    let flowChk = 0;
    for (const [t, f] of res.flow) flowChk += t * 31 + f;
    console.log(`island seed=${seed} idx=${idx}: tiles=${list.length} bog(moss=${cnt[0]},lake=${cnt[1]},shore=${cnt[2]}) lakes(river=${roles.river},still=${roles.still},spawn=${roles.spawn},sink=${roles.sink}) rivertiles=${res.riverNext.size} mouths=${res.mouths!.length} springs=${res.springs.length} riverChk=${riverChk} bogChk=${bogChk} springChk=${springChk} lakeChk=${lakeChk} flowChk=${flowChk}`);
    console.log(`  timing seed=${seed} idx=${idx}: median=${times[2]!.toFixed(2)} ms runs=[${times.map((t) => t.toFixed(2)).join(', ')}]`);
  }
}
run(1, 1000, [51, 33, 38]);
run(676522584, 4000, [904]);
