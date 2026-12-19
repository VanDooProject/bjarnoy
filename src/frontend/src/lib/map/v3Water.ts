// V3 river and bog generation for one green island: the entry point and the conversion to the existing river and bog tiles.
//
// `generateV3Water` lays out the bogs (v3Island.ts), traces the river network through them (v3Rivers.ts) and hands the result
// back as `RiverTile`s and `BogTile`s, so renderers and the API stay as they are. Bit-exact twin of the backend's
// `Bjarnoy.Domain.World.V3.V3Water` (src/shared/v3-water-golden.json).
import { coordKey, type AxialCoord } from '../hex/coords';
import { HexSet, classifyBog } from './bogGenerator';
import type { PeakPlan, PeakSpring } from './peakRule';
import { TILE_ORIENTATIONS, type BogTile, type RiverTile, type RiverTileShape, type RiverWidth, type Terrain } from './types';
import { V3_PARAMS, beachDistance, buildV3Island, peakSprings, placeBogCells, type V3BogKind, type V3Island, type V3Lake, type V3Params } from './v3Island';
import { graphRivers, type V3RiversOut } from './v3Rivers';

/** What the generator decided, by tile index into `island.tiles` (kept for tests and the worldgen preview). */
export interface V3Raw {
  island: V3Island;
  bog: Map<number, V3BogKind>;
  lakes: V3Lake[];
  rivers: V3RiversOut;
}

export interface V3Water {
  /** every river tile, sorted by (q, r); lake outlets and inlets run through bog creek tiles, which are bog tiles, not river tiles */
  rivers: RiverTile[];
  /** every bog tile, sorted by (q, r) */
  bogs: BogTile[];
  /** every spring tile that starts a river in `rivers`, by `coordKey`, with the plan's spring slot (its look) it sits on */
  springLooks: Map<string, PeakSpring>;
  raw: V3Raw;
}

/**
 * Rivers and bogs of one green island (generation version 2): `islandTiles` are the island's land hexes, `terrainOf` answers for
 * them, `plan` is the island's peak plan (the spring slots and gorges), `seed` is `worldSeed + islandIndex * 104_729`.
 */
export function generateV3Water(
  islandTiles: readonly AxialCoord[],
  terrainOf: (c: AxialCoord) => Terrain,
  plan: Pick<PeakPlan, 'springs' | 'gorges'>,
  seed: number,
  params: V3Params = V3_PARAMS,
): V3Water {
  const tiles = islandTiles.map((t) => ({ q: t.q, r: t.r })).sort((a, b) => a.q - b.q || a.r - b.r);
  const isl = buildV3Island(tiles, (q, r) => terrainOf({ q, r }), plan.springs, plan.gorges, seed);
  const beach = beachDistance(isl);
  const { bog, lakes } = placeBogCells(isl, beach, params);
  const land = isl.terrain.filter((t) => t !== 'sea').length;
  const planned = Math.max(1, Math.min(params.maxSprings, Math.round(land / params.tilesPerSpring)));
  const springs = peakSprings(isl, beach, bog, planned, params);
  const rivers = graphRivers(isl, beach, bog, lakes, springs, params);
  const raw: V3Raw = { island: isl, bog: rivers.bog, lakes, rivers };
  return { ...convertV3(raw, plan.springs, params), raw };
}

const opp = (d: number) => (d + 3) % 6;

/** The river tile shape from its in directions and its out direction (-1: none) — mirrors `RiverGenerator.ShapeOf`. */
function shapeOf(ins: number[], out: number): RiverTileShape {
  if (ins.length === 0) return 'spring';
  if (ins.length >= 2) return 'confluence';
  if (out < 0) return 'mouth';
  const opposite = opp(ins[0]!);
  const turn = Math.min((out - opposite + 6) % 6, (opposite - out + 6) % 6);
  return turn === 0 ? 'straight' : turn === 2 ? 'bend60' : 'bend';
}

