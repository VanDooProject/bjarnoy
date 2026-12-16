// V3 rivers: a one-pass river network over one island (see v3Island.ts for the island and the bog layout).
//
// Springs (peak spring slots) and bog lakes are nodes. They are taken upstream first (highest sea cost first), and each is
// routed exactly once to a downstream target: a free lake inlet, a join with an existing river, or a new mouth. A lake that
// received a river is routed in its turn from one of its outlets, so rivers pass through lakes. Lake inlets and outlets are
// fixed straight creeks through the moss (the bog art's creek rules: shore, moss, land in one line), padded with moss where the
// bog is thin. Every delta takes at most `deltaCap` springs, checked when a target is picked, so nothing is traced twice.
//
// Peak rules: a spring leaves only by its slot edge, mountains are closed to water except gorges, a gorge is crossed straight
// (entered across one gorge edge, left by the other). Bit-exact twin of the backend's `V3Rivers`.
import { hash2 } from './worldGenerator';
import { hexDistance } from '../hex/coords';
import { MinHeap, type V3BogKind, type V3Island, type V3Lake, type V3Params } from './v3Island';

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
  /** shore tile (the only one touching the lake, by one edge), then moss tiles, outward along direction d */
  creek: number[];
  d: number;
  /** first land tile past the creek (a Straight tile) and the one after it */
  o: number;
  o2: number;
  used: boolean;
}

/** A lake creek that was built: the shore tile and the moss behind it, running along `d` from the lake tile `lt` out to the land tile `o`. */
export interface V3Creek {
  /** shore tile first, then moss outward */
  tiles: number[];
  d: number;
  lt: number;
  o: number;
  /** water flows toward the lake (an inlet); false: out of it (an outlet) */
  inlet: boolean;
}

export interface V3RiversOut {
  /** tile -> next tile (-1 at a mouth, or where a lake is a sink); lake and creek tiles included */
  riverNext: Map<number, number>;
  /** upstream springs per tile; at least 2 downstream of a lake creek entry */
  flow: Map<number, number>;
  /** tiles where a river starts: spring cells, and the lake tile of a spawning lake */
  starts: number[];
  mouths: number[];
  /** the land tile `o` of every inlet whose river arrives as a stream: it widens there */
  widen: number[];
  creeks: V3Creek[];
  /** how often the delta cap was lifted, for a source that found no target under it (a closed basin's last way out) */
  capLifts: number;
  /** the bog after padding: creeks pad their sides with moss */
  bog: Map<number, V3BogKind>;
}

/** Whether inflows `a` and `b` into a tile leaving by `out` make the wide Y (the only confluence the art draws at any widths). */
export function wideY(a: number, b: number, out: number): boolean {
  const x = (a - out + 6) % 6;
  const y = (b - out + 6) % 6;
  return (x === 2 && y === 4) || (x === 4 && y === 2);
}

