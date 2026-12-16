namespace Bjarnoy.Domain.World.V3;

internal sealed class V3Outlet
{
    /// <summary>The coastal mouth tile.</summary>
    public int C;

    /// <summary>The inland tile the river arrives from (sea straight ahead of C, seen from A).</summary>
    public int A;

    public int Group;
}

internal sealed class V3Port
{
    public int Lake;

    /// <summary>Lake tile behind the shore tile.</summary>
    public int Lt;

    /// <summary>Shore tile (the only one touching the lake, by one edge), then moss tiles, outward along direction D.</summary>
    public List<int> Creek = [];

    public int D;

    /// <summary>First land tile past the creek (a Straight tile) and the one after it.</summary>
    public int O;

    public int O2;
    public bool Used;
}

/// <summary>A lake creek that was built: the shore tile and the moss behind it, running along <see cref="D"/> from the lake tile <see cref="Lt"/> out to the land tile <see cref="O"/>.</summary>
internal sealed class V3Creek
{
    /// <summary>Shore tile first, then moss outward.</summary>
    public List<int> Tiles = [];

    public int D;
    public int Lt;
    public int O;

    /// <summary>Water flows toward the lake (an inlet); false: out of it (an outlet).</summary>
    public bool Inlet;
}

internal sealed class V3Target
{
    /// <summary>0 mouth, 1 join, 2 lake inlet.</summary>
    public int Kind;

    public V3Outlet? O;
    public int R;
    public V3Port? Pt;
    public double Est;
    public int Goal;
    public int JoinAt;
}

internal sealed class V3RiversOut
{
    /// <summary>Tile -> next tile (-1 at a mouth, or where a lake is a sink), <see cref="V3Rivers.None"/> for tiles without one; lake and creek tiles included.</summary>
    public int[] RiverNext = [];

    /// <summary>Upstream springs per tile (0 where none); at least 2 downstream of a lake creek entry.</summary>
    public int[] Flow = [];

    /// <summary>Tiles where a river starts: spring cells, and the lake tile of a spawning lake.</summary>
    public List<int> Starts = [];

    public List<int> Mouths = [];

    /// <summary>The land tile <c>o</c> of every inlet whose river arrives as a stream: it widens there.</summary>
    public List<int> Widen = [];

    public List<V3Creek> Creeks = [];

    /// <summary>How often the delta cap was lifted, for a source that found no target under it (a closed basin's last way out).</summary>
    public int CapLifts;

    /// <summary>The bog after padding: creeks pad their sides with moss.</summary>
    public OMap<byte> Bog = null!;
}

/// <summary>
/// V3 rivers: a one-pass river network over one island. Array-based port of <c>graphRivers</c> in <c>v3Rivers.ts</c>, bit-exact with it.
/// See that file for the algorithm; the comments here only say where the arrays stand in for the JavaScript maps.
/// </summary>
internal static class V3Rivers
{
    public const int None = int.MinValue;

    private sealed class Scratch
    {
        public readonly double[] Cost;
        public readonly int[] From;
        public readonly int[] Mark;
        public int Epoch;
        public readonly MinHeap Heap = new();

        /// <summary>The tiles reached, in the order they were first reached.</summary>
        public readonly List<int> Reached = [];

        public Scratch(int n)
        {
            Cost = new double[n];
            From = new int[n];
            Mark = new int[n];
        }

        public bool Has(int j) => Mark[j] == Epoch;
    }

    /// <summary>Whether inflows a and b into a tile leaving by <paramref name="outDir"/> make the wide Y (the only confluence the art draws at any widths).</summary>
    public static bool WideY(int a, int b, int outDir)
    {
        var x = (a - outDir + 6) % 6;
        var y = (b - outDir + 6) % 6;
        return (x == 2 && y == 4) || (x == 4 && y == 2);
    }

