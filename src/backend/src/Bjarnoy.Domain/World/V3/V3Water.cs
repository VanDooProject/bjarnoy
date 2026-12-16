using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.World.V3;

/// <summary>What the V3 generator decided, by tile index into the island (kept for tests and the worldgen preview).</summary>
internal sealed record V3Raw(V3Island Island, OMap<byte> Bog, List<V3Lake> Lakes, V3RiversOut Rivers);

/// <summary>
/// One green island's rivers and bogland from the V3 generator, in the tile types the renderers and the API already use.
/// </summary>
/// <param name="Rivers">Every river tile, sorted by (Q, R). Lake outlets and inlets run through bog creek tiles, which are bog tiles, not river tiles.</param>
/// <param name="Bogs">Every bog tile, sorted by (Q, R).</param>
/// <param name="SpringLooks">Every spring tile that starts a river in <paramref name="Rivers"/>, with the plan's spring slot (its look) it sits on.</param>
public sealed record V3WaterResult(
    IReadOnlyList<RiverTile> Rivers,
    IReadOnlyList<BogTile> Bogs,
    IReadOnlyDictionary<HexCoord, PeakSpring> SpringLooks)
{
    internal V3Raw? Raw { get; init; }
}

/// <summary>
/// V3 river and bog generation for one green island (generation version 2): lays out the bogs (<see cref="V3BogLayout"/>), traces the
/// river network through them (<see cref="V3Rivers"/>) and hands the result back as <see cref="RiverTile"/>s and <see cref="BogTile"/>s.
/// Bit-exact twin of <c>generateV3Water</c> in <c>src/frontend/src/lib/map/v3Water.ts</c> (<c>src/shared/v3-water-golden.json</c>).
/// </summary>
public static class V3Water
{
    /// <summary>
    /// Rivers and bogs of one green island: <paramref name="islandTiles"/> are the island's land hexes, <paramref name="terrainOf"/> answers
    /// for them, <paramref name="plan"/> is the island's peak plan (the spring slots and gorges), <paramref name="seed"/> is
    /// <c>worldSeed + islandIndex * 104_729</c>.
    /// </summary>
    public static V3WaterResult Generate(IReadOnlyList<HexCoord> islandTiles, Func<HexCoord, Terrain> terrainOf, PeakPlan plan, int seed) =>
        Generate(islandTiles, terrainOf, plan.Springs, plan.Gorges, seed);

    /// <summary><see cref="Generate(IReadOnlyList{HexCoord}, Func{HexCoord, Terrain}, PeakPlan, int)"/> from the plan's spring slots and gorges.</summary>
    public static V3WaterResult Generate(
        IReadOnlyList<HexCoord> islandTiles,
        Func<HexCoord, Terrain> terrainOf,
        IReadOnlyList<PeakSpring> springs,
        IReadOnlyList<PeakGorge> gorges,
        int seed) => Generate(islandTiles, terrainOf, springs, gorges, seed, V3Params.Default);

    internal static V3WaterResult Generate(
        IReadOnlyList<HexCoord> islandTiles,
        Func<HexCoord, Terrain> terrainOf,
        IReadOnlyList<PeakSpring> springs,
        IReadOnlyList<PeakGorge> gorges,
        int seed,
        V3Params p)
    {
        var tiles = new List<HexCoord>(islandTiles);
        tiles.Sort((a, b) => a.Q != b.Q ? a.Q.CompareTo(b.Q) : a.R.CompareTo(b.R));
        var isl = V3Island.Build(tiles, terrainOf, springs, gorges, seed);
        var beach = V3BogLayout.BeachDistance(isl);
        var (bog, lakes) = V3BogLayout.PlaceBogCells(isl, beach, p);
        var land = 0;
        for (var i = 0; i < isl.N; i++)
        {
            if (isl.Terrain[i] != Terrain.Sea)
            {
                land++;
            }
        }

        var planned = Math.Max(1, Math.Min(p.MaxSprings, (int)U.Round((double)land / p.TilesPerSpring)));
        var chosen = V3BogLayout.PeakSprings(isl, beach, bog, planned, p);
        var net = V3Rivers.GraphRivers(isl, beach, bog, lakes, chosen, p);
        var raw = new V3Raw(isl, net.Bog, lakes, net);
        return Convert(raw, springs, p);
    }

    private static int Opp(int d) => (d + 3) % 6;

    /// <summary>The river tile shape from its in directions and its out direction (-1: none); mirrors the river generator's shape rule.</summary>
    private static RiverTileShape ShapeOf(List<int> ins, int outDir)
    {
        if (ins.Count == 0)
        {
            return RiverTileShape.Spring;
        }

        if (ins.Count >= 2)
        {
            return RiverTileShape.Confluence;
        }

        if (outDir < 0)
        {
            return RiverTileShape.Mouth;
        }

        var opposite = Opp(ins[0]);
        var turn = Math.Min((outDir - opposite + 6) % 6, (opposite - outDir + 6) % 6);
        return turn switch
        {
            0 => RiverTileShape.Straight,
            2 => RiverTileShape.Bend60,
            _ => RiverTileShape.Bend,
        };
    }

