using Bjarnoy.Domain.World;
namespace CsBench;

public sealed class Outlet { public int C, A, Group; }
public sealed class Port { public int Lake, Lt; public List<int> Creek; public int D, O, O2; public bool Used; }
public sealed class Target { public int Kind; /*0 mouth 1 join 2 lake*/ public Outlet O; public int R; public Port Pt; public double Est; public int Goal, JoinAt; }
public sealed class GraphOut { public Dictionary<int, int> RiverNext; public Dictionary<int, int> Flow; public List<int> Starts, Mouths; }

public static class Rivers
{
    const int UNDEF = int.MinValue;

    public static GraphOut GraphRivers(IslandInput isl, int[] beach, OMap<byte> bog, List<V3Lake> lakes, List<int> springs, V3Params p)
    {
        int n = isl.N;
        int nb(int i, int d) => isl.Nb[i * 6 + d];
        double HD(int a, int b) => Gen.HexDist(isl, a, b);
        double inf = double.PositiveInfinity;

        var step = new double[n];
        for (int i = 0; i < n; i++)
        {
            if (isl.Coastal[i] != 0 || bog.Has(i)) { step[i] = inf; continue; }
            int b = beach[i];
            double shore = b == 0 ? p.ShoreCost * 2 : b == 1 ? p.ShoreCost : b == 2 ? p.ShoreCost * 0.5 : b == 3 ? p.ShoreCost * 0.25 : 0;
            step[i] = 1 + (isl.Terrain[i] == Terrain.Mountain ? p.MountainCost : 0) + shore + 0.5 * U.Hash2(isl.Q[i], isl.R[i], isl.Seed + 53);
        }

        // mouths
        var cand = new List<(int c, int a, double score)>();
        for (int c = 0; c < n; c++)
        {
            if (isl.Coastal[c] == 0 || bog.Has(c) || isl.Terrain[c] == Terrain.Mountain) continue;
            int around = 0;
            for (int d = 0; d < 6; d++) if (nb(c, d) >= 0) around++;
            for (int d = 0; d < 6; d++)
            {
                int a = nb(c, d);
                if (a < 0 || !double.IsFinite(step[a]) || nb(c, (d + 3) % 6) >= 0) continue;
                cand.Add((c, a, around + U.Hash2(isl.Q[c], isl.R[c], isl.Seed + 59)));
                break;
            }
        }
        U.StableSort(cand, (u, v) => { double s = v.score - u.score; return s != 0 && !double.IsNaN(s) ? U.Cmp(s) : u.c.CompareTo(v.c); });
        var outlets = new List<Outlet>();
        foreach (var k in cand)
        {
            bool every = true;
            foreach (var o in outlets) if (!(HD(o.C, k.c) >= p.MouthSpacing)) { every = false; break; }
            if (every) outlets.Add(new Outlet { C = k.c, A = k.a, Group = -1 });
        }

        // sea cost
        var dist = new double[n];
        Array.Fill(dist, inf);
        {
            var heap = new MinHeap();
            foreach (var o in outlets) { dist[o.A] = 0; heap.Push(0, o.A); }
            while (heap.Size > 0)
            {
                int i = heap.Pop();
                for (int d = 0; d < 6; d++)
                {
                    int j = nb(i, d);
                    if (j < 0 || !double.IsFinite(step[j])) continue;
                    double v = dist[i] + step[j];
                    if (v < dist[j]) { dist[j] = v; heap.Push(v, j); }
                }
            }
        }

        // lake ports
        var lakeOfTile = new Dictionary<int, int>();
        for (int k = 0; k < lakes.Count; k++) foreach (int t in lakes[k].Tiles) lakeOfTile[t] = k;
        var ports = new List<Port>[lakes.Count];
        for (int k = 0; k < lakes.Count; k++) ports[k] = new List<Port>();
        foreach (int sh in bog.Keys)
        {
            if (bog[sh] != 2) continue;
            for (int d = 0; d < 6; d++)
            {
                int lt = nb(sh, (d + 3) % 6);
                if (lt < 0 || !lakeOfTile.ContainsKey(lt)) continue;
                var creek = new List<int> { sh };
                int t = nb(sh, d);
                while (t >= 0 && bog.TryGet(t, out var bk) && bk == 0) { creek.Add(t); t = nb(t, d); }
                if (creek.Count < 2 || t < 0 || !double.IsFinite(step[t]) || isl.Terrain[t] == Terrain.Mountain) continue;
                int o2 = nb(t, d);
                if (o2 < 0 || !double.IsFinite(step[o2]) || isl.Terrain[o2] == Terrain.Mountain) continue;
                bool padOk = true;
                foreach (int c in creek)
                    for (int e = 0; e < 6 && padOk; e++)
                    {
                        int k = nb(c, e);
                        if (k == t || (k >= 0 && bog.Has(k))) continue;
                        if (k < 0 || (isl.Terrain[k] != Terrain.Grass && isl.Terrain[k] != Terrain.Forest) || isl.Coastal[k] != 0 || k == o2) padOk = false;
                        else for (int f = 0; f < 6; f++) if (nb(k, f) < 0 || isl.Terrain[nb(k, f)] == Terrain.Sand) padOk = false;
                    }
                if (padOk) { int L = lakeOfTile[lt]; ports[L].Add(new Port { Lake = L, Lt = lt, Creek = creek, D = d, O = t, O2 = o2, Used = false }); }
            }
        }

        // network state
        var riverNext = new Dictionary<int, int>();
        var flow = new Dictionary<int, int>();
        var inflows = new Dictionary<int, int>();
        var occupied = new OSet();
        var noJoin = new HashSet<int>();
        var tileGroup = new Dictionary<int, int>();
        var parent = new List<int>();
        var groupSprings = new List<int>();
        int NewGroup() { parent.Add(-1); groupSprings.Add(0); return parent.Count - 1; }
        int Root(int g) { while (parent[g] >= 0) g = parent[g]; return g; }
        var lakeGroup = lakes.Select(_ => NewGroup()).ToList();
        var groupLake = new Dictionary<int, int>();
        for (int L = 0; L < lakeGroup.Count; L++) groupLake[lakeGroup[L]] = L;
        var lakeIn = lakes.Select(_ => new List<int>()).ToList();
        var lakeSprings = new int[lakes.Count];
        var lakeSink = new bool[lakes.Count];
        var lakeDone = new bool[lakes.Count];
        var starts = new List<int>();
        var mouths = new List<int>();
        var creekEntries = new List<(int o, int o2)>();

        var reserved = new Dictionary<int, int>();
        var lakeOut = new Port[lakes.Count];
        bool NearMoss(int t)
        {
            for (int e = 0; e < 6; e++) { int k = nb(t, e); if (k >= 0 && bog.Has(k)) return true; }
            return false;
        }
        var occN = new short[n];
        void OccAdd(int t)
        {
            if (occupied.Has(t)) return;
            occupied.Add(t);
            for (int e = 0; e < 6; e++) { int k = nb(t, e); if (k >= 0) occN[k]++; }
        }
        void OccDel(int t)
        {
            if (!occupied.Remove(t)) return;
            for (int e = 0; e < 6; e++) { int k = nb(t, e); if (k >= 0) occN[k]--; }
        }
        bool BesideRiver(int t) => occN[t] > 0;

        bool PadPort(Port pt, bool dry)
        {
            var add = new List<int>();
            if (pt.Creek.Any(c => occupied.Has(c))) return false;
            foreach (int c in pt.Creek)
                for (int e = 0; e < 6; e++)
                {
                    int k = nb(c, e);
                    if (k == pt.O) continue;
                    if (k < 0) return false;
                    if (bog.Has(k))
                    {
                        if (bog[k] == 0 && occupied.Has(k) && !pt.Creek.Contains(k)) return false;
                        continue;
                    }
                    if ((isl.Terrain[k] != Terrain.Grass && isl.Terrain[k] != Terrain.Forest) || isl.Coastal[k] != 0 || occupied.Has(k) || k == pt.O2) return false;
                    for (int f = 0; f < 6; f++)
                    {
                        int m = nb(k, f);
                        if (m < 0 || isl.Terrain[m] == Terrain.Sand) return false;
                    }
                    add.Add(k);
                }
            foreach (int c in pt.Creek)
                for (int e = 0; e < 6; e++)
                {
                    int k = nb(c, e);
                    if (k >= 0 && occupied.Has(k) && !lakeOfTile.ContainsKey(k)) return false;
                }
            if (BesideRiver(pt.O) || occupied.Has(pt.O) || occupied.Has(pt.O2)) return false;
            if (!dry)
                foreach (int k in add) { bog.Set(k, 0); step[k] = inf; }
            return true;
        }

        void AddFlow(int t, int k)
        {
            for (int guard = 0; guard < n && t >= 0; guard++)
            {
                flow[t] = (flow.TryGetValue(t, out var f) ? f : 0) + k;
                t = riverNext.TryGetValue(t, out var nx) ? nx : -1;
            }
        }
        void CommitPath(List<int> path, int group)
        {
            for (int k = 0; k < path.Count; k++)
            {
                int t = path[k];
                OccAdd(t);
                tileGroup[t] = group;
                if (k + 1 < path.Count) riverNext[t] = path[k + 1];
            }
        }
        bool Near2(int t)
        {
            for (int e = 0; e < 6; e++) { int k = nb(t, e); if (k >= 0 && BesideRiver(k)) return true; }
            return false;
        }
        var portEnds = new HashSet<int>();
        foreach (var list in ports) foreach (var pt in list) portEnds.Add(pt.O2);
        bool IsPortEnd(int t) => portEnds.Contains(t);

        (Dictionary<int, double> cost, Dictionary<int, int> from) Explore(int src, HashSet<int> closed, int ownLake, int reach)
        {
            var cost = new Dictionary<int, double> { [src] = 0 };
            var from = new Dictionary<int, int>();
            var heap = new MinHeap();
            heap.Push(0, src);
            int expanded = 0;
            while (heap.Size > 0)
            {
                int i = heap.Pop();
                double ci = cost[i];
                if (ci > p.ExploreCost * reach || ++expanded > p.RouteBudget * reach) break;
                if (i != src && BesideRiver(i)) continue;
                for (int d = 0; d < 6; d++)
                {
                    int j = nb(i, d);
                    if (j < 0 || closed.Contains(j) || occupied.Has(j) || !double.IsFinite(step[j])) continue;
                    if (reserved.TryGetValue(j, out var rl) && rl != ownLake && !IsPortEnd(j)) continue;
                    double v = ci + step[j] + (NearMoss(j) ? p.BogEdgeCost : 0) + (Near2(j) ? p.RiverGapCost : 0);
                    if (v < (cost.TryGetValue(j, out var cj) ? cj : inf))
                    {
                        cost[j] = v; from[j] = i; heap.Push(v, j);
                    }
                }
            }
            return (cost, from);
        }

        int DirOf(int a, int b)
        {
            for (int d = 0; d < 6; d++) if (nb(a, d) == b) return d;
            return -1;
        }
        int At(List<int> l, int i) => i >= 0 && i < l.Count ? l[i] : UNDEF;

        List<int> MeanderPath(List<int> path, HashSet<int> closed, int ownLake, int joinAt)
        {
            var cur = path;
            for (int pass = 0; pass < p.MeanderPasses; pass++)
            {
                int side = U.Hash2(cur[0], pass, isl.Seed + 171) < 0.5 ? 1 : -1;
                for (int i = 1; i + 2 < cur.Count - 2;)
                {
                    int a = DirOf(cur[i], cur[i + 1]);
                    int run = 1;
                    while (i + run + 1 < cur.Count - 2 && DirOf(cur[i + run], cur[i + run + 1]) == a) run++;
                    if (run < p.MeanderRun) { i += run; continue; }
                    double h = U.Hash2(cur[i], cur.Count + pass, isl.Seed + 173);
                    bool big = run >= 3 && h < p.MeanderBig;
                    int s1 = (a + side + 6) % 6;
                    int s2 = (a - side + 6) % 6;
                    int[] seq = big ? new[] { s1, s1, a, s2, s2 } : new[] { s1, a, s2 };
                    int span = big ? 3 : 2;
                    int start = i + (int)Math.Floor((run - span) / 2.0);
                    var tiles = new List<int>();
                    int t = cur[start];
                    bool ok = true;
                    for (int k = 0; k < seq.Length - 1 && ok; k++)
                    {
                        t = nb(t, seq[k]);
                        if (t < 0 || !double.IsFinite(step[t]) || occupied.Has(t) || closed.Contains(t) || BesideRiver(t) || cur.Contains(t)) ok = false;
                        else if (reserved.TryGetValue(t, out var rl) && rl != ownLake) ok = false;
                        tiles.Add(t);
                    }
                    if (ok && nb(t, seq[^1]) != At(cur, start + span)) ok = false;
                    if (ok)
                    {
                        var next = new List<int>();
                        for (int x = 0; x < start + 1; x++) next.Add(cur[x]);
                        next.AddRange(tiles);
                        for (int x = start + span; x < cur.Count; x++) next.Add(cur[x]);
                        var pos = new Dictionary<int, int>();
                        for (int k = 0; k < next.Count; k++) pos[next[k]] = k;
                        for (int k = start + 1; k <= start + tiles.Count && ok; k++)
                            for (int e = 0; e < 6; e++)
                            {
                                if (pos.TryGetValue(nb(next[k], e), out var q) && Math.Abs(q - k) > 1) ok = false;
                            }
                        if (ok)
                        {
                            cur = next;
                            side = -side;
                            i = start + tiles.Count + 1 + p.MeanderGap;
                            continue;
                        }
                    }
                    i += run;
                }
            }
            return cur;
        }

        Target RouteSource(int src, int k, List<int> prefix, bool allowLake, int ownLake, int reach = 1)
        {
            var closed = new HashSet<int>(prefix);
            var (cost, from) = Explore(src, closed, ownLake, reach);
            var T = new List<Target>();
            foreach (var o in outlets)
            {
                if (o.Group >= 0 || occupied.Has(o.A) || occupied.Has(o.C)) continue;
                bool near = false;
                foreach (int m in mouths) if (HD(m, o.C) < p.MouthSpacing) { near = true; break; }
                if (near) continue;
                if (!cost.TryGetValue(o.A, out var c) || (o.A != src && BesideRiver(o.A))) continue;
                T.Add(new Target { Kind = 0, O = o, Est = c + p.MouthPenalty, Goal = o.A, JoinAt = -1 });
            }
            foreach (int r in occupied.Items())
            {
                if (noJoin.Contains(r) || bog.Has(r) || (inflows.TryGetValue(r, out var inf0) ? inf0 : 0) >= 1 || !(dist[r] < dist[src])) continue;
                if (!tileGroup.TryGetValue(r, out var g) || groupSprings[Root(g)] + k > p.DeltaCap) continue;
                int best = -1; double bestC = inf;
                for (int e = 0; e < 6; e++)
                {
                    int m = nb(r, e);
                    if (m < 0 || !cost.TryGetValue(m, out var c) || c >= bestC) continue;
                    bool others = false;
                    int rn = riverNext.TryGetValue(r, out var rnv) ? rnv : UNDEF;
                    for (int f = 0; f < 6; f++)
                    {
                        int q = nb(m, f);
                        int qn = riverNext.TryGetValue(q >= 0 ? q : -999999, out var qnv) ? qnv : UNDEF;
                        if (q >= 0 && occupied.Has(q) && q != r && q != rn && qn != r) others = true;
                    }
                    if (others) continue;
                    bestC = c; best = m;
                }
                if (best < 0) continue;
                T.Add(new Target { Kind = 1, R = r, Est = bestC - p.JoinBonus, Goal = best, JoinAt = r });
            }
            if (allowLake)
            {
                for (int L = 0; L < lakes.Count; L++)
                {
                    if (lakeDone[L] || lakeSprings[L] + k > p.DeltaCap) continue;
                    foreach (var pt in ports[L])
                    {
                        if (pt.Used || pt == lakeOut[L] || !(dist[pt.O2] < dist[src])) continue;
                        bool res = false;
                        foreach (int x in pt.Creek) if (reserved.ContainsKey(x)) res = true;
                        if (reserved.ContainsKey(pt.O)) res = true;
                        if (res) continue;
                        var held = lakeOut[L];
                        if (held != null && pt.Creek.Any(c => held.Creek.Any(h => h == c || HD(h, c) <= 1))) continue;
                        if (!cost.TryGetValue(pt.O2, out var c2) || (from.TryGetValue(pt.O2, out var fr) && fr == pt.O) || BesideRiver(pt.O2)) continue;
                        if (!PadPort(pt, true)) continue;
                        T.Add(new Target { Kind = 2, Pt = pt, Est = c2 - p.LakeBonus, Goal = pt.O2, JoinAt = -1 });
                    }
                }
            }
            U.StableSort(T, (u, v) => U.Cmp(u.Est - v.Est));
            int take = Math.Min(T.Count, p.RouteTries);
            for (int ti = 0; ti < take; ti++)
            {
                var t = T[ti];
                int goal = t.Goal; int joinAt = t.JoinAt;
                var tc = new HashSet<int>(closed);
                if (t.Kind == 2) tc.Add(t.Pt.O);
                var bse = new List<int> { goal };
                for (int x = goal; x != src;)
                {
                    x = from[x];
                    bse.Add(x);
                }
                bse.Reverse();
                if (t.Kind == 2 && bse.Contains(t.Pt.O)) continue;
                var path = MeanderPath(bse, tc, ownLake, joinAt);
                if (t.Kind == 0)
                {
                    int g = NewGroup();
                    t.O.Group = g;
                    groupSprings[g] = k;
                    var pc = new List<int>(path) { t.O.C };
                    CommitPath(pc, g);
                    riverNext[t.O.C] = -1;
                    noJoin.Add(t.O.C);
                    noJoin.Add(t.O.A);
                    mouths.Add(t.O.C);
                    foreach (int x in pc) flow[x] = (flow.TryGetValue(x, out var f0) ? f0 : 0) + k;
                    return t;
                }
                if (t.Kind == 1)
                {
                    int g = Root(tileGroup[t.R]);
                    CommitPath(path, g);
                    riverNext[path[^1]] = t.R;
                    inflows[t.R] = (inflows.TryGetValue(t.R, out var iv) ? iv : 0) + 1;
                    groupSprings[g] += k;
                    if (groupLake.TryGetValue(g, out var gl) && !lakeDone[gl]) lakeSprings[gl] += k;
                    foreach (int x in path) flow[x] = (flow.TryGetValue(x, out var f1) ? f1 : 0) + k;
                    AddFlow(t.R, k);
                    return t;
                }
                var pt2 = t.Pt;
                PadPort(pt2, false);
                pt2.Used = true;
                int gg = lakeGroup[pt2.Lake];
                var inward = new List<int>(pt2.Creek); inward.Reverse();
                var full = new List<int>(path) { pt2.O };
                full.AddRange(inward);
                CommitPath(full, gg);
                riverNext[pt2.Creek[0]] = pt2.Lt;
                foreach (int x in full) noJoin.Add(x);
                foreach (int x in pt2.Creek) noJoin.Add(x);
                noJoin.Add(pt2.O2);
                foreach (int x in full) flow[x] = (flow.TryGetValue(x, out var f2) ? f2 : 0) + k;
                lakeIn[pt2.Lake].Add(pt2.Lt);
                lakeSprings[pt2.Lake] += k;
                groupSprings[gg] += k;
                creekEntries.Add((pt2.O, pt2.O2));
                if (lakeOut[pt2.Lake] == null)
                {
                    var outs = new List<Port>();
                    foreach (var q in ports[pt2.Lake])
                    {
                        if (q.Used || !double.IsFinite(dist[q.O2])) continue;
                        bool rs = false;
                        foreach (int x in q.Creek) if (reserved.ContainsKey(x)) rs = true;
                        if (reserved.ContainsKey(q.O) || reserved.ContainsKey(q.O2)) rs = true;
                        if (rs) continue;
                        if (!PadPort(q, true)) continue;
                        outs.Add(q);
                    }
                    U.StableSort(outs, (u, v) => U.Cmp(dist[u.O2] - dist[v.O2]));
                    if (outs.Count > 0)
                    {
                        var q = outs[0];
                        lakeOut[pt2.Lake] = q;
                        foreach (int x in q.Creek) reserved[x] = pt2.Lake;
                        reserved[q.O] = pt2.Lake; reserved[q.O2] = pt2.Lake;
                        foreach (int c in new[] { q.O, q.O2 })
                            for (int e = 0; e < 6; e++)
                            {
                                int x = nb(c, e);
                                if (x >= 0 && !bog.Has(x)) reserved[x] = pt2.Lake;
                            }
                        foreach (int c in q.Creek)
                            for (int e = 0; e < 6; e++)
                            {
                                int x = nb(c, e);
                                if (x >= 0 && !bog.Has(x) && x != q.O) reserved[x] = pt2.Lake;
                            }
                    }
                }
                return t;
            }
            return null;
        }

        // nodes upstream first
        var lakeDist = new double[lakes.Count];
        for (int L = 0; L < lakes.Count; L++)
        {
            double m = inf;
            foreach (var pt in ports[L]) m = Math.Min(m, dist[pt.O2]);
            lakeDist[L] = m;
        }
        var nodes = new List<(bool isSpring, int i, double d)>();
        foreach (int s in springs) if (double.IsFinite(dist[s]) || isl.Terrain[s] == Terrain.Mountain) nodes.Add((true, s, dist[s]));
        for (int L = 0; L < lakes.Count; L++) nodes.Add((false, L, lakeDist[L]));
        U.StableSort(nodes, (u, v) =>
        {
            double diff = (double.IsFinite(v.d) ? v.d : -1) - (double.IsFinite(u.d) ? u.d : -1);
            return diff != 0 && !double.IsNaN(diff) ? U.Cmp(diff) : u.i.CompareTo(v.i);
        });

        foreach (var node in nodes)
        {
            if (node.isSpring)
            {
                int s = node.i;
                if (occupied.Has(s) || BesideRiver(s)) continue;
                var t = RouteSource(s, 1, new List<int>(), true, -1) ?? RouteSource(s, 1, new List<int>(), true, -1, 3);
                if (t == null) continue;
                starts.Add(s);
                noJoin.Add(s);
                if (t.Kind == 2)
                {
                    if (U.Hash2(isl.Q[s], isl.R[s], isl.Seed + 131) < p.SinkChance && lakeIn[t.Pt.Lake].Count == 1) lakeSink[t.Pt.Lake] = true;
                }
                continue;
            }
            int Lk = node.i;
            lakeDone[Lk] = true;
            var l = lakes[Lk];
            bool hasIn = lakeIn[Lk].Count > 0;
            if (lakeSink[Lk])
            {
                l.Role = Role.Sink;
                foreach (int lt in lakeIn[Lk]) riverNext[lt] = -1;
                continue;
            }
            int at = l.Anchor;
            bool spawn = !hasIn && U.Hash2(isl.Q[at], isl.R[at], isl.Seed + 137) < p.SpawnChance;
            if (!hasIn && !spawn) { l.Role = Role.Still; continue; }
            int kk = hasIn ? lakeSprings[Lk] : 1;
            foreach (var kv in reserved.ToList()) if (kv.Value == Lk) reserved.Remove(kv.Key);
            var outs2 = ports[Lk].Where(pt => !pt.Used && double.IsFinite(dist[pt.O2])).ToList();
            U.StableSort(outs2, (u, v) =>
            {
                int a = (u == lakeOut[Lk] ? -1 : 0) - (v == lakeOut[Lk] ? -1 : 0);
                if (a != 0) return a;
                return U.Cmp(dist[u.O2] - dist[v.O2]);
            });
            bool done = false;
            foreach (var pt in outs2)
            {
                if (!PadPort(pt, true)) continue;
                int lo = pt.Lt;
                var prefix = new List<int> { lo };
                prefix.AddRange(pt.Creek);
                prefix.Add(pt.O);
                foreach (int x in prefix) OccAdd(x);
                var t = RouteSource(pt.O2, kk, prefix, true, Lk) ?? RouteSource(pt.O2, kk, prefix, true, Lk, 3);
                foreach (int x in prefix) OccDel(x);
                if (t == null) continue;
                PadPort(pt, false);
                pt.Used = true;
                int g = lakeGroup[Lk];
                int tg = t.Kind == 0 ? t.O.Group : t.Kind == 1 ? Root(tileGroup[t.R]) : lakeGroup[t.Pt.Lake];
                parent[g] = tg;
                var cp = new List<int>(prefix) { pt.O2 };
                CommitPath(cp, g);
                riverNext[pt.O] = pt.O2;
                foreach (int lt in lakeIn[Lk]) if (lt != lo) riverNext[lt] = lo;
                foreach (int x in prefix) flow[x] = (flow.TryGetValue(x, out var f3) ? f3 : 0) + kk;
                flow[pt.O2] = flow.TryGetValue(pt.O2, out var f4) ? f4 : 0;
                foreach (int x in prefix) noJoin.Add(x);
                noJoin.Add(pt.O2);
                l.Role = hasIn ? Role.River : Role.Spawn;
                if (!hasIn) starts.Add(lo);
                done = true;
                break;
            }
            if (!done)
            {
                l.Role = hasIn ? Role.Sink : Role.Still;
                foreach (int lt in lakeIn[Lk]) riverNext[lt] = -1;
            }
        }

        // width
        var widen = new List<int>();
        var shown = new Dictionary<int, int>(flow);
        void WideFrom(int t)
        {
            for (int guard = 0; guard < n && t >= 0; guard++)
            {
                shown[t] = Math.Max(2, shown.TryGetValue(t, out var s) ? s : 0);
                t = riverNext.TryGetValue(t, out var nx) ? nx : -1;
            }
        }
        foreach (var e in creekEntries)
        {
            if ((flow.TryGetValue(e.o2, out var fv) ? fv : 0) < 2) widen.Add(e.o);
            WideFrom(e.o);
        }
        return new GraphOut { RiverNext = riverNext, Flow = shown, Starts = starts, Mouths = mouths };
    }
}
