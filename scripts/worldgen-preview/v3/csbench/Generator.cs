using Bjarnoy.Domain.World;
namespace CsBench;

public sealed class V3Params
{
    public int CellSpacing = 10, CellTries = 16, MossRadius = 3, BogGap = 2, LakeMax = 6;
    public bool Spread = true, MossPatchFallback = false;
    public double JoinBonus = 4, LakeBonus = 8, MouthPenalty = 10, MouthSpacing = 6;
    public int DeltaCap = 4, RouteTries = 6, RouteBudget = 20000;
    public double BogEdgeCost = 6, RiverGapCost = 3, ExploreCost = 100;
    public int MeanderPasses = 2, MeanderRun = 2, MeanderGap = 1;
    public double MeanderBig = 0.5;
    public int BogBeachMin = 3;
    public double ShoreCost = 12, MountainCost = 8;
    public double DryPull = 150, SpawnChance = 0.1, SinkChance = 0.05;
    public int TilesPerSpring = 170, MaxSprings = 48;
    public double SpringSpacing = 6;
}

public enum Role { River, Still, Spawn, Sink }
public sealed class V3Lake { public int Anchor; public List<int> Tiles; public Role Role; }

public sealed class IslandInput
{
    public int[] Q, R;
    public Terrain[] Terrain;
    public int[] Nb;
    public byte[] Coastal;
    public int Seed;
    public int N => Q.Length;
    public int MinQ, MinR, W, H;
    public int[] Grid;
    public int At(int q, int r)
    {
        int x = q - MinQ, y = r - MinR;
        if ((uint)x >= (uint)W || (uint)y >= (uint)H) return -1;
        return Grid[y * W + x];
    }
}

public sealed class Result
{
    public Dictionary<int, int> RiverNext;
    public List<int> Starts;
    public Dictionary<int, int> Flow;
    public OMap<byte> Bog; // 0 moss 1 lake 2 shore
    public List<V3Lake> Lakes;
    public List<int> Mouths;
}

public static class Prof
{
    public static readonly Dictionary<string,double> T = new();
    public static bool On = Environment.GetEnvironmentVariable("PROF") == "1";
    public static long Start() => On ? System.Diagnostics.Stopwatch.GetTimestamp() : 0;
    public static void End(string k, long t0) { if (!On) return; double ms = System.Diagnostics.Stopwatch.GetElapsedTime(t0).TotalMilliseconds; T[k] = T.GetValueOrDefault(k) + ms; }
}

public static class Gen
{
    public static readonly int[][] DIRS = { new[] { 1, 0 }, new[] { 1, -1 }, new[] { 0, -1 }, new[] { -1, 0 }, new[] { -1, 1 }, new[] { 0, 1 } };
    static long Key(int q, int r) => ((long)q << 32) ^ (uint)r;

    public static IslandInput BuildIsland(List<(int q, int r)> tiles, Func<int, int, Terrain> terrainOf, int seed)
    {
        int n = tiles.Count;
        var index = new Dictionary<long, int>();
        for (int i = 0; i < n; i++) index[Key(tiles[i].q, tiles[i].r)] = i;
        var isl = new IslandInput { Q = new int[n], R = new int[n], Terrain = new Terrain[n], Nb = new int[n * 6], Coastal = new byte[n], Seed = seed };
        Array.Fill(isl.Nb, -1);
        for (int i = 0; i < n; i++)
        {
            isl.Q[i] = tiles[i].q; isl.R[i] = tiles[i].r;
            isl.Terrain[i] = terrainOf(tiles[i].q, tiles[i].r);
        }
        for (int i = 0; i < n; i++)
            for (int d = 0; d < 6; d++)
            {
                if (index.TryGetValue(Key(tiles[i].q + DIRS[d][0], tiles[i].r + DIRS[d][1]), out var j)) isl.Nb[i * 6 + d] = j;
                else isl.Coastal[i] = 1;
            }
        int minQ = int.MaxValue, maxQ = int.MinValue, minR = int.MaxValue, maxR = int.MinValue;
        for (int i = 0; i < n; i++)
        {
            minQ = Math.Min(minQ, isl.Q[i]); maxQ = Math.Max(maxQ, isl.Q[i]);
            minR = Math.Min(minR, isl.R[i]); maxR = Math.Max(maxR, isl.R[i]);
        }
        isl.MinQ = minQ; isl.MinR = minR; isl.W = maxQ - minQ + 1; isl.H = maxR - minR + 1;
        isl.Grid = new int[isl.W * isl.H];
        Array.Fill(isl.Grid, -1);
        for (int i = 0; i < n; i++) isl.Grid[(isl.R[i] - minR) * isl.W + (isl.Q[i] - minQ)] = i;
        return isl;
    }

