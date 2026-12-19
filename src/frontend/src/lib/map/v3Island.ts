// V3 river and bog generation, part 1: the island input, the parameters and the bog layout (lakes, shores and moss).
// Plain functions over one island's tiles and terrain, no DOM and no I/O. Bit-exact twin of the backend's
// `Bjarnoy.Domain.World.V3` (`V3Island`, `V3Params`, `V3BogLayout`): the same hash and noise calls in the same order, so both
// sides give the same island (src/shared/v3-water-golden.json). The rivers are in v3Rivers.ts, the conversion to the
// existing river and bog tiles in v3Water.ts.
import type { Terrain } from './types';
import { hexDistance } from '../hex/coords';
import type { PeakGorge, PeakSpring } from './peakRule';
import { hash2, valueNoise } from './worldGenerator';

/** The six neighbour offsets, the order of `neighbors()` and `TILE_ORIENTATIONS`. */
export const V3_DIRS: readonly [number, number][] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

/** The V3 parameters (the approved "round 9: peak rules" configuration of the worldgen preview). */
export interface V3Params {
  /** farthest-point spread of the bogs over usable ground: the next bog goes where the island is farthest from every bog, until none is this far */
  cellSpacing: number;
  /** moss radius around the lake anchor */
  mossRadius: number;
  /** clear hexes kept between two bogs */
  bogGap: number;
  /** largest drawn lake size; tight ground falls back to smaller lakes down to 3 */
  lakeMax: number;
  /** target preferences in hexes: a join or a lake inlet counts this much closer, a new mouth this much further */
  joinBonus: number;
  lakeBonus: number;
  mouthPenalty: number;
  mouthSpacing: number;
  /** springs one delta (river mouth) may take */
  deltaCap: number;
  routeTries: number;
  routeBudget: number;
  bogEdgeCost: number;
  riverGapCost: number;
  exploreCost: number;
  meanderPasses: number;
  meanderRun: number;
  meanderBig: number;
  meanderGap: number;
  /** min beach distance for any bog tile (R7: more than 2 from sand and sea) */
  bogBeachMin: number;
  /** step cost beside the beach: x2 on the beach, x1 one in, x0.5, x0.25 */
  shoreCost: number;
  /** extra cost of a gorge hex */
  gorgeCost: number;
  /** share of river-less lakes that spawn a river, and of single-inlet lakes that become a sink */
  spawnChance: number;
  sinkChance: number;
  /** springs: one per this many land tiles, at most maxSprings, at least springSpacing apart */
  tilesPerSpring: number;
  maxSprings: number;
  springSpacing: number;
  /** a stream widens on the first Straight tile at or after this share of its run's length that is not beside a mountain and has no gorge below it on its run; 2 or more turns the rule off */
  streamWidenShare: number;
}

export const V3_PARAMS: V3Params = {
  cellSpacing: 10,
  mossRadius: 3,
  bogGap: 2,
  lakeMax: 6,
  joinBonus: 4,
  lakeBonus: 8,
  mouthPenalty: 10,
  mouthSpacing: 6,
  deltaCap: 4,
  routeTries: 6,
  routeBudget: 20000,
  bogEdgeCost: 6,
  riverGapCost: 3,
  exploreCost: 100,
  meanderPasses: 2,
  meanderRun: 2,
  meanderBig: 0.5,
  meanderGap: 1,
  bogBeachMin: 3,
  shoreCost: 12,
  gorgeCost: 2.5,
  spawnChance: 0.1,
  sinkChance: 0.05,
  tilesPerSpring: 170,
  maxSprings: 48,
  springSpacing: 6,
  streamWidenShare: 0.3,
};

/** What a bog tile is before the art is picked: moss, a lake tile or a shore (moss touching the lake). */
export type V3BogKind = 'moss' | 'lake' | 'shore';

export interface V3Lake {
  anchor: number;
  tiles: number[];
  /** 'river': a river runs through; 'still': none; 'spawn': it starts a river; 'sink': a river ends in it */
  role: 'river' | 'still' | 'spawn' | 'sink';
}

