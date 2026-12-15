// V3 rivers, round 8: a one-pass river network.
//
// Springs (mountains) and bog lakes are nodes. They are taken upstream first (highest sea cost first), and each is
// routed exactly once to a downstream target: a free lake inlet, a join with an existing river, or a new mouth. A lake
// that received a river is routed in its turn from one of its outlets, so rivers pass through lakes. Lake inlets and
// outlets are fixed straight creeks through the moss (the bog art's creek rules), padded with moss where the bog is
// thin. Every delta takes at most `deltaCap` springs, checked when a target is picked, so nothing is traced twice.
//
// Shape: each route is one A* whose step cost adds the squared distance to a guide curve. The curve is the straight
// line from source to target with fractal midpoint displacement, so rivers swing in irregular bends of every size
// instead of following the cost field's straight lines or a fixed left-right zigzag.

import { hash2 } from '../../../src/frontend/src/lib/map/worldGenerator';
import { MinHeap, hexDist, type BogKind, type IslandInput, type V3Lake, type V3Params } from './v3Generator';

const SQ3 = Math.sqrt(3);

interface Outlet {
  /** the coastal mouth tile */
  c: number;
  /** the inland tile the river arrives from (sea straight ahead of c, seen from a) */
  a: number;
  group: number;
}

interface Port {
  lake: number;
  /** lake tile behind the shore tile */
  lt: number;
  /** shore tile, then moss tiles, outward along direction d */
  creek: number[];
  d: number;
  /** first land tile past the creek (a Straight tile) and the one after it */
  o: number;
  o2: number;
  used: boolean;
}

export interface GraphRiversOut {
  riverNext: Map<number, number>;
  flow: Map<number, number>;
  starts: number[];
  mouths: number[];
  outlets: number[];
  widen: number[];
}