    public static double HexDist(IslandInput isl, int a, int b)
    {
        int dq = isl.Q[a] - isl.Q[b], dr = isl.R[a] - isl.R[b];
        return (Math.Abs(dq) + Math.Abs(dr) + Math.Abs(dq + dr)) / 2.0;
    }
    static double HexDistQR(int aq, int ar, int bq, int br)
    {
        int dq = aq - bq, dr = ar - br;
        return (Math.Abs(dq) + Math.Abs(dr) + Math.Abs(dq + dr)) / 2.0;
    }

    public static int[] BeachDistance(IslandInput isl)
    {
        int n = isl.N;
        var dist = new int[n];
        Array.Fill(dist, -1);
        var queue = new List<int>();
        for (int i = 0; i < n; i++)
            if (isl.Terrain[i] == Terrain.Sand || isl.Coastal[i] != 0) { dist[i] = 0; queue.Add(i); }
        for (int h = 0; h < queue.Count; h++)
        {
            int i = queue[h];
            for (int d = 0; d < 6; d++)
            {
                int j = isl.Nb[i * 6 + d];
                if (j >= 0 && dist[j] < 0) { dist[j] = dist[i] + 1; queue.Add(j); }
            }
        }
        return dist;
    }

    static readonly int[][][] LAKE_SHAPES = { };

    static (int, int) CellOf(IslandInput isl, int q, int r, int S, int ox, int oy)
    {
        double fa = (double)(q - ox) / S;
        double fb = (double)(r - oy) / S;
        (int, int) best = (0, 0);
        double bestD = double.PositiveInfinity;
        foreach (double a in new[] { Math.Floor(fa), Math.Ceiling(fa) })
            foreach (double b in new[] { Math.Floor(fb), Math.Ceiling(fb) })
            {
                double d = HexDistQR(q, r, (int)a * S + ox, (int)b * S + oy);
                if (d < bestD) { bestD = d; best = ((int)a, (int)b); }
            }
        return best;
    }

    static List<int> GrowLake(IslandInput isl, int anchor, int size, Func<int, bool> fits, int seed, Stamp lakeSt, Stamp ringSt)
    {
        var lake = new List<int>(size + 4);
        lakeSt.Clear();
        lake.Add(anchor); lakeSt.Add(anchor);
        for (int step = 0; lake.Count < size && step < size * 4; step++)
        {
            int best = -1; double bestV = double.PositiveInfinity;
            for (int li = 0; li < lake.Count; li++)
            {
                int t = lake[li];
                for (int d = 0; d < 6; d++)
                {
                    int j = isl.Nb[t * 6 + d];
                    if (j < 0 || lakeSt.Has(j) || !fits(j)) continue;
                    double v = U.Hash2(isl.Q[j] + step, isl.R[j], seed);
                    if (v < bestV) { bestV = v; best = j; }
                }
            }
            if (best < 0) break;
            lake.Add(best); lakeSt.Add(best);
        }
        var ring = new List<int>(32);
        for (int pass = 0; pass < 6; pass++)
        {
            bool changed = false;
            ringSt.Clear(); ring.Clear();
            for (int li = 0; li < lake.Count; li++)
            {
                int t = lake[li];
                for (int d = 0; d < 6; d++) { int j = isl.Nb[t * 6 + d]; if (j >= 0 && !lakeSt.Has(j) && ringSt.Add(j)) ring.Add(j); }
            }
            foreach (int j in ring)
            {
                int mask = 0;
                for (int d = 0; d < 6; d++) if (lakeSt.Has(isl.Nb[j * 6 + d])) mask |= 1 << d;
                int count = 0, runs = 0;
                for (int d = 0; d < 6; d++)
                {
                    if ((mask & (1 << d)) != 0) count++;
                    if ((mask & (1 << d)) != 0 && (mask & (1 << ((d + 5) % 6))) == 0) runs++;
                }
                if (count >= 4 || runs > 1) { if (lakeSt.Add(j)) lake.Add(j); changed = true; }
            }
            if (!changed) break;
        }
        return lake;
    }

