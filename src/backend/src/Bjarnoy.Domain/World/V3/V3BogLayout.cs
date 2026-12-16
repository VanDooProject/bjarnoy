namespace Bjarnoy.Domain.World.V3;

/// <summary>
/// The bog layout of a V3 island (lakes, shores and moss) and its spring choice. Array-based, and bit-exact with the frontend's
/// <c>placeBogCells</c> / <c>peakSprings</c> (<c>v3Island.ts</c>): the same hash and noise calls in the same order.
/// </summary>
internal static class V3BogLayout
{
    /// <summary>Distance of every tile to the beach: 0 on sand or a coastal tile, BFS over the island.</summary>
    public static int[] BeachDistance(V3Island isl)
    {
        var n = isl.N;
        var dist = new int[n];
        Array.Fill(dist, -1);
        var queue = new List<int>();
        for (var i = 0; i < n; i++)
        {
            if (isl.Terrain[i] == Terrain.Sand || isl.Coastal[i] != 0)
            {
                dist[i] = 0;
                queue.Add(i);
            }
        }

        for (var h = 0; h < queue.Count; h++)
        {
            var i = queue[h];
            for (var d = 0; d < 6; d++)
            {
                var j = isl.Nb[(i * 6) + d];
                if (j >= 0 && dist[j] < 0)
                {
                    dist[j] = dist[i] + 1;
                    queue.Add(j);
                }
            }
        }

        return dist;
    }

    private static List<int> GrowLake(V3Island isl, int anchor, int size, Func<int, bool> fits, int seed, Stamp lakeSt, Stamp ringSt)
    {
        var lake = new List<int>(size + 4);
        lakeSt.Clear();
        lake.Add(anchor);
        lakeSt.Add(anchor);
        for (var step = 0; lake.Count < size && step < size * 4; step++)
        {
            var best = -1;
            var bestV = double.PositiveInfinity;
            for (var li = 0; li < lake.Count; li++)
            {
                var t = lake[li];
                for (var d = 0; d < 6; d++)
                {
                    var j = isl.Nb[(t * 6) + d];
                    if (j < 0 || lakeSt.Has(j) || !fits(j))
                    {
                        continue;
                    }

                    var v = U.Hash2(isl.Q[j] + step, isl.R[j], seed);
                    if (v < bestV)
                    {
                        bestV = v;
                        best = j;
                    }
                }
            }

            if (best < 0)
            {
                break;
            }

            lake.Add(best);
            lakeSt.Add(best);
        }

        var ring = new List<int>(32);
        for (var pass = 0; pass < 6; pass++)
        {
            var changed = false;
            ringSt.Clear();
            ring.Clear();
            for (var li = 0; li < lake.Count; li++)
            {
                var t = lake[li];
                for (var d = 0; d < 6; d++)
                {
                    var j = isl.Nb[(t * 6) + d];
                    if (j >= 0 && !lakeSt.Has(j) && ringSt.Add(j))
                    {
                        ring.Add(j);
                    }
                }
            }

            foreach (var j in ring)
            {
                var mask = 0;
                for (var d = 0; d < 6; d++)
                {
                    if (lakeSt.Has(isl.Nb[(j * 6) + d]))
                    {
                        mask |= 1 << d;
                    }
                }

                int count = 0, runs = 0;
                for (var d = 0; d < 6; d++)
                {
                    if ((mask & (1 << d)) != 0)
                    {
                        count++;
                    }

                    if ((mask & (1 << d)) != 0 && (mask & (1 << ((d + 5) % 6))) == 0)
                    {
                        runs++;
                    }
                }

                if (count >= 4 || runs > 1)
                {
                    if (lakeSt.Add(j))
                    {
                        lake.Add(j);
                    }

                    changed = true;
                }
            }

            if (!changed)
            {
                break;
            }
        }

        return lake;
    }