/** One island, indexed: tile i has neighbour `nb[i * 6 + d]` (-1: sea or another island). */
export interface V3Island {
  tiles: { q: number; r: number }[];
  terrain: Terrain[];
  nb: Int32Array;
  /** tile has a sea neighbour */
  coastal: Uint8Array;
  /** peak spring slots on a mountain of this island: the cell (index), its outflow edge and the slot's index in the plan */
  springSlots: { i: number; edge: number; slot: number }[];
  /** gorge cells (index) and their two gorge edges */
  gorges: Map<number, [number, number]>;
  seed: number;
}

export function buildV3Island(
  tiles: { q: number; r: number }[],
  terrainOf: (q: number, r: number) => Terrain,
  springs: readonly PeakSpring[],
  gorges: readonly PeakGorge[],
  seed: number,
): V3Island {
  const index = new Map<string, number>();
  tiles.forEach((t, i) => index.set(`${t.q},${t.r}`, i));
  const terrain = tiles.map((t) => terrainOf(t.q, t.r));
  const nb = new Int32Array(tiles.length * 6).fill(-1);
  const coastal = new Uint8Array(tiles.length);
  tiles.forEach((t, i) => {
    for (let d = 0; d < 6; d++) {
      const j = index.get(`${t.q + V3_DIRS[d]![0]},${t.r + V3_DIRS[d]![1]}`);
      if (j !== undefined) nb[i * 6 + d] = j;
      else coastal[i] = 1;
    }
  });
  const springSlots: { i: number; edge: number; slot: number }[] = [];
  springs.forEach((s, slot) => {
    const j = index.get(`${s.cellQ},${s.cellR}`);
    if (j !== undefined && terrain[j] === 'mountain') springSlots.push({ i: j, edge: s.edge, slot });
  });
  const gorgeMap = new Map<number, [number, number]>();
  for (const g of gorges) {
    const j = index.get(`${g.q},${g.r}`);
    if (j !== undefined) gorgeMap.set(j, [g.edgeA, g.edgeB]);
  }
  return { tiles, terrain, nb, coastal, springSlots, gorges: gorgeMap, seed };
}

/** Distance of every tile to the beach: 0 on sand or a coastal tile, BFS over the island. */
export function beachDistance(isl: V3Island): Int32Array {
  const n = isl.tiles.length;
  const dist = new Int32Array(n).fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isl.terrain[i] === 'sand' || isl.coastal[i]) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h]!;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j >= 0 && dist[j]! < 0) {
        dist[j] = dist[i]! + 1;
        queue.push(j);
      }
    }
  }
  return dist;
}

/** Binary min-heap of (key, value), ties broken by the smaller value. */
export class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    k.push(key);
    v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p]! < key || (k[p] === key && v[p]! <= val)) break;
      k[i] = k[p]!;
      v[i] = v[p]!;
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.k;
    const v = this.v;
    const top = v[0]!;
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && (k[c + 1]! < k[c]! || (k[c + 1] === k[c] && v[c + 1]! < v[c]!))) c++;
        if (lk < k[c]! || (lk === k[c] && lv <= v[c]!)) break;
        k[i] = k[c]!;
        v[i] = v[c]!;
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

/**
 * Grows a lake of `size` tiles from `anchor` in seeded random order, then fills every notch (a tile touching 4+ lake tiles,
 * or lake tiles in more than one run: rule R1), so the outline is irregular but every shore tile can be drawn.
 */