    public static (OMap<byte> bog, List<V3Lake> lakes, int mossPatches) PlaceBogCells(IslandInput isl, int[] beach, V3Params p)
    {
        int n = isl.N;
        int At(int q, int r) => isl.At(q, r);
        var bog = new OMap<byte>(n);
        var lakes = new List<V3Lake>();
        int mossPatches = 0;
        var fitsArr = new bool[n];
        for (int i = 0; i < n; i++)
            fitsArr[i] = (isl.Terrain[i] == Terrain.Grass || isl.Terrain[i] == Terrain.Forest) && beach[i] >= p.BogBeachMin;
        bool Fits(int i) => i >= 0 && fitsArr[i];
        bool Clear(int i)
        {
            if (p.BogGap <= 0) return true;
            int g = p.BogGap;
            int iq = isl.Q[i], ir = isl.R[i];
            for (int q = -g; q <= g; q++)
                for (int r = Math.Max(-g, -q - g); r <= Math.Min(g, -q + g); r++)
                {
                    int j = isl.At(iq + q, ir + r);
                    if (j >= 0 && bog.Has(j)) return false;
                }
            return true;
        }
        bool Free(int i) => Fits(i) && Clear(i);

        var lakeSt = new Stamp(n);
        var ringSt = new Stamp(n);
        var needSt = new Stamp(n);
        var costMark = new Stamp(n);
        var costVal = new double[n];
        var noise = new double[n];
        var noiseDone = new bool[n];
        var needList = new List<int>(64);
        var costKeys = new List<int>(64);
        var open = new List<int>(64);
        Func<int, bool> freeF = Free;

        bool PlaceAt(int anchor, int salt)
        {
            if (!Free(anchor)) return false;
            int aq = isl.Q[anchor], ar = isl.R[anchor];
            int drawn = 3 + (int)Math.Floor(U.Hash2(aq, ar, isl.Seed + 711) * (p.LakeMax - 2));
            for (int size = drawn; size >= 3; size -= 2)
            {
                var lake = GrowLake(isl, anchor, size, freeF, isl.Seed + 713 + salt, lakeSt, ringSt);
                // lakeSt now holds exactly the membership of `lake`
                needSt.Clear(); needList.Clear();
                bool ok = true;
                foreach (int i in lake) if (!Free(i)) { ok = false; break; }
                foreach (int i in lake)
                {
                    if (!ok) break;
                    int iq = isl.Q[i], ir = isl.R[i];
                    for (int q = -2; q <= 2 && ok; q++)
                        for (int r = Math.Max(-2, -q - 2); r <= Math.Min(2, -q + 2); r++)
                        {
                            int j = At(iq + q, ir + r);
                            if (!Free(j) || isl.Terrain[j] == Terrain.Mountain) { ok = false; break; }
                            if (needSt.Add(j)) needList.Add(j);
                        }
                }
                if (!ok) continue;
                int beforeCount = bog.Keys.Count;
                bool haveBefore = p.BogGap > 0;
                foreach (int j in needList)
                {
                    if (lakeSt.Has(j)) bog.Set(j, 1);
                    else
                    {
                        bool adj = false;
                        for (int d = 0; d < 6; d++) if (lakeSt.Has(isl.Nb[j * 6 + d])) adj = true;
                        bog.Set(j, (byte)(adj ? 2 : 0));
                    }
                }
                lakes.Add(new V3Lake { Anchor = anchor, Tiles = lake, Role = Role.Still });
                double reach = p.MossRadius * (0.8 + 1.2 * U.Hash2(aq + 5, ar - 3, isl.Seed + 723));
                int axis = (int)Math.Floor(U.Hash2(aq - 7, ar + 11, isl.Seed + 727) * 3);
                bool NearOld(int j)
                {
                    if (!haveBefore) return false;
                    int g = p.BogGap;
                    int jq = isl.Q[j], jr = isl.R[j];
                    for (int q = -g; q <= g; q++)
                        for (int r = Math.Max(-g, -q - g); r <= Math.Min(g, -q + g); r++)
                        {
                            int k = isl.At(jq + q, jr + r);
                            if (k >= 0 && bog.Order(k) is int o && o >= 0 && o < beforeCount) return true;
                        }
                    return false;
                }
                costMark.Clear(); costKeys.Clear(); open.Clear();
                foreach (int j in needList)
                    if (!(bog.TryGet(j, out var bk) && bk == 1)) { if (costMark.Add(j)) costKeys.Add(j); costVal[j] = 0; open.Add(j); }
                while (open.Count > 0)
                {
                    // stable insertion sort, descending by cost (identical result to any stable sort)
                    for (int a = 1; a < open.Count; a++)
                    {
                        int x = open[a]; double cx = costVal[x]; int b = a - 1;
                        while (b >= 0 && cx > costVal[open[b]]) { open[b + 1] = open[b]; b--; }
                        open[b + 1] = x;
                    }
                    int i = open[^1]; open.RemoveAt(open.Count - 1);
                    double ci = costVal[i];
                    for (int d = 0; d < 6; d++)
                    {
                        int j = isl.Nb[i * 6 + d];
                        if (j < 0 || !fitsArr[j] || NearOld(j)) continue;
                        if (!noiseDone[j]) { noise[j] = ValueNoise.Sample(isl.Q[j], isl.R[j], isl.Seed + 721, 2.5); noiseDone[j] = true; }
                        double nv = noise[j];
                        double across = d % 3 == axis ? 0 : 1.2;
                        double nc = ci + 0.6 + across + 5 * (nv * nv);
                        if (nc > reach || nc >= (costMark.Has(j) ? costVal[j] : double.PositiveInfinity)) continue;
                        if (costMark.Add(j)) costKeys.Add(j);
                        costVal[j] = nc;
                        open.Add(j);
                    }
                }
                foreach (int j in costKeys) if (!bog.Has(j)) bog.Set(j, 0);
                return true;
            }
            return false;
        }
        bool MossPatchAt(int anchor)
        {
            int mq = isl.Q[anchor], mr = isl.R[anchor];
            var disc = new List<int>();
            for (int q = -2; q <= 2; q++)
                for (int r = Math.Max(-2, -q - 2); r <= Math.Min(2, -q + 2); r++)
                {
                    int j = At(mq + q, mr + r);
                    if (!Free(j)) return false;
                    disc.Add(j);
                }
            foreach (int j in disc) bog.Set(j, 0);
            mossPatches++;
            return true;
        }

        if (p.Spread)
        {
            var ground = new List<int>();
            for (int i = 0; i < isl.N; i++) if (Fits(i)) ground.Add(i);
            var near = new double[isl.N];
            Array.Fill(near, double.PositiveInfinity);
            var dead = new bool[isl.N];
            var bq = new int[isl.N];
            void MarkFrom()
            {
                Array.Fill(near, double.PositiveInfinity);
                int qn = 0;
                foreach (int j in bog.Keys) { near[j] = 0; bq[qn++] = j; }
                for (int h = 0; h < qn; h++)
                {
                    int i = bq[h];
                    if (near[i] >= p.CellSpacing) continue;
                    for (int d = 0; d < 6; d++)
                    {
                        int j = isl.Nb[i * 6 + d];
                        if (j >= 0 && near[j] == double.PositiveInfinity) { near[j] = near[i] + 1; bq[qn++] = j; }
                    }
                }
            }
            for (int guard = 0; guard < 400; guard++)
            {
                int best = -1;
                foreach (int c in ground)
                {
                    if (dead[c] || bog.Has(c)) continue;
                    if (best < 0 || near[c] > near[best] || (near[c] == near[best] && beach[c] > beach[best])) best = c;
                }
                if (best < 0 || near[best] < p.CellSpacing) break;
                dead[best] = true;
                if (PlaceAt(best, guard) || (p.MossPatchFallback && MossPatchAt(best))) MarkFrom();
            }
            return (bog, lakes, mossPatches);
        }

        int S = p.CellSpacing;
        int ox = (int)Math.Floor(U.Hash2(1, 2, isl.Seed + 701) * S);
        int oy = (int)Math.Floor(U.Hash2(3, 4, isl.Seed + 703) * S);
        var cells = new Dictionary<string, (int, int)>();
        for (int i = 0; i < isl.N; i++)
        {
            var c = CellOf(isl, isl.Q[i], isl.R[i], S, ox, oy);
            cells[$"{c.Item1},{c.Item2}"] = c;
        }
        var keys = cells.Keys.ToList();
        keys.Sort(string.CompareOrdinal);
        foreach (var key in keys)
        {
            var (a, b) = cells[key];
            int cq = a * S + ox, cr = b * S + oy;
            int core = Math.Max(1, (int)Math.Floor(S / 2.0) - 3);
            bool placed = false;
            int mossAt = -1;
            for (int k = 0; k < p.CellTries && !placed; k++)
            {
                int jq = (int)U.Round((U.Hash2(a * 31 + k, b, isl.Seed + 707) * 2 - 1) * core);
                int jr = (int)U.Round((U.Hash2(a, b * 37 + k, isl.Seed + 709) * 2 - 1) * core);
                if (HexDistQR(0, 0, jq, jr) > core) continue;
                int anchor = At(cq + jq, cr + jr);
                if (!Free(anchor)) continue;
                if (PlaceAt(anchor, k)) placed = true;
                else if (mossAt < 0) mossAt = anchor;
            }
            if (!placed && mossAt >= 0) MossPatchAt(mossAt);
        }
        return (bog, lakes, mossPatches);
    }