/** Converts the generator's result into the river and bog tiles the renderers and the API know. */
export function convertV3(raw: V3Raw, springSlots: readonly PeakSpring[], params: V3Params = V3_PARAMS): Pick<V3Water, 'rivers' | 'bogs' | 'springLooks'> {
  const { island: isl, bog, rivers: net } = raw;
  const coord = (i: number): AxialCoord => ({ q: isl.tiles[i]!.q, r: isl.tiles[i]!.r });
  const nb = (i: number, d: number) => isl.nb[i * 6 + d]!;
  const dirOf = (a: number, b: number) => {
    for (let d = 0; d < 6; d++) if (nb(a, d) === b) return d;
    return -1;
  };

  // ---- bog tiles: the lakes, the shores and moss, and the creeks (a straight run from the lake outward)
  const lakeSet = new HexSet();
  const bogSet = new HexSet();
  for (const [i, kind] of bog) (kind === 'lake' ? lakeSet : bogSet).add(coord(i));
  const creek = new Map<string, { in: number; out: number }>();
  const mouth = new Map<string, { in: number; out: number; water: number }>();
  for (const c of net.creeks) {
    const water = opp(c.d);
    const inD = c.inlet ? c.d : water;
    const outD = c.inlet ? water : c.d;
    c.tiles.forEach((t, k) => {
      if (k === 0) mouth.set(coordKey(coord(t)), { in: inD, out: outD, water });
      else creek.set(coordKey(coord(t)), { in: inD, out: outD });
    });
  }
  const bogs = classifyBog(lakeSet, bogSet, creek, mouth, new Map());

  // ---- river tiles: every non-bog tile with a next tile; lake and creek tiles are bog
  const isRiverTile = (i: number) => !bog.has(i);
  const ins = new Map<number, number[]>();
  const bogIn = new Set<number>();
  for (const [p, n] of net.riverNext) {
    if (n < 0 || !isRiverTile(n)) continue;
    const list = ins.get(n) ?? [];
    list.push(dirOf(n, p));
    ins.set(n, list);
    if (!isRiverTile(p)) bogIn.add(n);
  }
  const tilesOf: number[] = [];
  for (const [t] of net.riverNext) if (isRiverTile(t)) tilesOf.push(t);
  const outOf = (t: number) => {
    const n = net.riverNext.get(t);
    return n === undefined || n < 0 ? -1 : dirOf(t, n);
  };
  const upstream = (t: number, d: number) => nb(t, d);

  // a stream that runs from its spring straight to the sea widens on the Straight tile nearest the mouth (the mouth itself when
  // there is none), like a v2 river
  const widenAt = new Set(net.widen);
  for (const c of net.mouths) {
    const chain: number[] = [];
    let t = c;
    let pure = false;
    for (let guard = 0; guard < isl.tiles.length; guard++) {
      chain.push(t);
      const list = ins.get(t) ?? [];
      if (bogIn.has(t) || widenAt.has(t) || list.length >= 2) break;
      if (list.length === 0) {
        pure = true;
        break;
      }
      t = upstream(t, list[0]!);
    }
    if (!pure) continue;
    const shapeAt = (x: number) => shapeOf(ins.get(x) ?? [], outOf(x));
    const pick = chain.find((x) => x !== c && x !== chain[chain.length - 1] && shapeAt(x) === 'straight');
    widenAt.add(pick ?? c);
  }

  // a stream also widens by length: on the first Straight tile at or after `streamWidenShare` of its run's length (the run ends at a
  // join, a creek, the sea or an earlier widening) that is no gorge, no mountain and not beside a mountain, and has no gorge below
  // it on the run (gorge art is stream only); mountain flanks below the widening are fine
  const mountainy = (t: number) => {
    if (isl.gorges.has(t) || isl.terrain[t] === 'mountain') return true;
    for (let d = 0; d < 6; d++) {
      const j = nb(t, d);
      if (j >= 0 && isl.terrain[j] === 'mountain') return true;
    }
    return false;
  };
  for (const spring of tilesOf) {
    if ((ins.get(spring) ?? []).length !== 0) continue;
    const run: number[] = [];
    let t = spring;
    for (let guard = 0; guard < isl.tiles.length; guard++) {
      if (run.length > 0 && (widenAt.has(t) || bogIn.has(t) || (ins.get(t) ?? []).length >= 2)) break;
      run.push(t);
      const nx = net.riverNext.get(t);
      if (nx === undefined || nx < 0 || !isRiverTile(nx)) break;
      t = nx;
    }
    let lastGorge = -1;
    run.forEach((x, k) => {
      if (isl.gorges.has(x)) lastGorge = k;
    });
    const target = Math.ceil(params.streamWidenShare * run.length);
    for (let k = Math.max(target, lastGorge + 1); k < run.length; k++) {
      if (!mountainy(run[k]!) && shapeOf(ins.get(run[k]!) ?? [], outOf(run[k]!)) === 'straight') {
        widenAt.add(run[k]!);
        break;
      }
    }
  }

  // widths in flow order: a spring is a stream; two streams meeting widen at the Y; a stream joining a river is the river-stream Y
  // (the join is always the wide Y, which draws at any widths); a lake's outlet and everything below a widening is river
  const width = new Map<number, RiverWidth>();
  const isRiver = new Map<number, boolean>();
  const pending = new Map<number, number>();
  for (const t of tilesOf) pending.set(t, (ins.get(t) ?? []).filter((d) => isRiverTile(upstream(t, d))).length);
  const queue = tilesOf.filter((t) => pending.get(t) === 0);
  const inDirs = new Map<number, number[]>();
  for (let h = 0; h < queue.length; h++) {
    const t = queue[h]!;
    const list = [...(ins.get(t) ?? [])].sort((a, b) => a - b);
    const out = outOf(t);
    const shape = shapeOf(list, out);
    if (bogIn.has(t)) {
      width.set(t, 'river');
      isRiver.set(t, true);
    } else if (shape === 'spring') {
      width.set(t, 'stream');
      isRiver.set(t, false);
    } else if (shape === 'confluence') {
      const a = isRiver.get(upstream(t, list[0]!))!;
      const b = isRiver.get(upstream(t, list[1]!))!;
      if (!a && !b) width.set(t, 'widen');
      else if (a && b) width.set(t, 'river');
      else {
        width.set(t, 'riverstream');
        if (a) list.reverse(); // the stream inflow first
      }
      isRiver.set(t, true);
    } else {
      const up = isRiver.get(upstream(t, list[0]!))!;
      if (widenAt.has(t) && !up) {
        width.set(t, 'widen');
        isRiver.set(t, true);
      } else {
        width.set(t, up ? 'river' : 'stream');
        isRiver.set(t, up);
      }
    }
    inDirs.set(t, list);
    const n = net.riverNext.get(t);
    if (n !== undefined && n >= 0 && isRiverTile(n) && pending.has(n)) {
      pending.set(n, pending.get(n)! - 1);
      if (pending.get(n) === 0) queue.push(n);
    }
  }

  const riverTiles: RiverTile[] = [];
  for (const t of queue) {
    const list = inDirs.get(t)!;
    const out = outOf(t);
    const c = coord(t);
    riverTiles.push({
      q: c.q,
      r: c.r,
      shape: shapeOf(list, out),
      inDirections: list.map((d) => TILE_ORIENTATIONS[d]!),
      outDirection: out >= 0 ? TILE_ORIENTATIONS[out]! : null,
      width: width.get(t)!,
    });
  }
  riverTiles.sort((a, b) => a.q - b.q || a.r - b.r);

  // ---- spring looks: every river-starting spring cell with the plan's slot it sits on
  const springLooks = new Map<string, PeakSpring>();
  for (const s of isl.springSlots) {
    const c = coord(s.i);
    const tile = riverTiles.find((x) => x.q === c.q && x.r === c.r);
    if (tile?.shape === 'spring') springLooks.set(coordKey(c), springSlots[s.slot]!);
  }
  return { rivers: riverTiles, bogs, springLooks };
}