    public static V3RiversOut GraphRivers(V3Island isl, int[] beach, OMap<byte> bogIn, List<V3Lake> lakes, List<int> springs, V3Params p)
    {
        var n = isl.N;
        var inf = double.PositiveInfinity;
        int Nb(int i, int d) => isl.Nb[(i * 6) + d];
        int HD(int a, int b) => isl.Coord(a).DistanceTo(isl.Coord(b));

        // bog: a copy we pad, in the insertion order of the input
        var bog = new OMap<byte>(n);
        foreach (var k in bogIn.Keys)
        {
            bog.Set(k, bogIn[k]);
        }

        // ---- step cost: land only (bog, sea and the coast are closed; a river reaches the coast only at a mouth). Mountains are closed except gorges
        var step = new double[n];
        for (var i = 0; i < n; i++)
        {
            if (isl.Coastal[i] != 0 || bog.Has(i))
            {
                step[i] = inf;
                continue;
            }

            var b = beach[i];
            var shore = b == 0 ? p.ShoreCost * 2 : b == 1 ? p.ShoreCost : b == 2 ? p.ShoreCost * 0.5 : b == 3 ? p.ShoreCost * 0.25 : 0;
            var mountain = isl.Terrain[i] == Terrain.Mountain;
            if (mountain && !isl.IsGorge(i))
            {
                step[i] = inf;
                continue;
            }

            step[i] = 1 + (mountain ? p.GorgeCost : 0) + shore + (0.5 * U.Hash2(isl.Q[i], isl.R[i], isl.Seed + 53));
        }

        // a spring cell leaves only by its slot edge; a gorge is entered across one gorge edge and left by the other
        var slotEdge = new int[n];
        Array.Fill(slotEdge, -1);
        foreach (var s in isl.SpringSlots)
        {
            slotEdge[s.Tile] = s.Edge;
        }

        // the tile past each spring's slot edge: never padded into moss (the spring's stream starts there)
        var springExit = new bool[n];
        foreach (var s in springs)
        {
            if (slotEdge[s] >= 0 && Nb(s, slotEdge[s]) >= 0)
            {
                springExit[Nb(s, slotEdge[s])] = true;
            }
        }

        // may water go from i (entered across edge inEdge, -1 at a source) to its neighbour in direction d?
        bool CanStep(int i, int inEdge, int d)
        {
            if (slotEdge[i] >= 0 && inEdge < 0)
            {
                return d == slotEdge[i];
            }

            if (isl.GorgeA[i] >= 0 && inEdge >= 0)
            {
                var other = isl.GorgeA[i] == inEdge ? isl.GorgeB[i] : isl.GorgeA[i];
                if (d != other)
                {
                    return false;
                }
            }

            var j = Nb(i, d);
            if (j >= 0 && isl.GorgeA[j] >= 0)
            {
                var e = (d + 3) % 6;
                if (e != isl.GorgeA[j] && e != isl.GorgeB[j])
                {
                    return false;
                }
            }

            return true;
        }

        // ---- mouths: coastal tiles with open sea straight ahead of an inland neighbour, bays first, mouthSpacing apart
        var cand = new List<(int c, int a, double score)>();
        for (var c = 0; c < n; c++)
        {
            if (isl.Coastal[c] == 0 || bog.Has(c) || isl.Terrain[c] == Terrain.Mountain)
            {
                continue;
            }

            var around = 0;
            for (var d = 0; d < 6; d++)
            {
                if (Nb(c, d) >= 0)
                {
                    around++;
                }
            }

            for (var d = 0; d < 6; d++)
            {
                var a = Nb(c, d);
                if (a < 0 || !double.IsFinite(step[a]) || isl.IsGorge(a) || Nb(c, (d + 3) % 6) >= 0)
                {
                    continue;
                }

                cand.Add((c, a, around + U.Hash2(isl.Q[c], isl.R[c], isl.Seed + 59)));
                break;
            }
        }

        U.StableSort(cand, (u, v) =>
        {
            var s = v.score - u.score;
            return s != 0 && !double.IsNaN(s) ? U.Cmp(s) : u.c.CompareTo(v.c);
        });
        var outlets = new List<V3Outlet>();
        foreach (var k in cand)
        {
            var every = true;
            foreach (var o in outlets)
            {
                if (!(HD(o.C, k.c) >= p.MouthSpacing))
                {
                    every = false;
                    break;
                }
            }

            if (every)
            {
                outlets.Add(new V3Outlet { C = k.c, A = k.a, Group = -1 });
            }
        }

        // ---- sea cost from every tile (to order nodes upstream first and to keep targets downstream)
        var dist = new double[n];
        Array.Fill(dist, inf);
        {
            var heap = new MinHeap();
            foreach (var o in outlets)
            {
                dist[o.A] = 0;
                heap.Push(0, o.A);
            }

            while (heap.Size > 0)
            {
                var i = heap.Pop();
                for (var d = 0; d < 6; d++)
                {
                    var j = Nb(i, d);
                    if (j < 0 || !double.IsFinite(step[j]))
                    {
                        continue;
                    }

                    var v = dist[i] + step[j];
                    if (v < dist[j])
                    {
                        dist[j] = v;
                        heap.Push(v, j);
                    }
                }
            }
        }

        // ---- lake ports: a shore tile touching its lake by exactly one edge (so it draws as a mouth), the lake behind it, a straight
        // run of moss outward, then two land tiles in line
        var lakeOfTile = new int[n];
        Array.Fill(lakeOfTile, -1);
        for (var k = 0; k < lakes.Count; k++)
        {
            foreach (var t in lakes[k].Tiles)
            {
                lakeOfTile[t] = k;
            }
        }

        var ports = new List<V3Port>[lakes.Count];
        for (var k = 0; k < lakes.Count; k++)
        {
            ports[k] = [];
        }

        foreach (var sh in bog.Keys)
        {
            if (bog[sh] != (byte)V3BogKind.Shore)
            {
                continue;
            }

            var lakeEdges = 0;
            for (var d = 0; d < 6; d++)
            {
                if (Nb(sh, d) >= 0 && lakeOfTile[Nb(sh, d)] >= 0)
                {
                    lakeEdges++;
                }
            }

            if (lakeEdges != 1)
            {
                continue;
            }

            for (var d = 0; d < 6; d++)
            {
                var lt = Nb(sh, (d + 3) % 6);
                if (lt < 0 || lakeOfTile[lt] < 0)
                {
                    continue;
                }

                var creek = new List<int> { sh };
                var t = Nb(sh, d);
                while (t >= 0 && bog.TryGet(t, out var bk) && bk == (byte)V3BogKind.Moss)
                {
                    creek.Add(t);
                    t = Nb(t, d);
                }

                if (creek.Count < 2 || t < 0 || !double.IsFinite(step[t]) || isl.Terrain[t] == Terrain.Mountain)
                {
                    continue;
                }

                var o2 = Nb(t, d);
                if (o2 < 0 || !double.IsFinite(step[o2]) || isl.Terrain[o2] == Terrain.Mountain)
                {
                    continue;
                }

                var padOk = true;
                foreach (var c in creek)
                {
                    for (var e = 0; e < 6 && padOk; e++)
                    {
                        var k = Nb(c, e);
                        if (k == t || (k >= 0 && bog.Has(k)))
                        {
                            continue;
                        }

                        if (k < 0 || (isl.Terrain[k] != Terrain.Grass && isl.Terrain[k] != Terrain.Forest) || isl.Coastal[k] != 0 || k == o2)
                        {
                            padOk = false;
                        }
                        else
                        {
                            for (var f = 0; f < 6; f++)
                            {
                                if (Nb(k, f) < 0 || isl.Terrain[Nb(k, f)] == Terrain.Sand)
                                {
                                    padOk = false;
                                }
                            }
                        }
                    }
                }

                if (padOk)
                {
                    var lk = lakeOfTile[lt];
                    ports[lk].Add(new V3Port { Lake = lk, Lt = lt, Creek = creek, D = d, O = t, O2 = o2, Used = false });
                }
            }
        }

        // ---- network state
        var rnArr = new int[n];
        Array.Fill(rnArr, None);
        var prevOf = new int[n];
        Array.Fill(prevOf, -1);
        var flArr = new int[n];
        var inflows = new int[n];
        var occupied = new OSet(n);
        var noJoin = new bool[n]; // springs, port tiles, mouths: no confluence there
        var tileGroup = new int[n];
        Array.Fill(tileGroup, -1);

        // groups: one per outlet or lake; a lake's group points to its target's once it is routed
        var parent = new List<int>();
        var groupSprings = new List<int>();
        int NewGroup()
        {
            parent.Add(-1);
            groupSprings.Add(0);
            return parent.Count - 1;
        }

        int Root(int g)
        {
            while (parent[g] >= 0)
            {
                g = parent[g];
            }

            return g;
        }

        var lakeGroup = new List<int>();
        for (var L = 0; L < lakes.Count; L++)
        {
            lakeGroup.Add(NewGroup());
        }

        var groupLake = new Dictionary<int, int>();
        for (var L = 0; L < lakeGroup.Count; L++)
        {
            groupLake[lakeGroup[L]] = L;
        }

        var lakeIn = new List<List<int>>();
        for (var L = 0; L < lakes.Count; L++)
        {
            lakeIn.Add([]);
        }

        var lakeSprings = new int[lakes.Count];
        var lakeSink = new bool[lakes.Count];
        var lakeDone = new bool[lakes.Count];
        var starts = new List<int>();
        var mouths = new List<int>();
        var creekEntries = new List<(int o, int o2)>();
        var creeks = new List<V3Creek>();
        var spawnStarts = new List<int>();

        // tiles held for a lake's outlet from its first inlet on, so later rivers can't block it
        var reserved = new int[n]; // tile -> lake, -1: none
        Array.Fill(reserved, -1);
        var lakeOut = new V3Port?[lakes.Count];
        var mossN = new short[n]; // bog neighbours per tile
        foreach (var b0 in bog.Keys)
        {
            for (var e = 0; e < 6; e++)
            {
                var k = Nb(b0, e);
                if (k >= 0)
                {
                    mossN[k]++;
                }
            }
        }

        // occupied neighbours per tile, kept up to date, so "beside a river" is one lookup; n2: number of neighbours with occN > 0
        var occN = new short[n];
        var n2 = new short[n];
        void OccAdd(int t)
        {
            if (!occupied.Add(t))
            {
                return;
            }

            for (var e = 0; e < 6; e++)
            {
                var k = Nb(t, e);
                if (k >= 0 && ++occN[k] == 1)
                {
                    for (var f = 0; f < 6; f++)
                    {
                        var m = Nb(k, f);
                        if (m >= 0)
                        {
                            n2[m]++;
                        }
                    }
                }
            }
        }

        void OccDel(int t)
        {
            if (!occupied.Remove(t))
            {
                return;
            }

            for (var e = 0; e < 6; e++)
            {
                var k = Nb(t, e);
                if (k >= 0 && --occN[k] == 0)
                {
                    for (var f = 0; f < 6; f++)
                    {
                        var m = Nb(k, f);
                        if (m >= 0)
                        {
                            n2[m]--;
                        }
                    }
                }
            }
        }

        bool BesideRiver(int t) => occN[t] > 0;

        int DirOf(int a, int b)
        {
            for (var d = 0; d < 6; d++)
            {
                if (Nb(a, d) == b)
                {
                    return d;
                }
            }

            return -1;
        }

        // pad a port's creek: every creek tile has bog on all six sides (R12); missing grass or forest becomes moss, the creek's own
        // land tile o excepted. Null if a side can't be padded (sand, coast, mountain, a river), else the tiles to pad
        List<int>? PadCheck(V3Port pt)
        {
            var add = new List<int>();
            var creek = pt.Creek;
            if (bog.Has(pt.O) || bog.Has(pt.O2))
            {
                return null;
            }

            foreach (var c in creek)
            {
                if (occupied.Has(c))
                {
                    return null;
                }
            }

            foreach (var c in creek)
            {
                for (var e = 0; e < 6; e++)
                {
                    var k = Nb(c, e);
                    if (k == pt.O)
                    {
                        continue;
                    }

                    if (k < 0)
                    {
                        return null;
                    }

                    if (bog.Has(k))
                    {
                        if (bog[k] == (byte)V3BogKind.Moss && occupied.Has(k) && !creek.Contains(k))
                        {
                            return null;
                        }

                        continue;
                    }

                    if ((isl.Terrain[k] != Terrain.Grass && isl.Terrain[k] != Terrain.Forest) || isl.Coastal[k] != 0 || occupied.Has(k) || k == pt.O2 || springExit[k])
                    {
                        return null;
                    }

                    // the padding never turns another lake's held outlet, or an unused port's o / o2, into moss
                    if (reserved[k] >= 0 && reserved[k] != pt.Lake)
                    {
                        return null;
                    }

                    foreach (var lp in ports)
                    {
                        foreach (var q in lp)
                        {
                            if (!q.Used && (q.O == k || q.O2 == k))
                            {
                                return null;
                            }
                        }
                    }

                    for (var f = 0; f < 6; f++)
                    {
                        var m = Nb(k, f);
                        if (m < 0 || isl.Terrain[m] == Terrain.Sand)
                        {
                            return null;
                        }
                    }

                    add.Add(k);
                }
            }

            // the creek touches no other river or creek
            foreach (var c in creek)
            {
                for (var e = 0; e < 6; e++)
                {
                    var k = Nb(c, e);
                    if (k >= 0 && occupied.Has(k) && lakeOfTile[k] < 0)
                    {
                        return null;
                    }
                }
            }

            if (BesideRiver(pt.O) || occupied.Has(pt.O) || occupied.Has(pt.O2))
            {
                return null;
            }

            return add;
        }

        void ApplyPad(List<int> add)
        {
            foreach (var k in add)
            {
                if (!bog.Has(k))
                {
                    for (var e = 0; e < 6; e++)
                    {
                        var m = Nb(k, e);
                        if (m >= 0)
                        {
                            mossN[m]++;
                        }
                    }
                }

                bog.Set(k, (byte)V3BogKind.Moss);
                step[k] = inf;
            }
        }

        bool PadPort(V3Port pt, bool dry)
        {
            var add = PadCheck(pt);
            if (add == null)
            {
                return false;
            }

            if (!dry)
            {
                ApplyPad(add);
            }

            return true;
        }

        // add flow k from tile t downstream (through lakes already routed)
        void AddFlow(int t, int k)
        {
            for (var guard = 0; guard < n && t >= 0; guard++)
            {
                flArr[t] += k;
                t = rnArr[t] == None ? -1 : rnArr[t];
            }
        }

        void CommitPath(List<int> path, int group)
        {
            for (var k = 0; k < path.Count; k++)
            {
                var t = path[k];
                OccAdd(t);
                tileGroup[t] = group;
                if (k + 1 < path.Count)
                {
                    rnArr[t] = path[k + 1];
                    prevOf[path[k + 1]] = t;
                }
            }
        }

        var portEnds = new bool[n];
        foreach (var list in ports)
        {
            foreach (var pt in list)
            {
                portEnds[pt.O2] = true;
            }
        }

        var main = new Scratch(n);
        var nested = new Scratch(n);
        var closedArr = new bool[n];
        var nestedClosed = new bool[n];

        // the real cost from a source to everything around it: one Dijkstra, bounded. Tiles beside a river are reached but not left
        // (they can only be the last tile before a join); tiles two from a river cost extra, so a river joins or keeps away
        void Explore(Scratch sc, bool[] cl, int src, int ownLake, int reach)
        {
            var ep = ++sc.Epoch;
            var heap = sc.Heap;
            heap.Clear();
            sc.Reached.Clear();
            var cst = sc.Cost;
            var frm = sc.From;
            var mk = sc.Mark;
            double edge = p.BogEdgeCost, gap = p.RiverGapCost;
            mk[src] = ep;
            cst[src] = 0;
            frm[src] = -2;
            sc.Reached.Add(src);
            heap.Push(0, src);
            var expanded = 0;
            var maxCost = p.ExploreCost * reach;
            var maxExp = (long)p.RouteBudget * reach;
            while (heap.Size > 0)
            {
                var i = heap.Pop();
                var ci = cst[i];
                if (ci > maxCost || ++expanded > maxExp)
                {
                    break;
                }

                if (i != src && occN[i] > 0)
                {
                    continue;
                }

                var inEdge = frm[i] == -2 ? -1 : DirOf(i, frm[i]);
                var bi = i * 6;
                for (var d = 0; d < 6; d++)
                {
                    var j = isl.Nb[bi + d];
                    if (j < 0 || cl[j] || occupied.Has(j))
                    {
                        continue;
                    }

                    var sj = step[j];
                    if (!double.IsFinite(sj) || !CanStep(i, inEdge, d))
                    {
                        continue;
                    }

                    var rl = reserved[j];
                    if (rl >= 0 && rl != ownLake && !portEnds[j])
                    {
                        continue;
                    }

                    var v = ci + sj + (mossN[j] > 0 ? edge : 0) + (n2[j] > 0 ? gap : 0);
                    if (v < (mk[j] == ep ? cst[j] : inf))
                    {
                        if (mk[j] != ep)
                        {
                            sc.Reached.Add(j);
                        }

                        mk[j] = ep;
                        cst[j] = v;
                        frm[j] = i;
                        heap.Push(v, j);
                    }
                }
            }
        }

        var curSt = new Stamp(n);
        var posSt = new Stamp(n);
        var posVal = new int[n];

        // Bends on a hex path. A straight run "a a" becomes "a+s, a, a-s" (one hex sideways), "a a a" becomes "a+s, a+s, a, a-s, a-s"
        // (two hexes sideways); both end on the same tile, and every turn is 60 degrees. Sides alternate, so successive bends make an S.
        // New tiles must be free, keep off other rivers and not touch the path elsewhere. The first step and the last two (a mouth's or
        // an inlet's straight approach, a join) stay as they are. A gorge is never bent.
        List<int> MeanderPath(List<int> path, int ownLake)
        {
            var cur = path;
            curSt.Clear();
            foreach (var x in cur)
            {
                curSt.Add(x);
            }

            for (var pass = 0; pass < p.MeanderPasses; pass++)
            {
                var side = U.Hash2(cur[0], pass, isl.Seed + 171) < 0.5 ? 1 : -1;
                for (var i = 1; i + 2 < cur.Count - 2;)
                {
                    var a = DirOf(cur[i], cur[i + 1]);
                    var run = 1;
                    while (i + run + 1 < cur.Count - 2 && DirOf(cur[i + run], cur[i + run + 1]) == a)
                    {
                        run++;
                    }

                    if (run < p.MeanderRun)
                    {
                        i += run;
                        continue;
                    }

                    var h = U.Hash2(cur[i], cur.Count + pass, isl.Seed + 173);
                    var big = run >= 3 && h < p.MeanderBig;
                    var s1 = (a + side + 6) % 6;
                    var s2 = (a - side + 6) % 6;
                    int[] seq = big ? [s1, s1, a, s2, s2] : [s1, a, s2];
                    var span = big ? 3 : 2;
                    var start = i + (int)Math.Floor((run - span) / 2.0);
                    var hitGorge = false;
                    for (var x = start; x <= start + span && x < cur.Count; x++)
                    {
                        if (x >= 0 && isl.IsGorge(cur[x]))
                        {
                            hitGorge = true;
                        }
                    }

                    if (hitGorge)
                    {
                        i += run;
                        continue;
                    }

                    var tiles = new List<int>();
                    var t = cur[start];
                    var ok = true;
                    for (var k = 0; k < seq.Length - 1 && ok; k++)
                    {
                        t = Nb(t, seq[k]);
                        if (t < 0 || !double.IsFinite(step[t]) || isl.IsGorge(t) || occupied.Has(t) || closedArr[t] || BesideRiver(t) || curSt.Has(t))
                        {
                            ok = false;
                        }
                        else if (reserved[t] >= 0 && reserved[t] != ownLake)
                        {
                            ok = false;
                        }

                        tiles.Add(t);
                    }

                    if (ok && Nb(t, seq[^1]) != (start + span < cur.Count ? cur[start + span] : None))
                    {
                        ok = false;
                    }

                    if (ok)
                    {
                        var next = new List<int>();
                        for (var x = 0; x < start + 1; x++)
                        {
                            next.Add(cur[x]);
                        }

                        next.AddRange(tiles);
                        for (var x = start + span; x < cur.Count; x++)
                        {
                            next.Add(cur[x]);
                        }

                        // no touching the path elsewhere
                        posSt.Clear();
                        for (var k = 0; k < next.Count; k++)
                        {
                            posSt.Add(next[k]);
                            posVal[next[k]] = k;
                        }

                        for (var k = start + 1; k <= start + tiles.Count && ok; k++)
                        {
                            for (var e = 0; e < 6; e++)
                            {
                                var nn = Nb(next[k], e);
                                if (nn >= 0 && posSt.Has(nn) && Math.Abs(posVal[nn] - k) > 1)
                                {
                                    ok = false;
                                }
                            }
                        }

                        if (ok)
                        {
                            cur = next;
                            curSt.Clear();
                            foreach (var x in cur)
                            {
                                curSt.Add(x);
                            }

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

        // Can lake pt.Lake still drain once this inlet (tiles `taken`) is in? Explores from each of its other paddable ports and looks
        // for a free mouth or a river to join. Keeps lakes between ranges from becoming sinks: an inlet through the only pass would
        // close it for the outlet.
        bool WayOut(V3Port pt, List<int> taken)
        {
            var L = pt.Lake;
            List<V3Port> cands;
            if (lakeOut[L] != null)
            {
                cands = [lakeOut[L]!];
            }
            else
            {
                cands = [];
                foreach (var q in ports[L])
                {
                    if (q != pt && !q.Used && double.IsFinite(dist[q.O2]) && PadPort(q, true))
                    {
                        cands.Add(q);
                    }
                }
            }

            var added = new List<int>();
            foreach (var x in taken)
            {
                if (!occupied.Has(x))
                {
                    added.Add(x);
                }
            }

            foreach (var x in added)
            {
                OccAdd(x);
            }

            var ok = false;
            foreach (var q in cands)
            {
                var near = false;
                foreach (var c in q.Creek)
                {
                    foreach (var h in pt.Creek)
                    {
                        if (HD(h, c) <= 1)
                        {
                            near = true;
                        }
                    }
                }

                if (near)
                {
                    continue;
                }

                var prefix = new List<int> { q.Lt };
                prefix.AddRange(q.Creek);
                prefix.Add(q.O);
                var pre = new List<int>();
                foreach (var x in prefix)
                {
                    if (!occupied.Has(x))
                    {
                        pre.Add(x);
                    }
                }

                foreach (var x in pre)
                {
                    OccAdd(x);
                }

                foreach (var x in prefix)
                {
                    nestedClosed[x] = true;
                }

                Explore(nested, nestedClosed, q.O2, L, 3);
                foreach (var x in prefix)
                {
                    nestedClosed[x] = false;
                }

                foreach (var x in pre)
                {
                    OccDel(x);
                }

                foreach (var o in outlets)
                {
                    if (o.Group < 0 && nested.Has(o.A))
                    {
                        ok = true;
                        break;
                    }
                }

                if (!ok)
                {
                    foreach (var c in nested.Reached)
                    {
                        for (var e = 0; e < 6 && !ok; e++)
                        {
                            var r = Nb(c, e);
                            if (r >= 0 && occupied.Has(r) && !added.Contains(r) && !noJoin[r] && !bog.Has(r) && inflows[r] < 1)
                            {
                                ok = true;
                            }
                        }

                        if (ok)
                        {
                            break;
                        }
                    }
                }

                if (ok)
                {
                    break;
                }
            }

            foreach (var x in added)
            {
                OccDel(x);
            }

            return ok;
        }

        // the delta cap, lifted only for a source that finds no target under it (a closed basin's last way out)
        var capNow = (double)p.DeltaCap;
        var capLifts = 0;
        V3Target? RouteAny(int src, int k, List<int> prefix, int ownLake)
        {
            var t = RouteSource(src, k, prefix, ownLake, 1) ?? RouteSource(src, k, prefix, ownLake, 3);
            if (t != null)
            {
                return t;
            }

            capNow = double.PositiveInfinity;
            var u = RouteSource(src, k, prefix, ownLake, 3);
            capNow = p.DeltaCap;
            if (u != null)
            {
                capLifts++;
            }

            return u;
        }

        // route one source (a spring tile or a lake outlet's o2) carrying k springs, with `prefix` the tiles before it (a lake outlet's
        // creek). The target is the cheapest by real cost, with a join or a lake inlet counted cheaper and a new mouth dearer; the path is
        // the shortest one, with its straight runs bent
        V3Target? RouteSource(int src, int k, List<int> prefix, int ownLake, int reach)
        {
            foreach (var x in prefix)
            {
                closedArr[x] = true;
            }

            try
            {
                return RouteSourceInner(src, k, ownLake, reach);
            }
            finally
            {
                foreach (var x in prefix)
                {
                    closedArr[x] = false;
                }
            }
        }

        V3Target? RouteSourceInner(int src, int k, int ownLake, int reach)
        {
            Explore(main, closedArr, src, ownLake, reach);
            var T = new List<V3Target>();
            foreach (var o in outlets)
            {
                if (o.Group >= 0 || occupied.Has(o.A) || occupied.Has(o.C))
                {
                    continue;
                }

                var near = false;
                foreach (var m in mouths)
                {
                    if (HD(m, o.C) < p.MouthSpacing)
                    {
                        near = true;
                        break;
                    }
                }

                if (near)
                {
                    continue;
                }

                if (!main.Has(o.A) || (o.A != src && BesideRiver(o.A)))
                {
                    continue;
                }

                T.Add(new V3Target { Kind = 0, O = o, Est = main.Cost[o.A] + p.MouthPenalty, Goal = o.A, JoinAt = -1 });
            }

            var occRaw = occupied.Raw;
            var distSrc = dist[src];
            for (var oi = 0; oi < occRaw.Count; oi++)
            {
                var r = occRaw[oi];
                if (r < 0)
                {
                    continue;
                }

                if (noJoin[r] || bog.Has(r) || isl.IsGorge(r) || inflows[r] >= 1 || !(dist[r] < distSrc))
                {
                    continue;
                }

                var g = tileGroup[r];
                if (g < 0 || groupSprings[Root(g)] + k > capNow)
                {
                    continue;
                }

                // the confluence must be one the art draws at any widths: the wide Y
                var pv = prevOf[r];
                var nx = rnArr[r];
                if (pv < 0 || nx == None || nx < 0)
                {
                    continue;
                }

                var inD = DirOf(r, pv);
                var outD = DirOf(r, nx);

                // the approach: a free neighbour of r touching no other river than r and its own neighbours on that river
                var best = -1;
                var bestC = inf;
                for (var e = 0; e < 6; e++)
                {
                    var m = Nb(r, e);
                    if (m < 0 || !main.Has(m))
                    {
                        continue;
                    }

                    var c = main.Cost[m];
                    if (c >= bestC || !WideY(inD, e, outD))
                    {
                        continue;
                    }

                    var others = false;
                    for (var f = 0; f < 6; f++)
                    {
                        var q = Nb(m, f);
                        if (q < 0 || !occupied.Has(q) || q == r || q == nx)
                        {
                            continue;
                        }

                        if (rnArr[q] != r)
                        {
                            others = true;
                        }
                    }

                    if (others)
                    {
                        continue;
                    }

                    bestC = c;
                    best = m;
                }

                if (best < 0)
                {
                    continue;
                }

                T.Add(new V3Target { Kind = 1, R = r, Est = bestC - p.JoinBonus, Goal = best, JoinAt = r });
            }

            for (var L = 0; L < lakes.Count; L++)
            {
                if (lakeDone[L] || lakeSprings[L] + k > capNow)
                {
                    continue;
                }

                // a lake is a target only while it still has a way out: its held outlet or a free port that can be padded
                if (lakeOut[L] == null)
                {
                    var anyOut = false;
                    foreach (var q in ports[L])
                    {
                        if (!q.Used && double.IsFinite(dist[q.O2]) && PadPort(q, true))
                        {
                            anyOut = true;
                            break;
                        }
                    }

                    if (!anyOut)
                    {
                        continue;
                    }
                }

                foreach (var pt in ports[L])
                {
                    if (pt.Used || pt == lakeOut[L] || !(dist[pt.O2] < distSrc))
                    {
                        continue;
                    }

                    var res = false;
                    foreach (var x in pt.Creek)
                    {
                        if (reserved[x] >= 0)
                        {
                            res = true;
                        }
                    }

                    if (reserved[pt.O] >= 0)
                    {
                        res = true;
                    }

                    if (res)
                    {
                        continue;
                    }

                    // keep clear of the lake's held outlet: no creek beside its creek
                    var held = lakeOut[L];
                    if (held != null)
                    {
                        var near = false;
                        foreach (var c in pt.Creek)
                        {
                            foreach (var h in held.Creek)
                            {
                                if (h == c || HD(h, c) <= 1)
                                {
                                    near = true;
                                    break;
                                }
                            }

                            if (near)
                            {
                                break;
                            }
                        }

                        if (near)
                        {
                            continue;
                        }
                    }

                    if (!main.Has(pt.O2) || main.From[pt.O2] == pt.O || BesideRiver(pt.O2))
                    {
                        continue;
                    }

                    var c2 = main.Cost[pt.O2];
                    if (!PadPort(pt, true))
                    {
                        continue;
                    }

                    T.Add(new V3Target { Kind = 2, Pt = pt, Est = c2 - p.LakeBonus, Goal = pt.O2, JoinAt = -1 });
                }
            }

            U.StableSort(T, (u, v) => U.Cmp(u.Est - v.Est));
            var take = Math.Min(T.Count, p.RouteTries);
            for (var ti = 0; ti < take; ti++)
            {
                var t = T[ti];
                var goal = t.Goal;
                var bse = new List<int> { goal };
                for (var x = goal; x != src;)
                {
                    x = main.From[x];
                    bse.Add(x);
                }

                bse.Reverse();
                if (t.Kind == 2 && bse.Contains(t.Pt!.O))
                {
                    continue;
                }

                // bends: straight runs of the shortest path are bent sideways, keeping both ends
                var markedO = false;
                if (t.Kind == 2 && !closedArr[t.Pt!.O])
                {
                    closedArr[t.Pt.O] = true;
                    markedO = true;
                }

                var path = MeanderPath(bse, ownLake);
                if (markedO)
                {
                    closedArr[t.Pt!.O] = false;
                }

                if (t.Kind == 0)
                {
                    var g = NewGroup();
                    t.O!.Group = g;
                    groupSprings[g] = k;
                    var pc = new List<int>(path) { t.O.C };
                    CommitPath(pc, g);
                    rnArr[t.O.C] = -1;
                    noJoin[t.O.C] = true;
                    noJoin[t.O.A] = true;
                    mouths.Add(t.O.C);
                    foreach (var x in pc)
                    {
                        flArr[x] += k;
                    }

                    return t;
                }

                if (t.Kind == 1)
                {
                    var g = Root(tileGroup[t.R]);
                    CommitPath(path, g);
                    rnArr[path[^1]] = t.R;
                    inflows[t.R]++;
                    groupSprings[g] += k;
                    if (groupLake.TryGetValue(g, out var gl) && !lakeDone[gl])
                    {
                        lakeSprings[gl] += k; // joined a river that still ends in an unrouted lake
                    }

                    foreach (var x in path)
                    {
                        flArr[x] += k;
                    }

                    AddFlow(t.R, k);
                    return t;
                }

                // lake inlet: path ... o2, then o, the creek inward, the lake tile
                var pt2 = t.Pt!;
                var taken = new List<int>(path) { pt2.O };
                taken.AddRange(pt2.Creek);
                if (!WayOut(pt2, taken))
                {
                    continue;
                }

                // the creek's moss padding must not cover a tile of the path leading to it
                var padAdd = PadCheck(pt2);
                if (padAdd != null && padAdd.Any(x => path.Contains(x)))
                {
                    continue;
                }

                if (padAdd != null)
                {
                    ApplyPad(padAdd);
                }
                pt2.Used = true;
                var gg = lakeGroup[pt2.Lake];
                var inward = new List<int>(pt2.Creek);
                inward.Reverse();
                var full = new List<int>(path) { pt2.O };
                full.AddRange(inward);
                CommitPath(full, gg);
                rnArr[pt2.Creek[0]] = pt2.Lt;
                foreach (var x in full)
                {
                    noJoin[x] = true;
                }

                foreach (var x in pt2.Creek)
                {
                    noJoin[x] = true;
                }

                noJoin[pt2.O2] = true;
                foreach (var x in full)
                {
                    flArr[x] += k;
                }

                lakeIn[pt2.Lake].Add(pt2.Lt);
                lakeSprings[pt2.Lake] += k;
                groupSprings[gg] += k;
                creekEntries.Add((pt2.O, pt2.O2));
                creeks.Add(new V3Creek { Tiles = pt2.Creek, D = pt2.D, Lt = pt2.Lt, O = pt2.O, Inlet = true });

                // hold this lake's outlet from now on: the free port lowest on the sea cost
                if (lakeOut[pt2.Lake] == null)
                {
                    var outs = new List<V3Port>();
                    foreach (var q in ports[pt2.Lake])
                    {
                        if (q.Used || !double.IsFinite(dist[q.O2]))
                        {
                            continue;
                        }

                        var rs = false;
                        foreach (var x in q.Creek)
                        {
                            if (reserved[x] >= 0)
                            {
                                rs = true;
                            }
                        }

                        if (reserved[q.O] >= 0 || reserved[q.O2] >= 0)
                        {
                            rs = true;
                        }

                        if (rs)
                        {
                            continue;
                        }

                        if (!PadPort(q, true))
                        {
                            continue;
                        }

                        outs.Add(q);
                    }

                    U.StableSort(outs, (u, v) => U.Cmp(dist[u.O2] - dist[v.O2]));
                    if (outs.Count > 0)
                    {
                        var q = outs[0];
                        lakeOut[pt2.Lake] = q;
                        foreach (var x in q.Creek)
                        {
                            reserved[x] = pt2.Lake;
                        }

                        reserved[q.O] = pt2.Lake;
                        reserved[q.O2] = pt2.Lake;
                        foreach (var c in new[] { q.O, q.O2 })
                        {
                            for (var e = 0; e < 6; e++)
                            {
                                var x = Nb(c, e);
                                if (x >= 0 && !bog.Has(x))
                                {
                                    reserved[x] = pt2.Lake;
                                }
                            }
                        }

                        foreach (var c in q.Creek)
                        {
                            for (var e = 0; e < 6; e++)
                            {
                                var x = Nb(c, e);
                                if (x >= 0 && !bog.Has(x) && x != q.O)
                                {
                                    reserved[x] = pt2.Lake; // its moss padding
                                }
                            }
                        }
                    }
                }

                return t;
            }

            return null;
        }

        // ---- nodes upstream first
        var lakeDist = new double[lakes.Count];
        for (var L = 0; L < lakes.Count; L++)
        {
            var m = inf;
            foreach (var pt in ports[L])
            {
                m = Math.Min(m, dist[pt.O2]);
            }

            lakeDist[L] = m;
        }

        var nodes = new List<(bool isSpring, int i, double d)>();
        foreach (var s in springs)
        {
            var e = slotEdge[s] >= 0 ? Nb(s, slotEdge[s]) : -1;
            var d = e >= 0 ? dist[e] + 1 : dist[s];
            if (double.IsFinite(d) || isl.Terrain[s] == Terrain.Mountain)
            {
                nodes.Add((true, s, d));
            }
        }

        for (var L = 0; L < lakes.Count; L++)
        {
            nodes.Add((false, L, lakeDist[L]));
        }

        U.StableSort(nodes, (u, v) =>
        {
            var diff = (double.IsFinite(v.d) ? v.d : -1) - (double.IsFinite(u.d) ? u.d : -1);
            return diff != 0 && !double.IsNaN(diff) ? U.Cmp(diff) : u.i.CompareTo(v.i);
        });

        foreach (var node in nodes)
        {
            if (node.isSpring)
            {
                var s = node.i;
                if (occupied.Has(s) || BesideRiver(s))
                {
                    continue;
                }

                var t = RouteAny(s, 1, [], -1);
                if (t == null)
                {
                    continue;
                }

                starts.Add(s);
                noJoin[s] = true;
                if (t.Kind == 2 && U.Hash2(isl.Q[s], isl.R[s], isl.Seed + 131) < p.SinkChance && lakeIn[t.Pt!.Lake].Count == 1)
                {
                    lakeSink[t.Pt.Lake] = true;
                }

                continue;
            }

            var Lk = node.i;
            lakeDone[Lk] = true;
            var l = lakes[Lk];
            var hasIn = lakeIn[Lk].Count > 0;
            if (lakeSink[Lk])
            {
                l.Role = V3LakeRole.Sink;
                foreach (var lt in lakeIn[Lk])
                {
                    rnArr[lt] = -1;
                }

                continue;
            }

            var at = l.Anchor;
            var spawn = !hasIn && U.Hash2(isl.Q[at], isl.R[at], isl.Seed + 137) < p.SpawnChance;
            if (!hasIn && !spawn)
            {
                l.Role = V3LakeRole.Still;
                continue;
            }

            var kk = hasIn ? lakeSprings[Lk] : 1;

            // the outlet: the free port lowest on the sea cost, then its creek outward and o, o2
            for (var x = 0; x < n; x++)
            {
                if (reserved[x] == Lk)
                {
                    reserved[x] = -1;
                }
            }

            var outs2 = new List<V3Port>();
            foreach (var pt in ports[Lk])
            {
                if (!pt.Used && double.IsFinite(dist[pt.O2]))
                {
                    outs2.Add(pt);
                }
            }

            U.StableSort(outs2, (u, v) =>
            {
                var a = (u == lakeOut[Lk] ? -1 : 0) - (v == lakeOut[Lk] ? -1 : 0);
                if (a != 0)
                {
                    return a;
                }

                return U.Cmp(dist[u.O2] - dist[v.O2]);
            });
            var done = false;
            foreach (var pt in outs2)
            {
                var pad = PadCheck(pt);
                if (pad == null)
                {
                    continue;
                }

                var lo = pt.Lt;
                var prefix = new List<int> { lo };
                prefix.AddRange(pt.Creek);
                prefix.Add(pt.O);

                // reserve the creek while routing on from o2
                foreach (var x in prefix)
                {
                    OccAdd(x);
                }

                // the creek's moss padding is closed to the path on from o2 too, so it never covers that path
                var closedList = new List<int>(prefix);
                closedList.AddRange(pad);
                var t = RouteAny(pt.O2, kk, closedList, Lk);
                foreach (var x in prefix)
                {
                    OccDel(x);
                }

                if (t == null)
                {
                    continue;
                }

                ApplyPad(pad);
                pt.Used = true;

                // the lake: every inlet's lake tile leads to the outlet's lake tile
                var g = lakeGroup[Lk];
                var tg = t.Kind == 0 ? t.O!.Group : t.Kind == 1 ? Root(tileGroup[t.R]) : lakeGroup[t.Pt!.Lake];
                parent[g] = tg; // RouteSource already added the lake's k to the target
                var cp = new List<int>(prefix) { pt.O2 };
                CommitPath(cp, g);
                rnArr[pt.O] = pt.O2;
                foreach (var lt in lakeIn[Lk])
                {
                    if (lt != lo)
                    {
                        rnArr[lt] = lo;
                    }
                }

                foreach (var x in prefix)
                {
                    flArr[x] += kk;
                }

                foreach (var x in prefix)
                {
                    noJoin[x] = true;
                }

                noJoin[pt.O2] = true;
                creeks.Add(new V3Creek { Tiles = pt.Creek, D = pt.D, Lt = lo, O = pt.O, Inlet = false });
                l.Role = hasIn ? V3LakeRole.River : V3LakeRole.Spawn;
                if (!hasIn)
                {
                    starts.Add(lo);
                    spawnStarts.Add(lo);
                }

                done = true;
                break;
            }

            if (!done)
            {
                l.Role = hasIn ? V3LakeRole.Sink : V3LakeRole.Still;
                foreach (var lt in lakeIn[Lk])
                {
                    rnArr[lt] = -1;
                }
            }
        }

        // ---- width: a stream that reaches a creek widens on the Straight tile o just before it; everything from there on is river. A
        // lake's outlet is river width from the lake on (a creek has a river's profile), also where the lake spawns the river
        var widen = new List<int>();
        var shArr = (int[])flArr.Clone();
        void WideFrom(int t)
        {
            for (var guard = 0; guard < n && t >= 0; guard++)
            {
                shArr[t] = Math.Max(2, shArr[t]);
                t = rnArr[t] == None ? -1 : rnArr[t];
            }
        }

        foreach (var e in creekEntries)
        {
            if (flArr[e.o2] < 2)
            {
                widen.Add(e.o);
            }

            WideFrom(e.o);
        }

        foreach (var lo in spawnStarts)
        {
            WideFrom(lo);
        }

        return new V3RiversOut { RiverNext = rnArr, Flow = shArr, Starts = starts, Mouths = mouths, Widen = widen, Creeks = creeks, CapLifts = capLifts, Bog = bog };
    }
}