    /// <summary>Converts the generator's result into the river and bog tiles the renderers and the API know.</summary>
    internal static V3WaterResult Convert(V3Raw raw, IReadOnlyList<PeakSpring> springSlots, V3Params prm)
    {
        var isl = raw.Island;
        var bog = raw.Bog;
        var net = raw.Rivers;
        var n = isl.N;
        HexCoord Coord(int i) => new(isl.Q[i], isl.R[i]);
        int Nb(int i, int d) => isl.Nb[(i * 6) + d];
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

        // ---- bog tiles: the lakes, the shores and moss, and the creeks (a straight run from the lake outward)
        var lakeSet = new HashSet<HexCoord>();
        var bogSet = new HashSet<HexCoord>();
        foreach (var i in bog.Keys)
        {
            (bog[i] == (byte)V3BogKind.Lake ? lakeSet : bogSet).Add(Coord(i));
        }

        var creek = new Dictionary<HexCoord, (int In, int Out)>();
        var mouth = new Dictionary<HexCoord, (int In, int Out, int Water)>();
        foreach (var c in net.Creeks)
        {
            var water = Opp(c.D);
            var inD = c.Inlet ? c.D : water;
            var outD = c.Inlet ? water : c.D;
            for (var k = 0; k < c.Tiles.Count; k++)
            {
                if (k == 0)
                {
                    mouth[Coord(c.Tiles[k])] = (inD, outD, water);
                }
                else
                {
                    creek[Coord(c.Tiles[k])] = (inD, outD);
                }
            }
        }

        var bogs = BogGenerator.Classify(lakeSet, bogSet, creek, mouth, new Dictionary<HexCoord, int>());

        // ---- river tiles: every non-bog tile with a next tile; lake and creek tiles are bog
        bool IsRiverTile(int i) => !bog.Has(i);
        var ins = new Dictionary<int, List<int>>();
        var bogIn = new HashSet<int>();
        var tilesOf = new List<int>();
        for (var p = 0; p < n; p++)
        {
            var nx = net.RiverNext[p];
            if (nx == V3Rivers.None)
            {
                continue;
            }

            if (IsRiverTile(p))
            {
                tilesOf.Add(p);
            }

            if (nx < 0 || !IsRiverTile(nx))
            {
                continue;
            }

            if (!ins.TryGetValue(nx, out var list))
            {
                list = [];
                ins[nx] = list;
            }

            list.Add(DirOf(nx, p));
            if (!IsRiverTile(p))
            {
                bogIn.Add(nx);
            }
        }

        List<int> InsOf(int t) => ins.TryGetValue(t, out var l) ? l : [];
        int OutOf(int t)
        {
            var nx = net.RiverNext[t];
            return nx == V3Rivers.None || nx < 0 ? -1 : DirOf(t, nx);
        }

        // a stream that runs from its spring straight to the sea widens on the Straight tile nearest the mouth (the mouth itself when
        // there is none), like a v2 river
        var widenAt = new HashSet<int>(net.Widen);
        foreach (var c in net.Mouths)
        {
            var chain = new List<int>();
            var t = c;
            var pure = false;
            for (var guard = 0; guard < n; guard++)
            {
                chain.Add(t);
                var list = InsOf(t);
                if (bogIn.Contains(t) || widenAt.Contains(t) || list.Count >= 2)
                {
                    break;
                }

                if (list.Count == 0)
                {
                    pure = true;
                    break;
                }

                t = Nb(t, list[0]);
            }

            if (!pure)
            {
                continue;
            }

            var pick = -1;
            foreach (var x in chain)
            {
                if (x != c && x != chain[^1] && ShapeOf(InsOf(x), OutOf(x)) == RiverTileShape.Straight)
                {
                    pick = x;
                    break;
                }
            }

            widenAt.Add(pick >= 0 ? pick : c);
        }

        // a stream also widens by length: on the first Straight tile at or after StreamWidenShare of its run's length (the run ends at a
        // join, a creek, the sea or an earlier widening) that is no gorge, no mountain and not beside a mountain, and has no gorge below
        // it on the run (gorge art is stream only); mountain flanks below the widening are fine
        bool Mountainy(int t)
        {
            if (isl.IsGorge(t) || isl.Terrain[t] == Terrain.Mountain)
            {
                return true;
            }

            for (var d = 0; d < 6; d++)
            {
                var j = Nb(t, d);
                if (j >= 0 && isl.Terrain[j] == Terrain.Mountain)
                {
                    return true;
                }
            }

            return false;
        }

        foreach (var spring in tilesOf)
        {
            if (InsOf(spring).Count != 0)
            {
                continue;
            }

            var run = new List<int>();
            var t = spring;
            for (var guard = 0; guard < n; guard++)
            {
                if (run.Count > 0 && (widenAt.Contains(t) || bogIn.Contains(t) || InsOf(t).Count >= 2))
                {
                    break;
                }

                run.Add(t);
                var nx = net.RiverNext[t];
                if (nx == V3Rivers.None || nx < 0 || !IsRiverTile(nx))
                {
                    break;
                }

                t = nx;
            }

            var lastGorge = -1;
            for (var k = 0; k < run.Count; k++)
            {
                if (isl.IsGorge(run[k]))
                {
                    lastGorge = k;
                }
            }

            var target = (int)Math.Ceiling(prm.StreamWidenShare * run.Count);
            for (var k = Math.Max(target, lastGorge + 1); k < run.Count; k++)
            {
                if (!Mountainy(run[k]) && ShapeOf(InsOf(run[k]), OutOf(run[k])) == RiverTileShape.Straight)
                {
                    widenAt.Add(run[k]);
                    break;
                }
            }
        }

        // widths in flow order: a spring is a stream; two streams meeting widen at the Y; a stream joining a river is the river-stream Y
        // (the join is always the wide Y, which draws at any widths); a lake's outlet and everything below a widening is river
        var width = new Dictionary<int, RiverWidth>();
        var isRiver = new Dictionary<int, bool>();
        var pending = new Dictionary<int, int>();
        foreach (var t in tilesOf)
        {
            var count = 0;
            foreach (var d in InsOf(t))
            {
                if (IsRiverTile(Nb(t, d)))
                {
                    count++;
                }
            }

            pending[t] = count;
        }

        var queue = new List<int>();
        foreach (var t in tilesOf)
        {
            if (pending[t] == 0)
            {
                queue.Add(t);
            }
        }

        var inDirs = new Dictionary<int, List<int>>();
        for (var h = 0; h < queue.Count; h++)
        {
            var t = queue[h];
            var list = new List<int>(InsOf(t));
            list.Sort();
            var outDir = OutOf(t);
            var shape = ShapeOf(list, outDir);
            if (bogIn.Contains(t))
            {
                width[t] = RiverWidth.River;
                isRiver[t] = true;
            }
            else if (shape == RiverTileShape.Spring)
            {
                width[t] = RiverWidth.Stream;
                isRiver[t] = false;
            }
            else if (shape == RiverTileShape.Confluence)
            {
                var a = isRiver[Nb(t, list[0])];
                var b = isRiver[Nb(t, list[1])];
                if (!a && !b)
                {
                    width[t] = RiverWidth.Widen;
                }
                else if (a && b)
                {
                    width[t] = RiverWidth.River;
                }
                else
                {
                    width[t] = RiverWidth.RiverStream;
                    if (a)
                    {
                        list.Reverse(); // the stream inflow first
                    }
                }

                isRiver[t] = true;
            }
            else
            {
                var up = isRiver[Nb(t, list[0])];
                if (widenAt.Contains(t) && !up)
                {
                    width[t] = RiverWidth.Widen;
                    isRiver[t] = true;
                }
                else
                {
                    width[t] = up ? RiverWidth.River : RiverWidth.Stream;
                    isRiver[t] = up;
                }
            }

            inDirs[t] = list;
            var nx = net.RiverNext[t];
            if (nx != V3Rivers.None && nx >= 0 && IsRiverTile(nx) && pending.TryGetValue(nx, out var left))
            {
                pending[nx] = left - 1;
                if (left - 1 == 0)
                {
                    queue.Add(nx);
                }
            }
        }

        var riverTiles = new List<RiverTile>(queue.Count);
        foreach (var t in queue)
        {
            var list = inDirs[t];
            var outDir = OutOf(t);
            riverTiles.Add(new RiverTile(
                Coord(t),
                ShapeOf(list, outDir),
                [.. list.Select(d => (TileOrientation)d)],
                outDir >= 0 ? (TileOrientation)outDir : null,
                width[t]));
        }

        riverTiles.Sort((a, b) => a.Coord.Q != b.Coord.Q ? a.Coord.Q.CompareTo(b.Coord.Q) : a.Coord.R.CompareTo(b.Coord.R));

        // ---- spring looks: every river-starting spring cell with the plan's slot it sits on
        var springLooks = new Dictionary<HexCoord, PeakSpring>();
        var shapeAtCoord = riverTiles.ToDictionary(t => t.Coord, t => t.Shape);
        foreach (var s in isl.SpringSlots)
        {
            var c = Coord(s.Tile);
            if (shapeAtCoord.TryGetValue(c, out var shape) && shape == RiverTileShape.Spring)
            {
                springLooks[c] = springSlots[s.Slot];
            }
        }

        return new V3WaterResult(riverTiles, bogs, springLooks) { Raw = raw };
    }
}