function growLake(isl: V3Island, anchor: number, size: number, fits: (i: number) => boolean, seed: number): number[] {
  const lake = new Set([anchor]);
  for (let step = 0; lake.size < size && step < size * 4; step++) {
    let best = -1;
    let bestV = Infinity;
    for (const t of lake) {
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[t * 6 + d]!;
        if (j < 0 || lake.has(j) || !fits(j)) continue;
        const v = hash2(isl.tiles[j]!.q + step, isl.tiles[j]!.r, seed);
        if (v < bestV) {
          bestV = v;
          best = j;
        }
      }
    }
    if (best < 0) break;
    lake.add(best);
  }
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const ring = new Set<number>();
    for (const t of lake) {
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[t * 6 + d]!;
        if (j >= 0 && !lake.has(j)) ring.add(j);
      }
    }
    for (const j of ring) {
      let mask = 0;
      for (let d = 0; d < 6; d++) if (lake.has(isl.nb[j * 6 + d]!)) mask |= 1 << d;
      let count = 0;
      let runs = 0;
      for (let d = 0; d < 6; d++) {
        if (mask & (1 << d)) count++;
        if (mask & (1 << d) && !(mask & (1 << ((d + 5) % 6)))) runs++;
      }
      if (count >= 4 || runs > 1) {
        lake.add(j);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return [...lake];
}

/**
 * The bogs of one island: sites placed farthest-point over the ground that can carry one (grass or forest, `bogBeachMin` from the
 * beach), each a grown lake, its shore, one ring of moss and moss grown outward in a lobe along the site's own axis.
 */
export function placeBogCells(isl: V3Island, beach: Int32Array, p: V3Params): { bog: Map<number, V3BogKind>; lakes: V3Lake[] } {
  const index = new Map<string, number>();
  isl.tiles.forEach((t, i) => index.set(`${t.q},${t.r}`, i));
  const at = (q: number, r: number) => index.get(`${q},${r}`) ?? -1;
  const bog = new Map<number, V3BogKind>();
  const lakes: V3Lake[] = [];
  const fits = (i: number) => i >= 0 && (isl.terrain[i] === 'grass' || isl.terrain[i] === 'forest') && beach[i]! >= p.bogBeachMin;
  // a new bog keeps bogGap clear hexes to every earlier bog, so bogs stay apart instead of merging into belts
  const clear = (i: number) => {
    const t = isl.tiles[i]!;
    const g = p.bogGap;
    for (let q = -g; q <= g; q++) {
      for (let r = Math.max(-g, -q - g); r <= Math.min(g, -q + g); r++) {
        const j = at(t.q + q, t.r + r);
        if (j >= 0 && bog.has(j)) return false;
      }
    }
    return true;
  };
  const free = (i: number) => fits(i) && clear(i);

  // one site at an anchor: a grown lake, its shore and one ring of moss (R7, R12), then moss grown outward. Lake sizes are
  // tried from the drawn size down to 3, so tight ground still gets a small lake
  const placeAt = (anchor: number, salt: number): boolean => {
    if (!free(anchor)) return false;
    const { q: aq, r: ar } = isl.tiles[anchor]!;
    const drawn = 3 + Math.floor(hash2(aq, ar, isl.seed + 711) * (p.lakeMax - 2));
    for (let size = drawn; size >= 3; size -= 2) {
      const lake = growLake(isl, anchor, size, free, isl.seed + 713 + salt);
      const lakeSet = new Set(lake);
      const need = new Set<number>();
      let ok = lake.every((i) => free(i));
      for (const i of lake) {
        if (!ok) break;
        const t = isl.tiles[i]!;
        for (let q = -2; q <= 2 && ok; q++) {
          for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
            const j = at(t.q + q, t.r + r);
            if (!free(j) || isl.terrain[j] === 'mountain') {
              ok = false;
              break;
            }
            need.add(j);
          }
        }
      }
      if (!ok) continue;
      const before = new Set(bog.keys());
      for (const j of need) {
        if (lakeSet.has(j)) bog.set(j, 'lake');
        else {
          const adj = [0, 1, 2, 3, 4, 5].some((d) => lakeSet.has(isl.nb[j * 6 + d]!));
          bog.set(j, adj ? 'shore' : 'moss');
        }
      }
      lakes.push({ anchor, tiles: lake, role: 'still' });
      // moss: grown outward from the shore over fitting ground, each tile costing 1 plus smooth noise, up to a reach
      // drawn per site; each bog leans along its own axis, so the moss runs out in a lobe, not a ring
      const reach = p.mossRadius * (0.8 + 1.2 * hash2(aq + 5, ar - 3, isl.seed + 723));
      const axis = Math.floor(hash2(aq - 7, ar + 11, isl.seed + 727) * 3);
      const nearOld = (j: number) => {
        const t = isl.tiles[j]!;
        const g = p.bogGap;
        for (let q = -g; q <= g; q++) {
          for (let r = Math.max(-g, -q - g); r <= Math.min(g, -q + g); r++) {
            const k = at(t.q + q, t.r + r);
            if (k >= 0 && before.has(k)) return true;
          }
        }
        return false;
      };
      const cost = new Map<number, number>();
      const open: number[] = [];
      for (const j of need) {
        if (bog.get(j) !== 'lake') {
          cost.set(j, 0);
          open.push(j);
        }
      }
      while (open.length) {
        open.sort((x, y) => cost.get(y)! - cost.get(x)!);
        const i = open.pop()!;
        const ci = cost.get(i)!;
        for (let d = 0; d < 6; d++) {
          const j = isl.nb[i * 6 + d]!;
          if (j < 0 || !fits(j) || nearOld(j)) continue;
          const t = isl.tiles[j]!;
          const across = d % 3 === axis ? 0 : 1.2;
          const nc = ci + 0.6 + across + 5 * valueNoise(t.q, t.r, isl.seed + 721, 2.5) ** 2;
          if (nc > reach || nc >= (cost.get(j) ?? Infinity)) continue;
          cost.set(j, nc);
          open.push(j);
        }
      }
      for (const j of cost.keys()) if (!bog.has(j)) bog.set(j, 'moss');
      return true;
    }
    return false;
  };

  // farthest-point over the ground that can carry a bog: the next bog goes where the island is farthest from every bog so
  // far, until no spot is cellSpacing away from one
  const ground: number[] = [];
  for (let i = 0; i < isl.tiles.length; i++) if (fits(i)) ground.push(i);
  const near = new Float64Array(isl.tiles.length).fill(Infinity);
  const dead = new Set<number>();
  const markFrom = () => {
    // multi-source BFS from all bog tiles, bounded by cellSpacing
    near.fill(Infinity);
    const q: number[] = [];
    for (const j of bog.keys()) {
      near[j] = 0;
      q.push(j);
    }
    for (let h = 0; h < q.length; h++) {
      const i = q[h]!;
      if (near[i]! >= p.cellSpacing) continue;
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[i * 6 + d]!;
        if (j >= 0 && near[j] === Infinity) {
          near[j] = near[i]! + 1;
          q.push(j);
        }
      }
    }
  };
  for (let guard = 0; guard < 400; guard++) {
    let best = -1;
    for (const c of ground) {
      if (dead.has(c) || bog.has(c)) continue;
      if (best < 0 || near[c]! > near[best]! || (near[c] === near[best] && beach[c]! > beach[best]!)) best = c;
    }
    if (best < 0 || near[best]! < p.cellSpacing) break;
    dead.add(best);
    if (placeAt(best, guard)) markFrom();
  }
  return { bog, lakes };
}