    /// <summary>
    /// The bogs of one island: sites placed farthest-point over the ground that can carry one (grass or forest, <c>BogBeachMin</c> from
    /// the beach), each a grown lake, its shore, one ring of moss and moss grown outward in a lobe along the site's own axis.
    /// </summary>
    public static (OMap<byte> Bog, List<V3Lake> Lakes) PlaceBogCells(V3Island isl, int[] beach, V3Params p)
    {
        var n = isl.N;
        var bog = new OMap<byte>(n);
        var lakes = new List<V3Lake>();
        var fitsArr = new bool[n];
        for (var i = 0; i < n; i++)
        {
            fitsArr[i] = (isl.Terrain[i] == Terrain.Grass || isl.Terrain[i] == Terrain.Forest) && beach[i] >= p.BogBeachMin;
        }

        bool Fits(int i) => i >= 0 && fitsArr[i];
        bool Clear(int i)
        {
            var g = p.BogGap;
            int iq = isl.Q[i], ir = isl.R[i];
            for (var q = -g; q <= g; q++)
            {
                for (var r = Math.Max(-g, -q - g); r <= Math.Min(g, -q + g); r++)
                {
                    var j = isl.At(iq + q, ir + r);
                    if (j >= 0 && bog.Has(j))
                    {
                        return false;
                    }
                }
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
            if (!Free(anchor))
            {
                return false;
            }

            int aq = isl.Q[anchor], ar = isl.R[anchor];
            var drawn = 3 + (int)Math.Floor(U.Hash2(aq, ar, isl.Seed + 711) * (p.LakeMax - 2));
            for (var size = drawn; size >= 3; size -= 2)
            {
                var lake = GrowLake(isl, anchor, size, freeF, isl.Seed + 713 + salt, lakeSt, ringSt);

                // lakeSt now holds exactly the membership of `lake`
                needSt.Clear();
                needList.Clear();
                var ok = true;
                foreach (var i in lake)
                {
                    if (!Free(i))
                    {
                        ok = false;
                        break;
                    }
                }

                foreach (var i in lake)
                {
                    if (!ok)
                    {
                        break;
                    }

                    int iq = isl.Q[i], ir = isl.R[i];
                    for (var q = -2; q <= 2 && ok; q++)
                    {
                        for (var r = Math.Max(-2, -q - 2); r <= Math.Min(2, -q + 2); r++)
                        {
                            var j = isl.At(iq + q, ir + r);
                            if (!Free(j) || isl.Terrain[j] == Terrain.Mountain)
                            {
                                ok = false;
                                break;
                            }

                            if (needSt.Add(j))
                            {
                                needList.Add(j);
                            }
                        }
                    }
                }

                if (!ok)
                {
                    continue;
                }

                var beforeCount = bog.Keys.Count;
                foreach (var j in needList)
                {
                    if (lakeSt.Has(j))
                    {
                        bog.Set(j, (byte)V3BogKind.Lake);
                    }
                    else
                    {
                        var adj = false;
                        for (var d = 0; d < 6; d++)
                        {
                            if (lakeSt.Has(isl.Nb[(j * 6) + d]))
                            {
                                adj = true;
                            }
                        }

                        bog.Set(j, (byte)(adj ? V3BogKind.Shore : V3BogKind.Moss));
                    }
                }

                lakes.Add(new V3Lake { Anchor = anchor, Tiles = lake, Role = V3LakeRole.Still });

                // moss: grown outward from the shore over fitting ground, each tile costing 1 plus smooth noise, up to a reach drawn
                // per site; each bog leans along its own axis, so the moss runs out in a lobe, not a ring
                var reach = p.MossRadius * (0.8 + (1.2 * U.Hash2(aq + 5, ar - 3, isl.Seed + 723)));
                var axis = (int)Math.Floor(U.Hash2(aq - 7, ar + 11, isl.Seed + 727) * 3);
                bool NearOld(int j)
                {
                    var g = p.BogGap;
                    int jq = isl.Q[j], jr = isl.R[j];
                    for (var q = -g; q <= g; q++)
                    {
                        for (var r = Math.Max(-g, -q - g); r <= Math.Min(g, -q + g); r++)
                        {
                            var k = isl.At(jq + q, jr + r);
                            if (k >= 0 && bog.Order(k) is var o && o >= 0 && o < beforeCount)
                            {
                                return true;
                            }
                        }
                    }

                    return false;
                }

                costMark.Clear();
                costKeys.Clear();
                open.Clear();
                foreach (var j in needList)
                {
                    if (!(bog.TryGet(j, out var bk) && bk == (byte)V3BogKind.Lake))
                    {
                        if (costMark.Add(j))
                        {
                            costKeys.Add(j);
                        }

                        costVal[j] = 0;
                        open.Add(j);
                    }
                }

                while (open.Count > 0)
                {
                    // stable insertion sort, descending by cost (the same result as the frontend's stable Array.sort)
                    for (var a = 1; a < open.Count; a++)
                    {
                        var x = open[a];
                        var cx = costVal[x];
                        var b = a - 1;
                        while (b >= 0 && cx > costVal[open[b]])
                        {
                            open[b + 1] = open[b];
                            b--;
                        }

                        open[b + 1] = x;
                    }

                    var i = open[^1];
                    open.RemoveAt(open.Count - 1);
                    var ci = costVal[i];
                    for (var d = 0; d < 6; d++)
                    {
                        var j = isl.Nb[(i * 6) + d];
                        if (j < 0 || !fitsArr[j] || NearOld(j))
                        {
                            continue;
                        }

                        if (!noiseDone[j])
                        {
                            noise[j] = ValueNoise.Sample(isl.Q[j], isl.R[j], isl.Seed + 721, 2.5);
                            noiseDone[j] = true;
                        }

                        var nv = noise[j];
                        var across = d % 3 == axis ? 0 : 1.2;
                        var nc = ci + 0.6 + across + (5 * (nv * nv));
                        if (nc > reach || nc >= (costMark.Has(j) ? costVal[j] : double.PositiveInfinity))
                        {
                            continue;
                        }

                        if (costMark.Add(j))
                        {
                            costKeys.Add(j);
                        }

                        costVal[j] = nc;
                        open.Add(j);
                    }
                }

                foreach (var j in costKeys)
                {
                    if (!bog.Has(j))
                    {
                        bog.Set(j, (byte)V3BogKind.Moss);
                    }
                }

                return true;
            }

            return false;
        }

        // farthest-point over the ground that can carry a bog: the next bog goes where the island is farthest from every bog so far,
        // until no spot is CellSpacing away from one
        var ground = new List<int>();
        for (var i = 0; i < n; i++)
        {
            if (Fits(i))
            {
                ground.Add(i);
            }
        }

        var near = new double[n];
        Array.Fill(near, double.PositiveInfinity);
        var dead = new bool[n];
        var bq = new int[n];

        void MarkFrom()
        {
            Array.Fill(near, double.PositiveInfinity);
            var qn = 0;
            foreach (var j in bog.Keys)
            {
                near[j] = 0;
                bq[qn++] = j;
            }

            for (var h = 0; h < qn; h++)
            {
                var i = bq[h];
                if (near[i] >= p.CellSpacing)
                {
                    continue;
                }

                for (var d = 0; d < 6; d++)
                {
                    var j = isl.Nb[(i * 6) + d];
                    if (j >= 0 && near[j] == double.PositiveInfinity)
                    {
                        near[j] = near[i] + 1;
                        bq[qn++] = j;
                    }
                }
            }
        }

        for (var guard = 0; guard < 400; guard++)
        {
            var best = -1;
            foreach (var c in ground)
            {
                if (dead[c] || bog.Has(c))
                {
                    continue;
                }

                if (best < 0 || near[c] > near[best] || (near[c] == near[best] && beach[c] > beach[best]))
                {
                    best = c;
                }
            }

            if (best < 0 || near[best] < p.CellSpacing)
            {
                break;
            }

            dead[best] = true;
            if (PlaceAt(best, guard))
            {
                MarkFrom();
            }
        }

        return (bog, lakes);
    }

    /// <summary>
    /// Springs on the peak plan's spring slots: only a slot has spring art. A slot qualifies when the tile past its outflow edge is open
    /// land (not sea, coast, sand, mountain or bog). The most inland first, then farthest-point with the spacing, up to <paramref name="planned"/>.
    /// </summary>
    public static List<int> PeakSprings(V3Island isl, int[] beach, OMap<byte> bog, int planned, V3Params p)
    {
        var ok = new List<V3SpringSlot>();
        foreach (var s in isl.SpringSlots)
        {
            var e = isl.Nb[(s.Tile * 6) + s.Edge];
            if (e >= 0 && isl.Coastal[e] == 0 && !bog.Has(e) && !bog.Has(s.Tile)
                && isl.Terrain[e] != Terrain.Mountain && isl.Terrain[e] != Terrain.Sand)
            {
                ok.Add(s);
            }
        }

        var chosen = new List<int>();
        var near = new double[ok.Count];
        Array.Fill(near, double.PositiveInfinity);
        while (chosen.Count < planned)
        {
            var best = -1;
            for (var k = 0; k < ok.Count; k++)
            {
                if (chosen.Contains(ok[k].Tile))
                {
                    continue;
                }

                var b = beach[ok[k].Tile];
                if (best < 0
                    || (chosen.Count == 0
                        ? b > beach[ok[best].Tile]
                        : near[k] > near[best] || (near[k] == near[best] && b > beach[ok[best].Tile])))
                {
                    best = k;
                }
            }

            if (best < 0 || (chosen.Count > 0 && near[best] < p.SpringSpacing))
            {
                break;
            }

            chosen.Add(ok[best].Tile);
            for (var k = 0; k < ok.Count; k++)
            {
                near[k] = Math.Min(near[k], isl.Coord(ok[k].Tile).DistanceTo(isl.Coord(ok[best].Tile)));
            }
        }

        return chosen;
    }
}