    public static Result GenerateV3(IslandInput isl, V3Params p)
    {
        long t0 = Prof.Start();
        var beach = BeachDistance(isl);
        Prof.End("beach", t0); t0 = Prof.Start();
        var (bog, lakes, mossPatches) = PlaceBogCells(isl, beach, p);
        Prof.End("bog", t0); t0 = Prof.Start();
        int land = 0;
        for (int i = 0; i < isl.N; i++) if (isl.Terrain[i] != Terrain.Sea) land++;
        int planned = Math.Max(1, Math.Min(p.MaxSprings, (int)U.Round((double)land / p.TilesPerSpring)));
        var cand = new List<int>();
        for (int i = 0; i < isl.N; i++)
        {
            if (isl.Terrain[i] != Terrain.Mountain || isl.Coastal[i] != 0 || bog.Has(i)) continue;
            bool mtn = false, open = false;
            for (int d = 0; d < 6; d++)
            {
                int j = isl.Nb[i * 6 + d];
                if (j < 0) continue;
                if (isl.Terrain[j] == Terrain.Mountain) mtn = true; else open = true;
            }
            if (mtn && open) cand.Add(i);
        }
        var springs = new List<int>();
        {
            var near = new double[isl.N];
            Array.Fill(near, double.PositiveInfinity);
            while (springs.Count < planned)
            {
                int best = -1;
                foreach (int c in cand)
                {
                    if (springs.Count == 0 ? (best < 0 || beach[c] > beach[best]) : (best < 0 || near[c] > near[best] || (near[c] == near[best] && beach[c] > beach[best]))) best = c;
                }
                if (best < 0 || (springs.Count > 0 && near[best] < p.SpringSpacing)) break;
                springs.Add(best);
                foreach (int c in cand) near[c] = Math.Min(near[c], HexDist(isl, c, best));
            }
        }
        Prof.End("springs", t0); t0 = Prof.Start();
        var drySpots = new List<int>();
        if (p.DryPull > 0)
        {
            var ground = new List<int>();
            for (int i = 0; i < isl.N; i++)
                if (beach[i] >= 5 && !bog.Has(i) && isl.Terrain[i] != Terrain.Sand && isl.Terrain[i] != Terrain.Mountain) ground.Add(i);
            var near = new double[isl.N];
            Array.Fill(near, double.PositiveInfinity);
            void Mark(int s) { foreach (int c in ground) near[c] = Math.Min(near[c], HexDist(isl, c, s)); }
            foreach (int s in springs) Mark(s);
            for (; ; )
            {
                int best = -1;
                foreach (int c in ground) if (best < 0 || near[c] > near[best]) best = c;
                if (best < 0 || near[best] < p.SpringSpacing * 2) break;
                drySpots.Add(best);
                Mark(best);
            }
        }
        Prof.End("dry", t0); t0 = Prof.Start();
        var g = Rivers.GraphRivers(isl, beach, bog, lakes, springs, p);
        Prof.End("rivers", t0);
        return new Result { RiverNext = g.RiverNext, Starts = g.Starts, Flow = g.Flow, Bog = bog, Lakes = lakes, Mouths = g.Mouths };
    }
}