export function graphRivers(
  isl: IslandInput,
  beach: Int32Array,
  bog: Map<number, BogKind>,
  lakes: V3Lake[],
  springs: number[],
  p: V3Params,
): GraphRiversOut {
  const n = isl.tiles.length;
  const X = (i: number) => 1.5 * isl.tiles[i]!.q;
  const Y = (i: number) => SQ3 * (isl.tiles[i]!.r + isl.tiles[i]!.q / 2);
  const nb = (i: number, d: number) => isl.nb[i * 6 + d]!;

  // ---- step cost: land only (bog, sea and the coast are closed; a river reaches the coast only at a mouth)
  const step = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (isl.coastal[i] || bog.has(i)) {
      step[i] = Infinity;
      continue;
    }
    const b = beach[i]!;
    const shore = b === 0 ? p.shoreCost * 2 : b === 1 ? p.shoreCost : b === 2 ? p.shoreCost * 0.5 : b === 3 ? p.shoreCost * 0.25 : 0;
    const t = isl.tiles[i]!;
    const mountain = isl.terrain[i] === 'mountain';
    if (mountain && p.peakRules && !isl.gorges.has(i)) {
      step[i] = Infinity;
      continue;
    }
    const extra = !mountain ? 0 : p.peakRules ? p.gorgeCost : p.mountainCost;
    step[i] = 1 + extra + shore + 0.5 * hash2(t.q, t.r, isl.seed + 53);
  }
  // peak rules: a spring cell leaves only by its slot edge; a gorge is entered across one gorge edge and left by the other
  const slotEdge = new Map<number, number>();
  if (p.peakRules) for (const s of isl.springSlots) slotEdge.set(s.i, s.edge);
  // the tile past each spring's slot edge: never padded into moss (the spring's stream starts there)
  const springExit = new Set<number>();
  for (const s of springs) if (slotEdge.has(s) && nb(s, slotEdge.get(s)!) >= 0) springExit.add(nb(s, slotEdge.get(s)!));
  const gorgeEdges = p.peakRules ? isl.gorges : new Map<number, [number, number]>();
  /** may water go from i (entered across edge `inEdge`, -1 at a source) to its neighbour in direction d? */
  const canStep = (i: number, inEdge: number, d: number): boolean => {
    if (p.peakRules && slotEdge.has(i) && inEdge < 0) return d === slotEdge.get(i);
    const gi = gorgeEdges.get(i);
    if (gi && inEdge >= 0) {
      const other = gi[0] === inEdge ? gi[1] : gi[0];
      if (d !== other) return false;
    }
    const j = nb(i, d);
    const gj = j >= 0 ? gorgeEdges.get(j) : undefined;
    if (gj) {
      const e = (d + 3) % 6;
      if (e !== gj[0] && e !== gj[1]) return false;
    }
    return true;
  };

  // ---- mouths: coastal tiles with open sea straight ahead of an inland neighbour, bays first, mouthSpacing apart
  const cand: { c: number; a: number; score: number }[] = [];
  for (let c = 0; c < n; c++) {
    if (!isl.coastal[c] || bog.has(c) || isl.terrain[c] === 'mountain') continue;
    let around = 0;
    for (let d = 0; d < 6; d++) if (nb(c, d) >= 0) around++;
    for (let d = 0; d < 6; d++) {
      const a = nb(c, d);
      if (a < 0 || !Number.isFinite(step[a]!) || nb(c, (d + 3) % 6) >= 0) continue;
      const t = isl.tiles[c]!;
      cand.push({ c, a, score: around + hash2(t.q, t.r, isl.seed + 59) });
      break;
    }
  }
  cand.sort((u, v) => v.score - u.score || u.c - v.c);
  const outlets: Outlet[] = [];
  for (const k of cand) {
    if (outlets.every((o) => hexDist(isl.tiles[o.c]!, isl.tiles[k.c]!) >= p.mouthSpacing)) outlets.push({ c: k.c, a: k.a, group: -1 });
  }

  // ---- sea cost from every tile (to order nodes upstream first and to keep targets downstream)
  const dist = new Float64Array(n).fill(Infinity);
  {
    const heap = new MinHeap();
    for (const o of outlets) {
      dist[o.a] = 0;
      heap.push(0, o.a);
    }
    while (heap.size > 0) {
      const i = heap.pop();
      for (let d = 0; d < 6; d++) {
        const j = nb(i, d);
        if (j < 0 || !Number.isFinite(step[j]!)) continue;
        const v = dist[i]! + step[j]!;
        if (v < dist[j]!) {
          dist[j] = v;
          heap.push(v, j);
        }
      }
    }
  }

  // ---- lake ports: a shore tile with the lake behind it, a straight run of moss outward, then two land tiles in line
  const lakeOfTile = new Map<number, number>();
  lakes.forEach((l, k) => l.tiles.forEach((t) => lakeOfTile.set(t, k)));
  const ports: Port[][] = lakes.map(() => []);
  for (const [sh, kind] of bog) {
    if (kind !== 'shore') continue;
    for (let d = 0; d < 6; d++) {
      const lt = nb(sh, (d + 3) % 6);
      if (lt < 0 || !lakeOfTile.has(lt)) continue;
      const creek = [sh];
      let t = nb(sh, d);
      while (t >= 0 && bog.get(t) === 'moss') {
        creek.push(t);
        t = nb(t, d);
      }
      if (creek.length < 2 || t < 0 || !Number.isFinite(step[t]!) || isl.terrain[t] === 'mountain') continue;
      const o2 = nb(t, d);
      if (o2 < 0 || !Number.isFinite(step[o2]!) || isl.terrain[o2] === 'mountain') continue;
      let padOk = true;
      for (const c of creek) {
        for (let e = 0; e < 6 && padOk; e++) {
          const k = nb(c, e);
          if (k === t || (k >= 0 && bog.has(k))) continue;
          if (k < 0 || (isl.terrain[k] !== 'grass' && isl.terrain[k] !== 'forest') || isl.coastal[k] || k === o2) padOk = false;
          else for (let f = 0; f < 6; f++) if (nb(k, f) < 0 || isl.terrain[nb(k, f)] === 'sand') padOk = false;
        }
      }
      if (padOk) ports[lakeOfTile.get(lt)!]!.push({ lake: lakeOfTile.get(lt)!, lt, creek, d, o: t, o2, used: false });
    }
  }

  // ---- network state
  const riverNext = new Map<number, number>();
  const flow = new Map<number, number>();
  const inflows = new Map<number, number>();
  const occupied = new Set<number>(); // river and creek tiles
  const noJoin = new Set<number>(); // springs, port tiles, mouths: no confluence there
  const tileGroup = new Map<number, number>();
  // groups: one per outlet or lake; a lake's group points to its target's once it is routed
  const parent: number[] = [];
  const groupSprings: number[] = [];
  const newGroup = () => {
    parent.push(-1);
    groupSprings.push(0);
    return parent.length - 1;
  };
  const root = (g: number) => {
    while (parent[g]! >= 0) g = parent[g]!;
    return g;
  };
  const lakeGroup = lakes.map(() => newGroup());
  const groupLake = new Map<number, number>(lakeGroup.map((g, L) => [g, L]));
  const lakeIn: number[][] = lakes.map(() => []);
  const lakeSprings = lakes.map(() => 0);
  const lakeSink = lakes.map(() => false);
  const lakeDone = lakes.map(() => false);
  const starts: number[] = [];
  const mouths: number[] = [];
  const creekEntries: { o: number; o2: number }[] = [];

  // tiles held for a lake's outlet from its first inlet on, so later rivers can't block it
  const reserved = new Map<number, number>(); // tile -> lake
  const lakeOut: (Port | null)[] = lakes.map(() => null);
  const nearMoss = (t: number) => {
    for (let e = 0; e < 6; e++) {
      const k = nb(t, e);
      if (k >= 0 && bog.has(k)) return true;
    }
    return false;
  };
  // occupied neighbours per tile, kept up to date, so "beside a river" is one lookup
  const occN = new Int16Array(n);
  const occAdd = (t: number) => {
    if (occupied.has(t)) return;
    occupied.add(t);
    for (let e = 0; e < 6; e++) {
      const k = nb(t, e);
      if (k >= 0) occN[k]!++;
    }
  };
  const occDel = (t: number) => {
    if (!occupied.delete(t)) return;
    for (let e = 0; e < 6; e++) {
      const k = nb(t, e);
      if (k >= 0) occN[k]!--;
    }
  };
  const besideRiver = (t: number) => occN[t]! > 0;

  // pad a port's creek: every creek tile has bog on all six sides (R12); missing grass or forest becomes moss, the
  // creek's own land tile o excepted. False if a side can't be padded (sand, coast, mountain, a river)
  const why: Record<string, number> = {};
  const no = (r: string) => {
    why[r] = (why[r] ?? 0) + 1;
    return false;
  };
  const padPort = (pt: Port, dry: boolean): boolean => {
    const add: number[] = [];
    if (pt.creek.some((c) => occupied.has(c))) return no('creekTaken');
    for (const c of pt.creek) {
      for (let e = 0; e < 6; e++) {
        const k = nb(c, e);
        if (k === pt.o) continue;
        if (k < 0) return no('sea');
        if (bog.has(k)) {
          if (bog.get(k) === 'moss' && occupied.has(k) && !pt.creek.includes(k)) return no('besideCreek');
          continue;
        }
        if ((isl.terrain[k] !== 'grass' && isl.terrain[k] !== 'forest') || isl.coastal[k] || occupied.has(k) || k === pt.o2 || springExit.has(k)) return no('padTerrain');
        for (let f = 0; f < 6; f++) {
          const m = nb(k, f);
          if (m < 0 || isl.terrain[m] === 'sand') return no('padSand');
        }
        add.push(k);
      }
    }
    // the creek touches no other river or creek
    for (const c of pt.creek) {
      for (let e = 0; e < 6; e++) {
        const k = nb(c, e);
        if (k >= 0 && occupied.has(k) && !lakeOfTile.has(k)) return no('touch');
      }
    }
    if (besideRiver(pt.o) || occupied.has(pt.o) || occupied.has(pt.o2)) return no('oTaken');
    if (!dry) {
      for (const k of add) {
        bog.set(k, 'moss');
        step[k] = Infinity;
      }
    }
    return true;
  };

  // ---- the guide curve: fractal midpoint displacement between source and target
  const guide = (s: number, g: number): number[] => {
    const pts: number[] = [X(s), Y(s), X(g), Y(g)];
    const out: number[] = [pts[0]!, pts[1]!];
    const rec = (ax: number, ay: number, bx: number, by: number, depth: number) => {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 2 * SQ3 || depth > 8) {
        out.push(bx, by);
        return;
      }
      // the bend size: a share of the segment, at least meanderMin hexes on the long segments, so short hops bend too
      const h = hash2(Math.round(ax * 7 + bx * 3), Math.round(ay * 5 + by * 11), isl.seed + 151 + depth);
      const amp = Math.max(p.meander * len, len > 5 * SQ3 ? p.meanderMin * SQ3 : 0);
      const off = (h * 2 - 1) * amp;
      const mx = (ax + bx) / 2 - (dy / len) * off;
      const my = (ay + by) / 2 + (dx / len) * off;
      rec(ax, ay, mx, my, depth + 1);
      rec(mx, my, bx, by, depth + 1);
    };
    rec(pts[0]!, pts[1]!, pts[2]!, pts[3]!, 0);
    return out;
  };
  const guideDist = (poly: number[], i: number) => {
    const x = X(i);
    const y = Y(i);
    let best = Infinity;
    for (let k = 0; k + 3 < poly.length; k += 2) {
      const ax = poly[k]!;
      const ay = poly[k + 1]!;
      const dx = poly[k + 2]! - ax;
      const dy = poly[k + 3]! - ay;
      const l2 = dx * dx + dy * dy;
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
      const ex = ax + u * dx - x;
      const ey = ay + u * dy - y;
      best = Math.min(best, ex * ex + ey * ey);
    }
    return Math.sqrt(best) / SQ3; // in hexes
  };

  // ---- A* from s to g along the guide; `closed` tiles are not entered; a tile beside a river only right at a join
  const dbg = { routes: 0, ok: 0, budget: 0, polyPts: 0, len: 0 };
  const route = (s: number, g: number, joinAt: number, closed: Set<number>, ownLake = -1): number[] | null => {
    const poly = guide(s, joinAt >= 0 ? joinAt : g);
    dbg.routes++;
    dbg.polyPts += poly.length / 2;
    const cost = new Map<number, number>([[s, 0]]);
    const from = new Map<number, number>();
    const heap = new MinHeap();
    heap.push(hexDist(isl.tiles[s]!, isl.tiles[g]!), s);
    let expanded = 0;
    while (heap.size > 0) {
      const i = heap.pop();
      if (i === g) {
        const path = [g];
        let x = g;
        while (x !== s) {
          x = from.get(x)!;
          path.push(x);
        }
        dbg.ok++;
        dbg.len += path.length;
        return path.reverse();
      }
      if (++expanded > p.routeBudget) {
        dbg.budget++;
        return null;
      }
      const ci = cost.get(i)!;
      for (let d = 0; d < 6; d++) {
        const j = nb(i, d);
        if (j < 0 || closed.has(j) || occupied.has(j)) continue;
        const rl = reserved.get(j);
        if (rl !== undefined && rl !== ownLake && j !== g) continue;
        if (!Number.isFinite(step[j]!)) continue;
        if (j !== s && besideRiver(j)) {
          // only the last tile before a join may touch the river it joins
          if (joinAt < 0 || j !== g) continue;
        }
        const gd = guideDist(poly, j);
        // keep off bog edges, except right at the goal (a lake inlet's approach)
        const edge = nearMoss(j) && hexDist(isl.tiles[j]!, isl.tiles[g]!) > 1 ? p.bogEdgeCost : 0;
        const gap = near2(j) && hexDist(isl.tiles[j]!, isl.tiles[g]!) > 2 ? p.riverGapCost : 0;
        const v = ci + step[j]! + edge + gap + p.guideWeight * Math.min(gd * gd, 36);
        if (v < (cost.get(j) ?? Infinity)) {
          cost.set(j, v);
          from.set(j, i);
          heap.push(v + hexDist(isl.tiles[j]!, isl.tiles[g]!), j);
        }
      }
    }
    return null;
  };

  // add flow k from tile t downstream (through lakes already routed)
  const addFlow = (t: number, k: number) => {
    for (let guard = 0; guard < n && t >= 0; guard++) {
      flow.set(t, (flow.get(t) ?? 0) + k);
      t = riverNext.get(t) ?? -1;
    }
  };

  const commitPath = (path: number[], group: number) => {
    for (let k = 0; k < path.length; k++) {
      const t = path[k]!;
      occAdd(t);
      tileGroup.set(t, group);
      if (k + 1 < path.length) riverNext.set(t, path[k + 1]!);
    }
  };

  type Target =
    | { kind: 'mouth'; o: Outlet; est: number; goal: number; joinAt: number }
    | { kind: 'join'; r: number; est: number; goal: number; joinAt: number }
    | { kind: 'lake'; pt: Port; est: number; goal: number; joinAt: number };

  const near2 = (t: number) => {
    for (let e = 0; e < 6; e++) {
      const k = nb(t, e);
      if (k >= 0 && besideRiver(k)) return true;
    }
    return false;
  };
  // the real cost from a source to everything around it: one Dijkstra, bounded. Tiles beside a river are reached but not
  // left (they can only be the last tile before a join); tiles two from a river cost extra, so a river joins or keeps away
  const explore = (src: number, closed: Set<number>, ownLake: number, reach = 1) => {
    const cost = new Map<number, number>([[src, 0]]);
    const from = new Map<number, number>();
    const heap = new MinHeap();
    heap.push(0, src);
    let expanded = 0;
    while (heap.size > 0) {
      const i = heap.pop();
      const ci = cost.get(i)!;
      if (ci > p.exploreCost * reach || ++expanded > p.routeBudget * reach) break;
      if (i !== src && besideRiver(i)) continue;
      const fi = from.get(i);
      const inEdge = fi === undefined ? -1 : dirOf(i, fi);
      for (let d = 0; d < 6; d++) {
        const j = nb(i, d);
        if (j < 0 || closed.has(j) || occupied.has(j) || !Number.isFinite(step[j]!) || !canStep(i, inEdge, d)) continue;
        const rl = reserved.get(j);
        if (rl !== undefined && rl !== ownLake && !isPortEnd(j)) continue;
        const v = ci + step[j]! + (nearMoss(j) ? p.bogEdgeCost : 0) + (near2(j) ? p.riverGapCost : 0);
        if (v < (cost.get(j) ?? Infinity)) {
          cost.set(j, v);
          from.set(j, i);
          heap.push(v, j);
        }
      }
    }
    return { cost, from };
  };
  const portEnds = new Set<number>();
  for (const list of ports) for (const pt of list) portEnds.add(pt.o2);
  const isPortEnd = (t: number) => portEnds.has(t);

  const dirOf = (a: number, b: number) => {
    for (let d = 0; d < 6; d++) if (nb(a, d) === b) return d;
    return -1;
  };
  // Bends on a hex path. A straight run "a a" becomes "a+s, a, a-s" (one hex sideways), "a a a" becomes
  // "a+s, a+s, a, a-s, a-s" (two hexes sideways); both end on the same tile, and every turn is 60 degrees. Sides alternate,
  // so successive bends make an S. New tiles must be free, keep off other rivers and not touch the path elsewhere. The
  // first step and the last two (a mouth's or an inlet's straight approach, a join) stay as they are.
  const meanderPath = (path: number[], closed: Set<number>, ownLake: number, joinAt: number): number[] => {
    let cur = path;
    for (let pass = 0; pass < p.meanderPasses; pass++) {
      let side = hash2(cur[0]!, pass, isl.seed + 171) < 0.5 ? 1 : -1;
      for (let i = 1; i + 2 < cur.length - 2; ) {
        const a = dirOf(cur[i]!, cur[i + 1]!);
        let run = 1;
        while (i + run + 1 < cur.length - 2 && dirOf(cur[i + run]!, cur[i + run + 1]!) === a) run++;
        if (run < p.meanderRun) {
          i += run;
          continue;
        }
        const h = hash2(cur[i]!, cur.length + pass, isl.seed + 173);
        const big = run >= 3 && h < p.meanderBig;
        const s1 = (a + side + 6) % 6;
        const s2 = (a - side + 6) % 6;
        const seq = big ? [s1, s1, a, s2, s2] : [s1, a, s2];
        const span = big ? 3 : 2;
        const start = i + Math.floor((run - span) / 2);
        if (cur.slice(start, start + span + 1).some((x) => gorgeEdges.has(x))) {
          i += run;
          continue;
        }
        const tiles: number[] = [];
        let t = cur[start]!;
        let ok = true;
        for (let k = 0; k < seq.length - 1 && ok; k++) {
          t = nb(t, seq[k]!);
          if (t < 0 || !Number.isFinite(step[t]!) || gorgeEdges.has(t) || occupied.has(t) || closed.has(t) || besideRiver(t) || cur.includes(t)) ok = false;
          else {
            const rl = reserved.get(t);
            if (rl !== undefined && rl !== ownLake) ok = false;
          }
          tiles.push(t);
        }
        if (ok && nb(t, seq[seq.length - 1]!) !== cur[start + span]) ok = false;
        if (ok) {
          const next = [...cur.slice(0, start + 1), ...tiles, ...cur.slice(start + span)];
          // no touching the path elsewhere
          const pos = new Map(next.map((x, k) => [x, k]));
          for (let k = start + 1; k <= start + tiles.length && ok; k++) {
            for (let e = 0; e < 6; e++) {
              const q = pos.get(nb(next[k]!, e));
              if (q !== undefined && Math.abs(q - k) > 1) ok = false;
            }
          }
          if (ok) {
            cur = next;
            side = -side;
            i = start + tiles.length + 1 + p.meanderGap;
            continue;
          }
        }
        i += run;
      }
    }
    void joinAt;
    return cur;
  };

  // route one source (a spring tile or a lake outlet's o2) carrying k springs, with `prefix` the tiles before it
  // (a lake outlet's creek). The target is the cheapest by real cost, with a join or a lake inlet counted cheaper and a
  // new mouth dearer; the path then follows the guide curve, unless that would be a detour
  // Can lake pt.lake still drain once this inlet (tiles `taken`) is in? Explores from each of its other paddable ports
  // and looks for a free mouth or a river to join. Keeps lakes between ranges from becoming sinks: an inlet through the
  // only pass would close it for the outlet.
  const wayOut = (pt: Port, taken: number[]): boolean => {
    const L = pt.lake;
    const cands = lakeOut[L] ? [lakeOut[L]!] : ports[L]!.filter((q) => q !== pt && !q.used && Number.isFinite(dist[q.o2]!) && padPort(q, true));
    const added = taken.filter((x) => !occupied.has(x));
    for (const x of added) occAdd(x);
    let ok = false;
    for (const q of cands) {
      if (q.creek.some((c) => pt.creek.some((h) => hexDist(isl.tiles[h]!, isl.tiles[c]!) <= 1))) continue;
      const prefix = [q.lt, ...q.creek, q.o];
      const pre = prefix.filter((x) => !occupied.has(x));
      for (const x of pre) occAdd(x);
      const { cost } = explore(q.o2, new Set(prefix), L, 3);
      for (const x of pre) occDel(x);
      ok = outlets.some((o) => o.group < 0 && cost.has(o.a));
      if (!ok) {
        for (const c of cost.keys()) {
          for (let e = 0; e < 6 && !ok; e++) {
            const r = nb(c, e);
            if (r >= 0 && occupied.has(r) && !added.includes(r) && !noJoin.has(r) && !bog.has(r) && (inflows.get(r) ?? 0) < 1) ok = true;
          }
          if (ok) break;
        }
      }
      if (ok) break;
    }
    for (const x of added) occDel(x);
    return ok;
  };
  // the delta cap, lifted only for a source that finds no target under it (a closed basin's last way out)
  let capNow = p.deltaCap;
  const routeAny = (src: number, k: number, prefix: number[], ownLake: number): Target | null => {
    const t = routeSource(src, k, prefix, true, ownLake) ?? routeSource(src, k, prefix, true, ownLake, 3);
    if (t) return t;
    capNow = Infinity;
    const u = routeSource(src, k, prefix, true, ownLake, 3);
    capNow = p.deltaCap;
    return u;
  };
  const routeSource = (src: number, k: number, prefix: number[], allowLake: boolean, ownLake: number, reach = 1): Target | null => {
    const closed = new Set<number>(prefix);
    const { cost, from } = explore(src, closed, ownLake, reach);
    const T: Target[] = [];
    for (const o of outlets) {
      if (o.group >= 0 || occupied.has(o.a) || occupied.has(o.c)) continue;
      if (mouths.some((m) => hexDist(isl.tiles[m]!, isl.tiles[o.c]!) < p.mouthSpacing)) continue;
      const c = cost.get(o.a);
      if (c === undefined || (o.a !== src && besideRiver(o.a))) continue;
      T.push({ kind: 'mouth', o, est: c + p.mouthPenalty, goal: o.a, joinAt: -1 });
    }
    for (const r of occupied) {
      if (noJoin.has(r) || bog.has(r) || (inflows.get(r) ?? 0) >= 1 || !(dist[r]! < dist[src]!)) continue;
      const g = tileGroup.get(r);
      if (g === undefined || groupSprings[root(g)]! + k > capNow) continue;
      // the approach: a free neighbour of r touching no other river than r and its own neighbours on that river
      let best = -1;
      let bestC = Infinity;
      for (let e = 0; e < 6; e++) {
        const m = nb(r, e);
        const c = m >= 0 ? cost.get(m) : undefined;
        if (c === undefined || c >= bestC) continue;
        let others = false;
        for (let f = 0; f < 6; f++) {
          const q = nb(m, f);
          if (q >= 0 && occupied.has(q) && q !== r && q !== riverNext.get(r) && riverNext.get(q) !== r) others = true;
        }
        if (others) continue;
        bestC = c;
        best = m;
      }
      if (best < 0) continue;
      T.push({ kind: 'join', r, est: bestC - p.joinBonus, goal: best, joinAt: r });
    }
    if (allowLake) {
      lakes.forEach((_, L) => {
        if (lakeDone[L] || lakeSprings[L]! + k > capNow) return;
        // a lake is a target only while it still has a way out: its held outlet or a free port that can be padded
        if (!lakeOut[L] && !ports[L]!.some((q) => !q.used && Number.isFinite(dist[q.o2]!) && padPort(q, true))) return;
        for (const pt of ports[L]!) {
          if (pt.used || pt === lakeOut[L] || !(dist[pt.o2]! < dist[src]!)) continue;
          if ([...pt.creek, pt.o].some((x) => reserved.has(x))) continue;
          // keep clear of the lake's held outlet: no creek beside its creek
          const held = lakeOut[L];
          if (held && pt.creek.some((c) => held.creek.some((h) => h === c || hexDist(isl.tiles[h]!, isl.tiles[c]!) <= 1))) continue;
          const c = cost.get(pt.o2);
          if (c === undefined || from.get(pt.o2) === pt.o || besideRiver(pt.o2)) continue;
          if (!padPort(pt, true)) continue;
          T.push({ kind: 'lake', pt, est: c - p.lakeBonus, goal: pt.o2, joinAt: -1 });
        }
      });
    }
    T.sort((u, v) => u.est - v.est);
    if (process.env.DBG && ownLake >= 0) console.error('  out from lake', ownLake, 'k', k, 'reach', reach, 'explored', cost.size, 'targets', T.length, T.slice(0, 4).map((t) => t.kind).join(','));
    for (const t of T.slice(0, p.routeTries)) {
      const goal = t.goal;
      const joinAt = t.joinAt;
      const tc = new Set(closed);
      if (t.kind === 'lake') tc.add(t.pt.o);
      // the shortest path, from the exploration
      const base: number[] = [goal];
      for (let x = goal; x !== src; ) {
        x = from.get(x)!;
        base.push(x);
      }
      base.reverse();
      if (t.kind === 'lake' && base.includes(t.pt.o)) continue;
      // bends: straight runs of the shortest path are bent sideways, keeping both ends
      const path = meanderPath(base, tc, ownLake, joinAt);
      void route;
      // commit
      if (t.kind === 'mouth') {
        const g = newGroup();
        t.o.group = g;
        groupSprings[g] = k;
        commitPath([...path, t.o.c], g);
        riverNext.set(t.o.c, -1);
        noJoin.add(t.o.c);
        noJoin.add(t.o.a);
        mouths.push(t.o.c);
        for (const x of [...path, t.o.c]) flow.set(x, (flow.get(x) ?? 0) + k);
        return t;
      }
      if (t.kind === 'join') {
        const g = root(tileGroup.get(t.r)!);
        commitPath(path, g);
        riverNext.set(path[path.length - 1]!, t.r);
        inflows.set(t.r, (inflows.get(t.r) ?? 0) + 1);
        groupSprings[g]! += k;
        const gl = groupLake.get(g);
        if (gl !== undefined && !lakeDone[gl]) lakeSprings[gl]! += k; // joined a river that still ends in an unrouted lake
        for (const x of path) flow.set(x, (flow.get(x) ?? 0) + k);
        addFlow(t.r, k);
        return t;
      }
      // lake inlet: path ... o2, then o, the creek inward, the lake tile
      const pt = t.pt;
      if (!wayOut(pt, [...path, pt.o, ...pt.creek])) continue;
      padPort(pt, false);
      pt.used = true;
      const g = lakeGroup[pt.lake]!;
      const inward = [...pt.creek].reverse(); // moss ... shore
      const full = [...path, pt.o, ...inward];
      commitPath(full, g);
      riverNext.set(pt.creek[0]!, pt.lt);
      for (const x of [...full, ...pt.creek]) noJoin.add(x);
      noJoin.add(pt.o2);
      for (const x of full) flow.set(x, (flow.get(x) ?? 0) + k);
      lakeIn[pt.lake]!.push(pt.lt);
      lakeSprings[pt.lake]! += k;
      groupSprings[g]! += k;
      creekEntries.push({ o: pt.o, o2: pt.o2 });
      // hold this lake's outlet from now on: the free port lowest on the sea cost
      if (!lakeOut[pt.lake]) {
        const outs = ports[pt.lake]!.filter((q) => !q.used && Number.isFinite(dist[q.o2]!) && ![...q.creek, q.o, q.o2].some((x) => reserved.has(x)) && padPort(q, true)).sort((u, v) => dist[u.o2]! - dist[v.o2]!);
        const q = outs[0];
        if (q) {
          lakeOut[pt.lake] = q;
          for (const x of [...q.creek, q.o, q.o2]) reserved.set(x, pt.lake);
          for (const c of [q.o, q.o2]) {
            for (let e = 0; e < 6; e++) {
              const x = nb(c, e);
              if (x >= 0 && !bog.has(x)) reserved.set(x, pt.lake);
            }
          }
          for (const c of q.creek) {
            for (let e = 0; e < 6; e++) {
              const x = nb(c, e);
              if (x >= 0 && !bog.has(x) && x !== q.o) reserved.set(x, pt.lake); // its moss padding
            }
          }
        }
      }
      return t;
    }
    return null;
  };

  // ---- nodes upstream first
  const lakeDist = lakes.map((_, L) => Math.min(...ports[L]!.map((pt) => dist[pt.o2]!), Infinity));
  const nodes: { kind: 'spring' | 'lake'; i: number; d: number }[] = [];
  for (const s of springs) {
    const e = slotEdge.has(s) ? nb(s, slotEdge.get(s)!) : -1;
    const d = e >= 0 ? dist[e]! + 1 : dist[s]!;
    if (Number.isFinite(d) || isl.terrain[s] === 'mountain') nodes.push({ kind: 'spring', i: s, d });
  }
  lakes.forEach((_, L) => nodes.push({ kind: 'lake', i: L, d: lakeDist[L]! }));
  nodes.sort((u, v) => (Number.isFinite(v.d) ? v.d : -1) - (Number.isFinite(u.d) ? u.d : -1) || u.i - v.i);

  for (const node of nodes) {
    if (node.kind === 'spring') {
      const s = node.i;
      if (occupied.has(s) || besideRiver(s)) continue;
      // springs are mountains (closed to routing as Infinity? no: mountains are costly but open); start from the spring
      const t = routeAny(s, 1, [], -1);
      if (!t) continue;
      starts.push(s);
      noJoin.add(s);
      if (t.kind === 'lake') {
        const st = isl.tiles[s]!;
        if (hash2(st.q, st.r, isl.seed + 131) < p.sinkChance && lakeIn[t.pt.lake]!.length === 1) lakeSink[t.pt.lake] = true;
      }
      continue;
    }
    const L = node.i;
    lakeDone[L] = true;
    const l = lakes[L]!;
    const hasIn = lakeIn[L]!.length > 0;
    if (lakeSink[L]) {
      l.role = 'sink';
      for (const lt of lakeIn[L]!) riverNext.set(lt, -1);
      continue;
    }
    const at = isl.tiles[l.anchor]!;
    const spawn = !hasIn && hash2(at.q, at.r, isl.seed + 137) < p.spawnChance;
    if (!hasIn && !spawn) {
      l.role = 'still';
      continue;
    }
    const k = hasIn ? lakeSprings[L]! : 1;
    // the outlet: the free port lowest on the sea cost, then its creek outward and o, o2
    for (const [x, rl] of [...reserved]) if (rl === L) reserved.delete(x);
    const outs = ports[L]!.filter((pt) => !pt.used && Number.isFinite(dist[pt.o2]!)).sort((u, v) => (u === lakeOut[L] ? -1 : 0) - (v === lakeOut[L] ? -1 : 0) || dist[u.o2]! - dist[v.o2]!);
    let done = false;
    if (process.env.DBG) console.error('lake', L, 'in', lakeIn[L]!.length, 'k', k, 'outs', outs.length, 'padok', outs.filter((pt) => padPort(pt, true)).length);
    for (const pt of outs) {
      if (!padPort(pt, true)) {
        if (process.env.DBG) console.error('   port pad fail', JSON.stringify(why));
        continue;
      }
      const lo = pt.lt;
      const prefix = [lo, ...pt.creek, pt.o];
      // reserve the creek while routing on from o2
      for (const x of prefix) occAdd(x);
      const t = routeAny(pt.o2, k, prefix, L);
      for (const x of prefix) occDel(x);
      if (!t) continue;
      padPort(pt, false);
      pt.used = true;
      // the lake: every inlet's lake tile leads to the outlet's lake tile
      const g = lakeGroup[L]!;
      const tg = t.kind === 'mouth' ? t.o.group : t.kind === 'join' ? root(tileGroup.get(t.r)!) : lakeGroup[t.pt.lake]!;
      parent[g] = tg; // routeSource already added the lake's k to the target
      commitPath([...prefix, pt.o2], g);
      riverNext.set(pt.o, pt.o2);
      for (const lt of lakeIn[L]!) if (lt !== lo) riverNext.set(lt, lo);
      for (const x of prefix) flow.set(x, (flow.get(x) ?? 0) + k);
      flow.set(pt.o2, (flow.get(pt.o2) ?? 0));
      for (const x of prefix) noJoin.add(x);
      noJoin.add(pt.o2);
      l.role = hasIn ? 'river' : 'spawn';
      if (!hasIn) starts.push(lo);
      done = true;
      break;
    }
    if (!done) {
      if (process.env.DBG) console.error('SINK lake', L, 'reservedOut', !!lakeOut[L], 'outs', outs.length, 'padok', outs.filter((pt) => padPort(pt, true)).length, 'k', k);
      l.role = hasIn ? 'sink' : 'still';
      for (const lt of lakeIn[L]!) riverNext.set(lt, -1);
    }
  }

  // ---- width: a stream that reaches a creek widens on the Straight tile o just before it (river-generation.md, Widen);
  // everything from there on is river. Lake outlets carry river width too (a creek has a river's profile)
  const widen: number[] = [];
  const shown = new Map(flow);
  const wideFrom = (t: number) => {
    for (let guard = 0; guard < n && t >= 0; guard++) {
      shown.set(t, Math.max(2, shown.get(t) ?? 0));
      t = riverNext.get(t) ?? -1;
    }
  };
  for (const e of creekEntries) {
    if ((flow.get(e.o2) ?? 0) < 2) widen.push(e.o);
    wideFrom(e.o);
  }
  if (process.env.DBG) for (const [t] of riverNext) if ((bog.get(t) === 'moss' || bog.get(t) === 'shore') && (shown.get(t) ?? 0) < 2) console.error('STREAMMOSS', t, bog.get(t), 'next', riverNext.get(t), bog.get(riverNext.get(t) ?? -1), 'prev', [...riverNext].filter(([, v]) => v === t).map(([k]) => `${k}:${bog.get(k)}:${isl.terrain[k]}`), 'starts', starts.includes(t));
  if (process.env.DBG) console.error('graph', p.meander, p.guideWeight, JSON.stringify(dbg), JSON.stringify(why), 'lakes', lakes.map((l, L) => `${l.role}:${ports[L]!.length}`).join(' '));
  return { riverNext, flow: shown, starts, mouths, outlets: outlets.map((o) => o.c), widen };
}