/**
 * Springs on the peak plan's spring slots: only a slot has spring art. A slot qualifies when the tile past its outflow edge is
 * open land (not sea, coast, sand, mountain or bog). The most inland first, then farthest-point with the spacing, up to `planned`.
 */
export function peakSprings(isl: V3Island, beach: Int32Array, bog: Map<number, V3BogKind>, planned: number, p: V3Params): number[] {
  const ok = isl.springSlots.filter((s) => {
    const e = isl.nb[s.i * 6 + s.edge]!;
    return e >= 0 && !isl.coastal[e] && !bog.has(e) && !bog.has(s.i) && isl.terrain[e] !== 'mountain' && isl.terrain[e] !== 'sand';
  });
  const out: number[] = [];
  const near = new Float64Array(ok.length).fill(Infinity);
  while (out.length < planned) {
    let best = -1;
    for (let k = 0; k < ok.length; k++) {
      if (out.includes(ok[k]!.i)) continue;
      const b = beach[ok[k]!.i]!;
      if (best < 0 || (out.length === 0 ? b > beach[ok[best]!.i]! : near[k]! > near[best]! || (near[k] === near[best] && b > beach[ok[best]!.i]!))) best = k;
    }
    if (best < 0 || (out.length > 0 && near[best]! < p.springSpacing)) break;
    out.push(ok[best]!.i);
    for (let k = 0; k < ok.length; k++) near[k] = Math.min(near[k]!, hexDistance(isl.tiles[ok[k]!.i]!, isl.tiles[ok[best]!.i]!));
  }
  return out;
}