export function graphRivers(
  isl: V3Island,
  beach: Int32Array,
  bogIn: Map<number, V3BogKind>,
  lakes: V3Lake[],
  springs: number[],
  p: V3Params,
): V3RiversOut {
  const n = isl.tiles.length;
  const nb = (i: number, d: number) => isl.nb[i * 6 + d]!;
  const bog = new Map(bogIn);

  // ---- step cost: land only (bog, sea and the coast are closed; a river reaches the coast only at a mouth). Mountains are
  // closed except gorges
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
    if (mountain && !isl.gorges.has(i)) {
      step[i] = Infinity;
      continue;
    }
    step[i] = 1 + (mountain ? p.gorgeCost : 0) + shore + 0.5 * hash2(t.q, t.r, isl.seed + 53);
  }
  // a spring cell leaves only by its slot edge; a gorge is entered across one gorge edge and left by the other
  const slotEdge = new Map<number, number>();
  for (const s of isl.springSlots) slotEdge.set(s.i, s.edge);
  // the tile past each spring's slot edge: never padded into moss (the spring's stream starts there)
  const springExit = new Set<number>();
  for (const s of springs) if (slotEdge.has(s) && nb(s, slotEdge.get(s)!) >= 0) springExit.add(nb(s, slotEdge.get(s)!));
  const gorgeEdges = isl.gorges;
  /** may water go from i (entered across edge `inEdge`, -1 at a source) to its neighbour in direction d? */
  const canStep = (i: number, inEdge: number, d: number): boolean => {
    if (slotEdge.has(i) && inEdge < 0) return d === slotEdge.get(i);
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
      if (a < 0 || !Number.isFinite(step[a]!) || gorgeEdges.has(a) || nb(c, (d + 3) % 6) >= 0) continue;
      const t = isl.tiles[c]!;
      cand.push({ c, a, score: around + hash2(t.q, t.r, isl.seed + 59) });
      break;
    }
  }
  cand.sort((u, v) => v.score - u.score || u.c - v.c);
  const outlets: Outlet[] = [];
  for (const k of cand) {
    if (outlets.every((o) => hexDistance(isl.tiles[o.c]!, isl.tiles[k.c]!) >= p.mouthSpacing)) outlets.push({ c: k.c, a: k.a, group: -1 });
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

  // ---- lake ports: a shore tile touching its lake by exactly one edge (so it draws as a mouth), the lake behind it, a straight
  // run of moss outward, then two land tiles in line
  const lakeOfTile = new Map<number, number>();
  lakes.forEach((l, k) => l.tiles.forEach((t) => lakeOfTile.set(t, k)));
  const ports: Port[][] = lakes.map(() => []);
  for (const [sh, kind] of bog) {
    if (kind !== 'shore') continue;
    let lakeEdges = 0;
    for (let d = 0; d < 6; d++) if (lakeOfTile.has(nb(sh, d))) lakeEdges++;
    if (lakeEdges !== 1) continue;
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
  const prevOf = new Int32Array(n).fill(-1);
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
  const creeks: V3Creek[] = [];
  const spawnStarts: number[] = [];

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
  const near2 = (t: number) => {
    for (let e = 0; e < 6; e++) {
      const k = nb(t, e);
      if (k >= 0 && besideRiver(k)) return true;
    }
    return false;
  };
  const dirOf = (a: number, b: number) => {
    for (let d = 0; d < 6; d++) if (nb(a, d) === b) return d;
    return -1;
  };

  // pad a port's creek: every creek tile has bog on all six sides (R12); missing grass or forest becomes moss, the
  // creek's own land tile o excepted. Null if a side can't be padded (sand, coast, mountain, a river), else the tiles to pad
  const padCheck = (pt: Port): number[] | null => {
    const add: number[] = [];
    if (bog.has(pt.o) || bog.has(pt.o2)) return null;
    if (pt.creek.some((c) => occupied.has(c))) return null;
    for (const c of pt.creek) {
      for (let e = 0; e < 6; e++) {
        const k = nb(c, e);
        if (k === pt.o) continue;
        if (k < 0) return null;
        if (bog.has(k)) {
          if (bog.get(k) === 'moss' && occupied.has(k) && !pt.creek.includes(k)) return null;
          continue;
        }
        if ((isl.terrain[k] !== 'grass' && isl.terrain[k] !== 'forest') || isl.coastal[k] || occupied.has(k) || k === pt.o2 || springExit.has(k)) return null;
        // the padding never turns another lake's held outlet, or an unused port's o / o2, into moss
        const rl = reserved.get(k);
        if (rl !== undefined && rl !== pt.lake) return null;
        if (ports.some((lp) => lp.some((q) => !q.used && (q.o === k || q.o2 === k)))) return null;
        for (let f = 0; f < 6; f++) {
          const m = nb(k, f);
          if (m < 0 || isl.terrain[m] === 'sand') return null;
        }
        add.push(k);
      }
    }
    // the creek touches no other river or creek
    for (const c of pt.creek) {
      for (let e = 0; e < 6; e++) {
        const k = nb(c, e);
        if (k >= 0 && occupied.has(k) && !lakeOfTile.has(k)) return null;
      }
    }
    if (besideRiver(pt.o) || occupied.has(pt.o) || occupied.has(pt.o2)) return null;
    return add;
  };
  const applyPad = (add: number[]) => {
    for (const k of add) {
      bog.set(k, 'moss');
      step[k] = Infinity;
    }
  };
  const padPort = (pt: Port, dry: boolean): boolean => {
    const add = padCheck(pt);
    if (!add) return false;
    if (!dry) applyPad(add);
    return true;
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
      if (k + 1 < path.length) {
        riverNext.set(t, path[k + 1]!);
        prevOf[path[k + 1]!] = t;
      }
    }
  };

  type Target =
    | { kind: 'mouth'; o: Outlet; est: number; goal: number; joinAt: number }
    | { kind: 'join'; r: number; est: number; goal: number; joinAt: number }
    | { kind: 'lake'; pt: Port; est: number; goal: number; joinAt: number };

  const portEnds = new Set<number>();
  for (const list of ports) for (const pt of list) portEnds.add(pt.o2);
  const isPortEnd = (t: number) => portEnds.has(t);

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

  // Bends on a hex path. A straight run "a a" becomes "a+s, a, a-s" (one hex sideways), "a a a" becomes
  // "a+s, a+s, a, a-s, a-s" (two hexes sideways); both end on the same tile, and every turn is 60 degrees. Sides alternate,
  // so successive bends make an S. New tiles must be free, keep off other rivers and not touch the path elsewhere. The
  // first step and the last two (a mouth's or an inlet's straight approach, a join) stay as they are. A gorge is never bent.
  const meanderPath = (path: number[], closed: Set<number>, ownLake: number): number[] => {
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
    return cur;
  };

  // Can lake pt.lake still drain once this inlet (tiles `taken`) is in? Explores from each of its other paddable ports and
  // looks for a free mouth or a river to join. Keeps lakes between ranges from becoming sinks: an inlet through the only pass
  // would close it for the outlet.
  const wayOut = (pt: Port, taken: number[]): boolean => {
    const L = pt.lake;
    const cands = lakeOut[L] ? [lakeOut[L]!] : ports[L]!.filter((q) => q !== pt && !q.used && Number.isFinite(dist[q.o2]!) && padPort(q, true));
    const added = taken.filter((x) => !occupied.has(x));
    for (const x of added) occAdd(x);
    let ok = false;
    for (const q of cands) {
      if (q.creek.some((c) => pt.creek.some((h) => hexDistance(isl.tiles[h]!, isl.tiles[c]!) <= 1))) continue;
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
  let capLifts = 0;
  const routeAny = (src: number, k: number, prefix: number[], ownLake: number): Target | null => {
    const t = routeSource(src, k, prefix, ownLake) ?? routeSource(src, k, prefix, ownLake, 3);
    if (t) return t;
    capNow = Infinity;
    const u = routeSource(src, k, prefix, ownLake, 3);
    capNow = p.deltaCap;
    if (u) capLifts++;
    return u;
  };

  // route one source (a spring tile or a lake outlet's o2) carrying k springs, with `prefix` the tiles before it (a lake outlet's
  // creek). The target is the cheapest by real cost, with a join or a lake inlet counted cheaper and a new mouth dearer; the path
  // is the shortest one, with its straight runs bent
  const routeSource = (src: number, k: number, prefix: number[], ownLake: number, reach = 1): Target | null => {
    const closed = new Set<number>(prefix);
    const { cost, from } = explore(src, closed, ownLake, reach);
    const T: Target[] = [];
    for (const o of outlets) {
      if (o.group >= 0 || occupied.has(o.a) || occupied.has(o.c)) continue;
      if (mouths.some((m) => hexDistance(isl.tiles[m]!, isl.tiles[o.c]!) < p.mouthSpacing)) continue;
      const c = cost.get(o.a);
      if (c === undefined || (o.a !== src && besideRiver(o.a))) continue;
      T.push({ kind: 'mouth', o, est: c + p.mouthPenalty, goal: o.a, joinAt: -1 });
    }
    for (const r of occupied) {
      if (noJoin.has(r) || bog.has(r) || gorgeEdges.has(r) || (inflows.get(r) ?? 0) >= 1 || !(dist[r]! < dist[src]!)) continue;
      const g = tileGroup.get(r);
      if (g === undefined || groupSprings[root(g)]! + k > capNow) continue;
      // the confluence must be one the art draws at any widths: the wide Y
      const pv = prevOf[r]!;
      const nx = riverNext.get(r);
      if (pv < 0 || nx === undefined || nx < 0) continue;
      const inD = dirOf(r, pv);
      const outD = dirOf(r, nx);
      // the approach: a free neighbour of r touching no other river than r and its own neighbours on that river
      let best = -1;
      let bestC = Infinity;
      for (let e = 0; e < 6; e++) {
        const m = nb(r, e);
        const c = m >= 0 ? cost.get(m) : undefined;
        if (c === undefined || c >= bestC || !wideY(inD, e, outD)) continue;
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
    lakes.forEach((_, L) => {
      if (lakeDone[L] || lakeSprings[L]! + k > capNow) return;
      // a lake is a target only while it still has a way out: its held outlet or a free port that can be padded
      if (!lakeOut[L] && !ports[L]!.some((q) => !q.used && Number.isFinite(dist[q.o2]!) && padPort(q, true))) return;
      for (const pt of ports[L]!) {
        if (pt.used || pt === lakeOut[L] || !(dist[pt.o2]! < dist[src]!)) continue;
        if ([...pt.creek, pt.o].some((x) => reserved.has(x))) continue;
        // keep clear of the lake's held outlet: no creek beside its creek
        const held = lakeOut[L];
        if (held && pt.creek.some((c) => held.creek.some((h) => h === c || hexDistance(isl.tiles[h]!, isl.tiles[c]!) <= 1))) continue;
        const c = cost.get(pt.o2);
        if (c === undefined || from.get(pt.o2) === pt.o || besideRiver(pt.o2)) continue;
        if (!padPort(pt, true)) continue;
        T.push({ kind: 'lake', pt, est: c - p.lakeBonus, goal: pt.o2, joinAt: -1 });
      }
    });
    T.sort((u, v) => u.est - v.est);
    for (const t of T.slice(0, p.routeTries)) {
      const goal = t.goal;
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
      const path = meanderPath(base, tc, ownLake);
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
      // the creek's moss padding must not cover a tile of the path leading to it
      const padAdd = padCheck(pt);
      if (padAdd && padAdd.some((x) => path.includes(x))) continue;
      if (padAdd) applyPad(padAdd);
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
      creeks.push({ tiles: pt.creek, d: pt.d, lt: pt.lt, o: pt.o, inlet: true });
      // hold this lake's outlet from now on: the free port lowest on the sea cost
      if (!lakeOut[pt.lake]) {
        const outs = ports[pt.lake]!
          .filter((q) => !q.used && Number.isFinite(dist[q.o2]!) && ![...q.creek, q.o, q.o2].some((x) => reserved.has(x)) && padPort(q, true))
          .sort((u, v) => dist[u.o2]! - dist[v.o2]!);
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
    const outs = ports[L]!
      .filter((pt) => !pt.used && Number.isFinite(dist[pt.o2]!))
      .sort((u, v) => (u === lakeOut[L] ? -1 : 0) - (v === lakeOut[L] ? -1 : 0) || dist[u.o2]! - dist[v.o2]!);
    let done = false;
    for (const pt of outs) {
      const pad = padCheck(pt);
      if (!pad) continue;
      const lo = pt.lt;
      const prefix = [lo, ...pt.creek, pt.o];
      // reserve the creek while routing on from o2
      for (const x of prefix) occAdd(x);
      // the creek's moss padding is closed to the path on from o2 too, so it never covers that path
      const t = routeAny(pt.o2, k, [...prefix, ...pad], L);
      for (const x of prefix) occDel(x);
      if (!t) continue;
      applyPad(pad);
      pt.used = true;
      // the lake: every inlet's lake tile leads to the outlet's lake tile
      const g = lakeGroup[L]!;
      const tg = t.kind === 'mouth' ? t.o.group : t.kind === 'join' ? root(tileGroup.get(t.r)!) : lakeGroup[t.pt.lake]!;
      parent[g] = tg; // routeSource already added the lake's k to the target
      commitPath([...prefix, pt.o2], g);
      riverNext.set(pt.o, pt.o2);
      for (const lt of lakeIn[L]!) if (lt !== lo) riverNext.set(lt, lo);
      for (const x of prefix) flow.set(x, (flow.get(x) ?? 0) + k);
      flow.set(pt.o2, flow.get(pt.o2) ?? 0);
      for (const x of prefix) noJoin.add(x);
      noJoin.add(pt.o2);
      creeks.push({ tiles: pt.creek, d: pt.d, lt: lo, o: pt.o, inlet: false });
      l.role = hasIn ? 'river' : 'spawn';
      if (!hasIn) {
        starts.push(lo);
        spawnStarts.push(lo);
      }
      done = true;
      break;
    }
    if (!done) {
      l.role = hasIn ? 'sink' : 'still';
      for (const lt of lakeIn[L]!) riverNext.set(lt, -1);
    }
  }

  // ---- width: a stream that reaches a creek widens on the Straight tile o just before it; everything from there on is river.
  // A lake's outlet is river width from the lake on (a creek has a river's profile), also where the lake spawns the river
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
  for (const lo of spawnStarts) wideFrom(lo);
  return { riverNext, flow: shown, starts, mouths, widen, creeks, capLifts, bog };
}
