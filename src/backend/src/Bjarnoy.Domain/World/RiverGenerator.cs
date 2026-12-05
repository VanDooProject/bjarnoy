using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.World;

/// <summary>
/// Traces rivers for a single island: spring placement on mountain clusters,
/// a funnel-to-coast walk with a meander term, a minimum-length filter, and a
/// merge-two/drop-the-third rule for paths that collide. See
/// <c>docs/design/river-generation.md</c> for the full rationale — this is a
/// direct implementation of that doc, not an independent design.
/// </summary>
internal static partial class RiverGenerator
{
    /// <summary>Counters a caller can pass to <see cref="Generate"/> to see what the tracer did (tests, the preview tool).</summary>
    internal sealed class RiverStats
    {
        public int Springs;
        public int Outlets;
        public int Rivers;
        public int Merges;
        public int Widenings;
        public int RiverStreamJoins;
        public int TruncatedBranches;
        public int DroppedRivers;

        /// <summary>Mountain-enclosed valleys of at least <see cref="ValleyMinHexes"/> hexes cut off from the island's main walkable region.</summary>
        public int ValleyCandidates;

        /// <summary>Valley streams carved.</summary>
        public int ValleyStreams;

        /// <summary>Of those, streams that run over the mountains straight into a river (the rest start on plain land and run on to one).</summary>
        public int ValleyStreamsIntoRivers;

        /// <summary>Candidates an earlier valley stream had already connected.</summary>
        public int ValleysJoined;

        public int ValleySkippedNoPath;
        public int ValleySkippedTrace;
        public int ValleySkippedLayout;
        public int ValleySkippedWidths;
        public int ValleySkippedRules;
        public int ValleySkippedCutsOff;
        public int ValleySkippedChanged;
        public int BogSites;
        public int BogSinks;
        public int BogSpawns;
        public int BogPocketsFound;
        public int BogPocketsFilled;
        public int BogPocketSinks;

        /// <summary>Islands the bog guarantee had to act on (a landing-spot candidate, no plain bog within reach of one).</summary>
        public int BogGuaranteeIslands;

        /// <summary>Of those, islands that had no bog at all after the normal pass.</summary>
        public int BogGuaranteeWithoutBog;

        /// <summary>Guaranteed bogs on a through river (relaxed site), and spawn bogs (a creek spring feeds the lake).</summary>
        public int BogGuaranteeThrough;

        public int BogGuaranteeSpawns;

        /// <summary>Islands the guarantee could not help (no room inland, or no valid site).</summary>
        public int BogGuaranteeMissed;

        /// <summary>Sites dropped because their water features could not get a full ring of bog (rule R12), by the normal pass and by the guarantee's attempts.</summary>
        public int BogPaddingRejected;

        public int BogGuaranteePaddingRejected;

        /// <summary>Grass and forest tiles inside a bog (enclosed by it) that turned to moss.</summary>
        public int BogHoleTiles;

        public void Add(RiverStats other)
        {
            BogSites += other.BogSites;
            BogSinks += other.BogSinks;
            BogSpawns += other.BogSpawns;
            BogPocketsFound += other.BogPocketsFound;
            BogPocketsFilled += other.BogPocketsFilled;
            BogPocketSinks += other.BogPocketSinks;
            BogGuaranteeIslands += other.BogGuaranteeIslands;
            BogGuaranteeWithoutBog += other.BogGuaranteeWithoutBog;
            BogGuaranteeThrough += other.BogGuaranteeThrough;
            BogGuaranteeSpawns += other.BogGuaranteeSpawns;
            BogGuaranteeMissed += other.BogGuaranteeMissed;
            BogPaddingRejected += other.BogPaddingRejected;
            BogGuaranteePaddingRejected += other.BogGuaranteePaddingRejected;
            BogHoleTiles += other.BogHoleTiles;
            Springs += other.Springs;
            Outlets += other.Outlets;
            Rivers += other.Rivers;
            Merges += other.Merges;
            Widenings += other.Widenings;
            RiverStreamJoins += other.RiverStreamJoins;
            TruncatedBranches += other.TruncatedBranches;
            DroppedRivers += other.DroppedRivers;
            ValleyCandidates += other.ValleyCandidates;
            ValleyStreams += other.ValleyStreams;
            ValleyStreamsIntoRivers += other.ValleyStreamsIntoRivers;
            ValleysJoined += other.ValleysJoined;
            ValleySkippedNoPath += other.ValleySkippedNoPath;
            ValleySkippedTrace += other.ValleySkippedTrace;
            ValleySkippedLayout += other.ValleySkippedLayout;
            ValleySkippedWidths += other.ValleySkippedWidths;
            ValleySkippedRules += other.ValleySkippedRules;
            ValleySkippedCutsOff += other.ValleySkippedCutsOff;
            ValleySkippedChanged += other.ValleySkippedChanged;
        }
    }

    /// <summary>A green island's rivers together with the bogland (lakes, creeks, moss) placed among them.</summary>
    internal sealed record Result(IReadOnlyList<RiverTile> Rivers, IReadOnlyList<BogTile> Bogs, IReadOnlyList<HexCoord> InlandLakes)
    {
        /// <summary>Mountain generation version 2: every spring tile that starts a river in <see cref="Rivers"/>, with the plan's spring slot (its look) it sits on.</summary>
        public IReadOnlyDictionary<HexCoord, PeakSpring> SpringLooks { get; init; } = new Dictionary<HexCoord, PeakSpring>();
    }

    /// <summary>Extra drainage cost of a gorge hex (the study's GORGE).</summary>
    internal const double GorgeCost = 2.5;

    /// <summary>
    /// Version 2: extra drainage cost of a tile beside a closed mountain. River-width water beside a range closes the land between
    /// them to walkers, so the water keeps off the ranges where it can.
    /// </summary>
    internal const double RangeSideCost = 10.0;

    /// <summary>Version 2: a course never runs this many tiles in a row within two hexes of the sea.</summary>
    internal const int ShoreRunLimit = 6;

    /// <summary>
    /// What a peak plan (mountain generation version 2) asks of the drainage: mountains are closed to water, a spring cell lets
    /// its water out by its slot edge only, and a gorge cell is crossed straight from one gorge edge to the other.
    /// </summary>
    internal sealed class PeakRules
    {
        /// <summary>Every mountain hex of the island except the gorge cells.</summary>
        public readonly HashSet<HexCoord> Blocked = [];

        /// <summary>Spring cell to its slot (the first slot of the plan on a cell).</summary>
        public readonly Dictionary<HexCoord, PeakSpring> Springs = [];

        public readonly Dictionary<HexCoord, PeakGorge> Gorges = [];

        public PeakRules(PeakPlan plan, IReadOnlyList<HexCoord> islandTiles, Dictionary<HexCoord, Terrain> land)
        {
            foreach (var g in plan.Gorges)
            {
                Gorges.TryAdd(g.Cell, g);
            }

            foreach (var t in islandTiles)
            {
                if ((land[t] == Terrain.Mountain || plan.Mountains.Contains(t)) && !Gorges.ContainsKey(t))
                {
                    Blocked.Add(t);
                }
            }

            foreach (var s in plan.Springs)
            {
                if (land.ContainsKey(s.Cell) && !Springs.ContainsKey(s.Cell) && !Gorges.ContainsKey(s.Cell))
                {
                    Springs[s.Cell] = s;
                }
            }
        }
    }

    public static IReadOnlyList<RiverTile> Generate(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land,
        TerrainSampler sampler,
        WorldGenerationOptions options,
        int islandIndex,
        bool wasted = false,
        bool allowConfluence = true,
        RiverStats? stats = null) =>
        GenerateWithBogs(islandTiles, land, sampler, options, islandIndex, wasted, allowConfluence, stats).Rivers;

    /// <summary>
    /// Like <see cref="Generate"/>, and also returns the island's bogland. Bogs exist only on green islands (never on lava islands).
    /// </summary>
    public static Result GenerateWithBogs(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land,
        TerrainSampler sampler,
        WorldGenerationOptions options,
        int islandIndex,
        bool wasted = false,
        bool allowConfluence = true,
        RiverStats? stats = null)
    {
        var islandLand = new HashSet<HexCoord>(islandTiles);

        // Large prime spacing so two islands never draw from overlapping
        // noise, the same trick IslandNames uses for its own per-index offset.
        var seed = options.Seed + (islandIndex * 104_729);

        // Wasted islands use the wasted-depth field (their own separate cell
        // grid); green islands use the ordinary one. Passed through rather
        // than branching inline everywhere depth is sampled, so a green
        // island's trace is untouched byte-for-byte.
        Func<HexCoord, double?> depthAt = wasted ? sampler.WastedDepthAt : sampler.IslandDepthAt;

        // Sea/coast detection. TerrainAt (and therefore sampler.IsLand)
        // reports wasted land as Sea, so a wasted island's own trace must
        // check its land set directly instead — but a green island's trace
        // keeps sampler.IsLand exactly as before (rather than islandLand),
        // since a hex just past the world's generation radius can still
        // sample as land there even though it was never flood-filled into
        // any island's tile list, and treating it as "sea" would truncate a
        // river a hex early right at the map edge.
        Func<HexCoord, bool> isLand = wasted ? islandLand.Contains : sampler.IsLand;

        if (wasted || !allowConfluence)
        {
            return new Result(GenerateLegacy(islandTiles, land, islandLand, depthAt, isLand, options, seed, wasted, allowConfluence), [], []);
        }

        var peak = options.MountainGenVersion >= MountainGenVersions.V2 && islandTiles.Count > 0 ? sampler.PeakPlanAt(islandTiles[0]) : null;
        return GenerateGreen(islandTiles, land, islandLand, depthAt, isLand, options, seed, stats, peak);
    }

    /// <summary>
    /// Lava (wasted) rivers, unchanged: one spring per mountain cluster, independent walks, no
    /// merging, river width everywhere.
    /// </summary>
    private static IReadOnlyList<RiverTile> GenerateLegacy(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land,
        HashSet<HexCoord> islandLand,
        Func<HexCoord, double?> depthAt,
        Func<HexCoord, bool> isLand,
        WorldGenerationOptions options,
        int seed,
        bool wasted,
        bool allowConfluence)
    {
        var springs = new List<HexCoord>();
        foreach (var cluster in ClusterMountains(islandTiles, land))
        {
            if (cluster.Count < 2)
            {
                continue;
            }

            springs.Add(PickSpring(cluster, seed));
        }

        var paths = new List<List<HexCoord>>();
        foreach (var spring in springs)
        {
            var path = TracePath(spring, islandLand, depthAt, isLand, options, seed, out var outcome);
            if (outcome == TraceOutcome.Sea && path.Count >= options.MinRiverLength)
            {
                paths.Add(path);
            }
        }

        var survivors = ResolveCollisions(paths, options, allowConfluence);
        return BuildRiverTiles(survivors).Select(n => n.ToTile(RiverWidth.River)).ToList();
    }

    /// <summary>
    /// Green islands: a drainage network per island. Outlets sit on bays; a noisy shortest-path
    /// field over (tile, arrival direction) states says where water leaves every tile; springs
    /// (farthest-first on range edges) follow those pointers, so paths that meet share the rest
    /// of their route. Junctions are only made where the art can draw the Y, searched locally
    /// when the natural meeting is not drawable. Then a width pass (stream -> widening -> river).
    /// See <c>docs/design/river-generation.md</c>.
    /// </summary>
    internal static Result GenerateGreen(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land,
        HashSet<HexCoord> islandLand,
        Func<HexCoord, double?> depthAt,
        Func<HexCoord, bool> isLand,
        WorldGenerationOptions options,
        int seed,
        RiverStats? stats,
        PeakPlan? peakPlan = null)
    {
        var peak = peakPlan is null ? null : new PeakRules(peakPlan, islandTiles, land);

        // Enclosed sea pockets become bog lakes with a bog ring before any river is traced: the drainage
        // network treats the lake as land it cannot enter and the ring as blocked.
        var bogs = new BogGenerator(islandTiles, land, islandLand, isLand, options, seed, stats);
        bogs.FindPockets();
        var pocketWater = bogs.PocketWater;
        Func<HexCoord, bool> riverLand = pocketWater.Count == 0 ? isLand : c => isLand(c) || pocketWater.Contains(c);

        var candidates = peak is null
            ? SpringCandidates(islandTiles, land, islandLand)
            : peak.Springs.Keys.Where(islandLand.Contains).OrderBy(c => c.Q).ThenBy(c => c.R).ToList();

        // An island without mountains has no river to run through a bog, but the bog guarantee may still spawn one.
        var guaranteeOnly = candidates.Count == 0;
        if (guaranteeOnly && !bogs.GuaranteeApplies)
        {
            bogs.FillHoles(null);
            return new Result([], bogs.Classify(), bogs.InlandLakeTiles());
        }

        // Closed mountains cut a version-2 island into basins; every basin gets an outlet, or its springs could not drain.
        var drainage = new Drainage(islandTiles, land, riverLand, options, seed, bogs.PocketRing, outletPerBasin: peak is not null, peak: peak);
        if (stats is not null && !guaranteeOnly)
        {
            stats.Outlets += drainage.OutletCount;
        }

        var springs = guaranteeOnly
            ? []
            : PickSprings(candidates, islandTiles.Count, depthAt, drainage, options, seed);
        var order = springs
            .Select(spring => (Spring: spring, Cost: drainage.BestOut(drainage.Index[spring], -1, null).Cost))
            .OrderByDescending(x => x.Cost)
            .ThenBy(x => x.Spring.Q)
            .ThenBy(x => x.Spring.R)
            .Select(x => x.Spring)
            .ToList();

        var claims = new Claim?[drainage.Tiles.Length];
        var onPath = new bool[drainage.Tiles.Length];
        var paths = new List<List<HexCoord>>();
        var mergedFlags = new List<bool>();
        foreach (var spring in order)
        {
            if (claims[drainage.Index[spring]] is not null)
            {
                continue;
            }

            var path = TraceDrainage(drainage, spring, claims, onPath, options, out var merged);
            if (path is null)
            {
                if (stats is not null)
                {
                    stats.DroppedRivers++;
                }

                continue;
            }

            if (path.Count < options.MinRiverLength)
            {
                continue;
            }

            Commit(drainage, path, merged, claims);
            paths.Add(path);
            mergedFlags.Add(merged);
            if (stats is not null)
            {
                stats.Rivers++;
                if (merged)
                {
                    stats.Merges++;
                }
            }
        }

        if (stats is not null)
        {
            stats.Springs += springs.Count;
        }

        // Bog sites: through-river lakes (the river is re-routed through them), sinks and spawns.
        var bp = new BogPaths(paths, mergedFlags);
        Func<HexCoord, bool>? touchesRange = peak is null ? null : c => c.Neighbours().Any(peak.Blocked.Contains);
        Func<BogPaths, List<RiverTile>> widthTrial = trial =>
            AssignWidths(BuildRiverTiles(trial), seed, null, trial.RequireRiver, touchesRange);
        Func<HexCoord, int, BogPaths, HashSet<HexCoord>, List<HexCoord>?> traceRiver = (exit, startIn, current, blocked) =>
        {
            // A spawned river must reach the sea from wherever the bog is: every basin gets an outlet.
            var d2 = new Drainage(islandTiles, land, riverLand, options, seed, blocked, outletPerBasin: true, peak: peak);
            var claims2 = new Claim?[d2.Tiles.Length];
            for (var k = 0; k < current.Paths.Count; k++)
            {
                Commit(d2, current.Paths[k], current.Merged[k], claims2);
            }

            var onPath2 = new bool[d2.Tiles.Length];
            return TraceDrainage(d2, exit, claims2, onPath2, options, out _, startIn);
        };
        if (guaranteeOnly)
        {
            bogs.PlaceGuaranteeOnly(bp, widthTrial, traceRiver);
        }
        else
        {
            bogs.PlaceSites(bp, widthTrial, traceRiver);
        }

        // A stream out of every mountain-enclosed valley that the rivers and bogs left cut off.
        var bogTiles = bogs.Classify();
        var settled = AssignWidths(BuildRiverTiles(bp), seed, null, bp.RequireRiver, touchesRange);
        if (peak is null)
        {
            CarveValleyStreams(
                islandTiles,
                land,
                islandLand,
                riverLand,
                options,
                seed,
                bogTiles,
                bp,
                settled,
                stats);
        }
        else if (stats is not null)
        {
            // Version 2: the peak rule leaves no cut-off valley; they are only counted.
            stats.ValleyCandidates += ValleyCandidates(islandTiles, land, settled, bogTiles).Count;
        }

        var nodes = BuildRiverTiles(bp);
        var rivers = AssignWidths(nodes, seed, stats, bp.RequireRiver, touchesRange);
        var looks = new Dictionary<HexCoord, PeakSpring>();
        if (peak is not null)
        {
            foreach (var t in rivers)
            {
                if (t.Shape == RiverTileShape.Spring && peak.Springs.TryGetValue(t.Coord, out var slot))
                {
                    looks[t.Coord] = slot;
                }
            }
        }

        return new Result(rivers, bogTiles, bogs.InlandLakeTiles()) { SpringLooks = looks };
    }

    /// <summary>What a legacy walk ended on.</summary>
    private enum TraceOutcome
    {
        Failed,
        Sea,
    }

    /// <summary>A tile already part of a committed river: its inflow(s) and outflow as direction indices (-1 = none).</summary>
    private sealed class Claim
    {
        public int In1 = -1;
        public int In2 = -1;
        public int Out = -1;
        public bool Spring;

        /// <summary>Downstream of a confluence, so (probably) river width: a stream joining here can use the river-stream Y.</summary>
        public bool Downstream;

        /// <summary>A plain one-inflow tile a tributary can still join (never a spring, mouth or confluence).</summary>
        public bool Joinable => !Spring && In1 >= 0 && In2 < 0 && Out >= 0;
    }

    private static void Commit(Drainage drainage, List<HexCoord> path, bool merged, Claim?[] claims)
    {
        for (var i = 0; i < path.Count; i++)
        {
            var tile = path[i];
            var inDir = i > 0 ? DirectionIndex(tile, path[i - 1]) : -1;
            var outDir = i < path.Count - 1 ? DirectionIndex(tile, path[i + 1]) : -1;
            var idx = drainage.Index[tile];
            if (i == path.Count - 1 && merged)
            {
                claims[idx]!.In2 = inDir;
                for (var cur = idx; cur >= 0; cur = claims[cur]!.Out >= 0 ? drainage.Neighbour[(cur * 6) + claims[cur]!.Out] : -1)
                {
                    claims[cur]!.Downstream = true;
                }

                continue;
            }

            claims[idx] = new Claim { In1 = inDir, Out = outDir, Spring = i == 0 };
        }
    }

    /// <summary>
    /// One island's drainage field. Land tiles are indexed in (Q, R) order. Water leaves an
    /// interior tile (one that does not touch the sea) for a neighbour; the cost of the rest of
    /// the way to an outlet is kept per (tile, arrival direction) state, where the arrival
    /// direction is the direction from the tile back to its upstream neighbour, so turns can be
    /// priced and the art's shapes (no 180 degree hairpin) respected. Outlets are coastal tiles
    /// on bays.
    /// </summary>
    private sealed class Drainage
    {
        public readonly HexCoord[] Tiles;
        public readonly Dictionary<HexCoord, int> Index = [];
        public readonly int[] Neighbour;

        /// <summary>
        /// Per (tile, direction): the island neighbour index, or -1 (off the island, or a blocked bog tile). Unlike <see cref="Neighbour"/>
        /// it keeps the closed mountains and every side of a spring tile (version 2): what a course touches, not where water flows.
        /// </summary>
        public readonly int[] Adjacent;

        /// <summary>Version 2: per tile, whether the sea is at most two hexes away over the island (null on version 1).</summary>
        public readonly bool[]? NearSea;
        public readonly bool[] Interior;
        public readonly bool[] Outlet;

        /// <summary>Per (tile, direction): the neighbour there is open sea (not island land, not bog water). A river ends on a coastal tile only head-on, towards such a direction, so every sea mouth is a delta.</summary>
        public readonly bool[] SeaAt;
        public readonly double[] Step;
        public readonly double[] Dist;

        /// <summary>Per (tile, direction): the extra cost of stepping from a non-mountain tile onto a mountain neighbour; leaving a range stays cheap.</summary>
        public readonly double[] Edge;

        /// <summary>Version 2 gorge cells: water arriving across one gorge edge leaves by the other.</summary>
        public readonly bool[] Gorge;

        /// <summary>Per (gorge tile, arrival direction): the one direction the water may leave by, or -1 (not a gorge edge).</summary>
        public readonly int[] GorgeOut;
        public readonly double BendCost;
        public readonly double SharpBendCost;
        public readonly double WalkCrowdingCost;
        public readonly double MeanderSteer;
        public readonly int MeanderMinStretch;
        public readonly int MeanderMaxStretch;
        public readonly int Seed;
        public int OutletCount;

        public Drainage(
            IReadOnlyList<HexCoord> islandTiles,
            Dictionary<HexCoord, Terrain> land,
            Func<HexCoord, bool> isLand,
            WorldGenerationOptions options,
            int seed,
            HashSet<HexCoord>? blocked = null,
            bool outletPerBasin = false,
            PeakRules? peak = null)
        {
            BendCost = options.BendCost;
            SharpBendCost = options.SharpBendCost;
            WalkCrowdingCost = options.WalkCrowdingCost;
            MeanderSteer = options.MeanderSteer;
            MeanderMinStretch = options.MeanderMinStretch;
            MeanderMaxStretch = options.MeanderMaxStretch;
            Seed = seed;
            Tiles = islandTiles.OrderBy(t => t.Q).ThenBy(t => t.R).ToArray();
            var n = Tiles.Length;
            for (var i = 0; i < n; i++)
            {
                Index[Tiles[i]] = i;
            }

            Neighbour = new int[n * 6];
            Adjacent = new int[n * 6];
            Interior = new bool[n];
            Outlet = new bool[n];
            SeaAt = new bool[n * 6];
            Step = new double[n];
            Dist = new double[n * 6];
            Edge = new double[n * 6];
            Gorge = new bool[n];
            GorgeOut = new int[n * 6];
            Array.Fill(GorgeOut, -1);
            Array.Fill(Dist, double.PositiveInfinity);
            var coastal = new bool[n];
            var isBlocked = new bool[n];
            if (blocked is not null)
            {
                for (var i = 0; i < n; i++)
                {
                    isBlocked[i] = blocked.Contains(Tiles[i]);
                }
            }

            // Version 2: mountains are closed to water (gorges excepted); a spring tile lets its water out by its slot edge only.
            var bogBlocked = (bool[])isBlocked.Clone();
            var springEdge = new int[n];
            Array.Fill(springEdge, -1);
            if (peak is not null)
            {
                for (var i = 0; i < n; i++)
                {
                    if (peak.Blocked.Contains(Tiles[i]))
                    {
                        isBlocked[i] = true;
                    }

                    if (peak.Springs.TryGetValue(Tiles[i], out var slot))
                    {
                        springEdge[i] = slot.Edge;
                    }

                    if (peak.Gorges.TryGetValue(Tiles[i], out var gorge))
                    {
                        Gorge[i] = true;
                        GorgeOut[(i * 6) + gorge.EdgeA] = gorge.EdgeB;
                        GorgeOut[(i * 6) + gorge.EdgeB] = gorge.EdgeA;
                    }
                }
            }

            for (var i = 0; i < n; i++)
            {
                var ns = Tiles[i].Neighbours();
                for (var d = 0; d < 6; d++)
                {
                    // Water never flows into a blocked tile (a bog): it is as good as not being there.
                    var onIsland = Index.TryGetValue(ns[d], out var idx);
                    Neighbour[(i * 6) + d] = onIsland && !isBlocked[idx] && (springEdge[i] < 0 || springEdge[i] == d) ? idx : -1;
                    Adjacent[(i * 6) + d] = onIsland && !bogBlocked[idx] ? idx : -1;
                }

                // Neighbours that are island tiles are land without asking the (costly) sampler.
                coastal[i] = false;
                for (var d = 0; d < 6; d++)
                {
                    SeaAt[(i * 6) + d] = !Index.ContainsKey(ns[d]) && !isLand(ns[d]);
                    coastal[i] |= SeaAt[(i * 6) + d];
                }

                if (isBlocked[i])
                {
                    coastal[i] = false;
                }

                Interior[i] = !coastal[i] && !isBlocked[i];
            }

            if (peak is not null)
            {
                // Within two hexes of the sea: the band a river may not run along for ShoreRunLimit tiles.
                var touch = new bool[n];
                for (var i = 0; i < n; i++)
                {
                    for (var d = 0; d < 6; d++)
                    {
                        if (SeaAt[(i * 6) + d])
                        {
                            touch[i] = true;
                        }
                    }
                }

                NearSea = (bool[])touch.Clone();
                for (var i = 0; i < n; i++)
                {
                    foreach (var nb in Tiles[i].Neighbours())
                    {
                        if (Index.TryGetValue(nb, out var a) && touch[a])
                        {
                            NearSea[i] = true;
                        }
                    }
                }
            }

            // Sea distance 2: an interior tile with a coastal neighbour; sea distance 3: an interior tile next to one of those.
            var shore = new bool[n];
            for (var i = 0; i < n; i++)
            {
                if (!Interior[i])
                {
                    continue;
                }

                for (var d = 0; d < 6; d++)
                {
                    var nb = Neighbour[(i * 6) + d];
                    if (nb >= 0 && coastal[nb])
                    {
                        shore[i] = true;
                    }
                }
            }

            // Version 2: a tile beside a closed mountain (not a bog) costs RangeSideCost more, so the water keeps off the ranges.
            bool BesideRange(int i)
            {
                for (var d = 0; d < 6; d++)
                {
                    var a = Adjacent[(i * 6) + d];
                    if (a >= 0 && isBlocked[a])
                    {
                        return true;
                    }
                }

                return false;
            }

            for (var i = 0; i < n; i++)
            {
                var shoreCost = 0.0;
                if (Interior[i])
                {
                    if (shore[i])
                    {
                        shoreCost = options.ShoreCost;
                    }
                    else
                    {
                        for (var d = 0; d < 6; d++)
                        {
                            var nb = Neighbour[(i * 6) + d];
                            if (nb >= 0 && shore[nb])
                            {
                                shoreCost = options.ShoreCost * 0.5;
                            }
                        }
                    }
                }

                Step[i] = 1.0
                    + (options.DrainageNoise * ValueNoise.Hash2(Tiles[i].Q, Tiles[i].R, seed + 53))
                    + (options.ValleyNoise * ValueNoise.Sample(Tiles[i].Q, Tiles[i].R, seed + 61, options.ValleyScale))
                    + (peak is null && land[Tiles[i]] == Terrain.Mountain ? options.MountainCost : 0.0)
                    + (Gorge[i] ? GorgeCost : 0.0)
                    + (peak is not null && Interior[i] && BesideRange(i) ? RangeSideCost : 0.0)
                    + shoreCost;
            }

            for (var i = 0; i < n; i++)
            {
                var fromMountain = land[Tiles[i]] == Terrain.Mountain;
                for (var d = 0; d < 6; d++)
                {
                    var nb = Neighbour[(i * 6) + d];
                    Edge[(i * 6) + d] = peak is null && nb >= 0 && !fromMountain && land[Tiles[nb]] == Terrain.Mountain ? options.MountainEntryCost : 0.0;
                }
            }

            var outlets = PickOutlets(coastal, options, seed, outletPerBasin, peak is null ? 0 : options.MinMouthSpacing);
            OutletCount = outlets.Count;
            var heap = new Heap();
            foreach (var o in outlets)
            {
                Outlet[o] = true;
                for (var j = 0; j < 6; j++)
                {
                    // Head-on only: the river arrives from direction j, so the sea must lie straight ahead.
                    if (!SeaAt[(o * 6) + ((j + 3) % 6)] || !AllowedOut(o, j, (j + 3) % 6))
                    {
                        continue;
                    }

                    Dist[(o * 6) + j] = 0.0;
                    heap.Push(0.0, (o * 6) + j);
                }
            }

            while (heap.Count > 0)
            {
                var (d, s) = heap.Pop();
                if (d > Dist[s])
                {
                    continue;
                }

                var node = s / 6;
                var j = s % 6;
                var t = Neighbour[(node * 6) + j];
                if (t < 0 || !Interior[t])
                {
                    continue;
                }

                var outDir = (j + 3) % 6;
                for (var i = 0; i < 6; i++)
                {
                    if (i == outDir || !AllowedOut(t, i, outDir))
                    {
                        continue;
                    }

                    var nd = d + Step[node] + TurnCost(i, outDir) + Edge[(t * 6) + outDir];
                    var ts = (t * 6) + i;
                    if (nd < Dist[ts])
                    {
                        Dist[ts] = nd;
                        heap.Push(nd, ts);
                    }
                }
            }
        }

        /// <summary>Whether water that entered <paramref name="tile"/> from <paramref name="inDir"/> (-1 for a start) may leave by <paramref name="outDir"/>: always, except on a gorge, which is crossed from one gorge edge to the other.</summary>
        public bool AllowedOut(int tile, int inDir, int outDir) => !Gorge[tile] || (inDir >= 0 && GorgeOut[(tile * 6) + inDir] == outDir);

        /// <summary>The drainage cost of turning from arrival direction <paramref name="inDir"/> to leave by <paramref name="outDir"/>; negative when the art has no such tile (a 180 degree hairpin).</summary>
        public double TurnCost(int inDir, int outDir)
        {
            if (inDir < 0)
            {
                return 0.0;
            }

            if (inDir == outDir)
            {
                return -1.0;
            }

            var opposite = (inDir + 3) % 6;
            var turn = Math.Min((outDir - opposite + 6) % 6, (opposite - outDir + 6) % 6);
            return turn switch
            {
                0 => 0.0,
                1 => BendCost,
                _ => SharpBendCost,
            };
        }

        /// <summary>
        /// Version 2: the longest run of tiles within two hexes of the sea on the plain cheapest way from <paramref name="spring"/> to
        /// its outlet (the field's own pointers, no earlier river).
        /// </summary>
        public int ShoreRun(int spring)
        {
            var tile = spring;
            var inDir = -1;
            var run = 0;
            var best = 0;
            for (var guard = Tiles.Length * 2; guard > 0; guard--)
            {
                run = NearSea![tile] ? run + 1 : 0;
                best = Math.Max(best, run);
                if (Outlet[tile])
                {
                    break;
                }

                var o = BestOut(tile, inDir, null).Out;
                if (o < 0)
                {
                    break;
                }

                tile = Neighbour[(tile * 6) + o];
                inDir = (o + 3) % 6;
            }

            return best;
        }

        /// <summary>
        /// The cheapest way on from a tile entered from <paramref name="inDir"/> (-1 for a spring):
        /// the outflow direction and the cost of the rest of the way, or (-1, infinity) when
        /// nothing leads on. <paramref name="excluded"/> tiles are not offered.
        /// </summary>
        public (int Out, double Cost) BestOut(int tile, int inDir, Func<int, bool>? excluded)
        {
            var best = -1;
            var bestCost = double.PositiveInfinity;
            for (var o = 0; o < 6; o++)
            {
                var n = Neighbour[(tile * 6) + o];
                if (n < 0 || (inDir >= 0 && o == inDir) || !AllowedOut(tile, inDir, o))
                {
                    continue;
                }

                var d = Dist[(n * 6) + ((o + 3) % 6)];
                if (double.IsPositiveInfinity(d) || (excluded is not null && excluded(n)))
                {
                    continue;
                }

                var cost = d + Step[n] + TurnCost(inDir, o) + Edge[(tile * 6) + o];
                if (cost < bestCost)
                {
                    bestCost = cost;
                    best = o;
                }
            }

            return (best, bestCost);
        }

        /// <summary>Earlier-river neighbours of a free tile (0 for an earlier river's own tile: reaching it is a join, not running beside).</summary>
        public int ClaimedAround(int tile, Claim?[] claims)
        {
            if (claims[tile] is not null)
            {
                return 0;
            }

            var count = 0;
            for (var d = 0; d < 6; d++)
            {
                var n = Adjacent[(tile * 6) + d];
                if (n >= 0 && claims[n] is not null)
                {
                    count++;
                }
            }

            return count;
        }

        /// <summary>
        /// <see cref="BestOut"/> for the walk: each candidate also pays <see cref="WalkCrowdingCost"/> per earlier-river neighbour, so a
        /// river that runs on alone does not drift along another one. Tiles marked in <paramref name="beside"/> (beside the walk's own
        /// earlier course) are not offered. The static field and <see cref="BestOut"/> stay as they are.
        /// </summary>
        public int CrowdedOut(int tile, int inDir, Claim?[] claims, bool[] beside)
        {
            var best = -1;
            var bestCost = double.PositiveInfinity;
            for (var o = 0; o < 6; o++)
            {
                var n = Neighbour[(tile * 6) + o];
                if (n < 0 || (inDir >= 0 && o == inDir) || !AllowedOut(tile, inDir, o))
                {
                    continue;
                }

                var d = Dist[(n * 6) + ((o + 3) % 6)];
                if (double.IsPositiveInfinity(d) || beside[n])
                {
                    continue;
                }

                var cost = d + Step[n] + TurnCost(inDir, o) + Edge[(tile * 6) + o] + (WalkCrowdingCost * ClaimedAround(n, claims));
                if (cost < bestCost)
                {
                    bestCost = cost;
                    best = o;
                }
            }

            return best;
        }

        /// <summary>
        /// Like <see cref="BestOut"/> but pulled towards <paramref name="target"/>: an out-direction costs
        /// <see cref="MeanderSteer"/> extra when it is not the target (half that when 60 degrees off it), and tiles the walk
        /// already holds (or lies beside, see <c>beside</c>) are not offered. Returns -1 when nothing qualifies.
        /// </summary>
        public int SteeredOut(int tile, int inDir, int target, bool[] onPath, bool[] beside, Claim?[]? claims)
        {
            var best = -1;
            var bestCost = double.PositiveInfinity;
            for (var o = 0; o < 6; o++)
            {
                var n = Neighbour[(tile * 6) + o];
                if (n < 0 || (inDir >= 0 && o == inDir) || !AllowedOut(tile, inDir, o))
                {
                    continue;
                }

                var d = Dist[(n * 6) + ((o + 3) % 6)];
                if (double.IsPositiveInfinity(d) || onPath[n] || beside[n])
                {
                    continue;
                }

                var off = Math.Min((o - target + 6) % 6, (target - o + 6) % 6);
                var steer = off == 0 ? 0.0 : off == 1 ? MeanderSteer * 0.5 : MeanderSteer;
                var crowd = claims is null ? 0.0 : WalkCrowdingCost * ClaimedAround(n, claims);
                var cost = d + Step[n] + TurnCost(inDir, o) + Edge[(tile * 6) + o] + steer + crowd;
                if (cost < bestCost)
                {
                    bestCost = cost;
                    best = o;
                }
            }

            return best;
        }

        /// <summary>
        /// Coastal tiles that can take flow from an interior neighbour, scored by how much land
        /// is within three hexes (bays score high, spits low) plus a small hash; picked
        /// farthest-first, the first being the best score.
        /// </summary>
        private List<int> PickOutlets(bool[] coastal, WorldGenerationOptions options, int seed, bool outletPerBasin, int basinSpacing)
        {
            var candidates = new List<int>();
            var score = new List<double>();
            for (var i = 0; i < Tiles.Length; i++)
            {
                if (!coastal[i])
                {
                    continue;
                }

                var receives = false;
                for (var d = 0; d < 6 && !receives; d++)
                {
                    var n = Neighbour[(i * 6) + d];

                    // Flow from direction d leaves head-on only if the sea lies straight ahead of it.
                    receives = n >= 0 && Interior[n] && SeaAt[(i * 6) + ((d + 3) % 6)];
                }

                if (!receives)
                {
                    continue;
                }

                var nearby = 0;
                for (var dq = -3; dq <= 3; dq++)
                {
                    for (var dr = Math.Max(-3, -dq - 3); dr <= Math.Min(3, -dq + 3); dr++)
                    {
                        if (Index.ContainsKey(new HexCoord(Tiles[i].Q + dq, Tiles[i].R + dr)))
                        {
                            nearby++;
                        }
                    }
                }

                candidates.Add(i);
                score.Add(nearby + ValueNoise.Hash2(Tiles[i].Q, Tiles[i].R, seed + 59));
            }

            var outlets = new List<int>();
            if (candidates.Count == 0)
            {
                return outlets;
            }

            var k = Math.Clamp(
                (int)Math.Floor((PlannedSprings(Tiles.Length, options) / (double)options.SpringsPerOutlet) + 0.5),
                1,
                options.MaxOutlets);
            var first = 0;
            for (var i = 1; i < candidates.Count; i++)
            {
                if (score[i] > score[first])
                {
                    first = i;
                }
            }

            outlets.Add(candidates[first]);
            var minDistance = new int[candidates.Count];
            for (var i = 0; i < candidates.Count; i++)
            {
                minDistance[i] = HexCoord.Distance(Tiles[candidates[i]], Tiles[candidates[first]]);
            }

            while (outlets.Count < k)
            {
                var best = 0;
                for (var i = 1; i < candidates.Count; i++)
                {
                    if (minDistance[i] > minDistance[best] || (minDistance[i] == minDistance[best] && score[i] > score[best]))
                    {
                        best = i;
                    }
                }

                if (minDistance[best] < options.MinOutletSpacing || minDistance[best] == 0)
                {
                    break;
                }

                outlets.Add(candidates[best]);
                for (var i = 0; i < candidates.Count; i++)
                {
                    minDistance[i] = Math.Min(minDistance[i], HexCoord.Distance(Tiles[candidates[i]], Tiles[candidates[best]]));
                }
            }

            if (outletPerBasin)
            {
                AddBasinOutlets(outlets, candidates, score, basinSpacing);
            }

            return outlets;
        }

        /// <summary>
        /// One more outlet for every basin (connected group of interior tiles) that no outlet drains: the best-scored candidate that
        /// receives from it. The outlets above are spread by count, so a basin cut off by a neck of coastal tiles (a peninsula, two
        /// landmasses joined by a strip of beach) can be left without one, and nothing in it can reach the sea.
        /// </summary>
        private void AddBasinOutlets(List<int> outlets, List<int> candidates, List<double> score, int minSpacing)
        {
            var n = Tiles.Length;
            var basin = new int[n];
            Array.Fill(basin, -1);
            var basins = 0;
            var stack = new Stack<int>();
            for (var i = 0; i < n; i++)
            {
                if (!Interior[i] || basin[i] != -1)
                {
                    continue;
                }

                basin[i] = basins;
                stack.Push(i);
                while (stack.Count > 0)
                {
                    var t = stack.Pop();
                    for (var d = 0; d < 6; d++)
                    {
                        var m = Neighbour[(t * 6) + d];
                        if (m >= 0 && Interior[m] && basin[m] == -1)
                        {
                            basin[m] = basins;
                            stack.Push(m);
                        }
                    }
                }

                basins++;
            }

            var drained = new bool[basins];
            void MarkDrained(int o)
            {
                for (var d = 0; d < 6; d++)
                {
                    var m = Neighbour[(o * 6) + d];
                    if (m >= 0 && Interior[m] && SeaAt[(o * 6) + ((d + 3) % 6)])
                    {
                        drained[basin[m]] = true;
                    }
                }
            }

            foreach (var o in outlets)
            {
                MarkDrained(o);
            }

            // The best candidate per basin it receives from (first in tile order on a tie). With a minimum spacing (version 2) a
            // candidate within it of an existing outlet is passed over, and a basin with no candidate left stays undrained.
            var receiving = new List<int>[basins];
            for (var b = 0; b < basins; b++)
            {
                receiving[b] = [];
            }

            for (var c = 0; c < candidates.Count; c++)
            {
                var o = candidates[c];
                for (var d = 0; d < 6; d++)
                {
                    var m = Neighbour[(o * 6) + d];
                    if (m >= 0 && Interior[m] && SeaAt[(o * 6) + ((d + 3) % 6)] && !receiving[basin[m]].Contains(c))
                    {
                        receiving[basin[m]].Add(c);
                    }
                }
            }

            for (var b = 0; b < basins; b++)
            {
                if (drained[b])
                {
                    continue;
                }

                var best = -1;
                foreach (var c in receiving[b])
                {
                    if (minSpacing > 0 && outlets.Any(x => HexCoord.Distance(Tiles[x], Tiles[candidates[c]]) < minSpacing))
                    {
                        continue;
                    }

                    if (best == -1 || score[c] > score[best])
                    {
                        best = c;
                    }
                }

                if (best == -1)
                {
                    continue;
                }

                var pick = candidates[best];
                outlets.Add(pick);
                MarkDrained(pick);
            }
        }
    }

    /// <summary>A binary min-heap on (priority, item); the item index breaks ties so pops are deterministic.</summary>
    private sealed class Heap
    {
        private readonly List<(double Priority, int Item)> items = [];

        public int Count => items.Count;

        private static bool Less((double Priority, int Item) a, (double Priority, int Item) b) =>
            a.Priority < b.Priority || (a.Priority == b.Priority && a.Item < b.Item);

        public void Push(double priority, int item)
        {
            items.Add((priority, item));
            var i = items.Count - 1;
            while (i > 0)
            {
                var parent = (i - 1) / 2;
                if (!Less(items[i], items[parent]))
                {
                    break;
                }

                (items[i], items[parent]) = (items[parent], items[i]);
                i = parent;
            }
        }

        public (double Priority, int Item) Pop()
        {
            var top = items[0];
            var last = items[^1];
            items.RemoveAt(items.Count - 1);
            if (items.Count > 0)
            {
                items[0] = last;
                var i = 0;
                while (true)
                {
                    var l = (2 * i) + 1;
                    var r = l + 1;
                    var m = i;
                    if (l < items.Count && Less(items[l], items[m]))
                    {
                        m = l;
                    }

                    if (r < items.Count && Less(items[r], items[m]))
                    {
                        m = r;
                    }

                    if (m == i)
                    {
                        break;
                    }

                    (items[i], items[m]) = (items[m], items[i]);
                    i = m;
                }
            }

            return top;
        }
    }

    /// <summary>
    /// Follows the drainage pointers from a spring to its outlet, after first looking for a
    /// nearby trunk to join (<see cref="SearchJunction"/>). Reaching a tile of an earlier river is
    /// a junction only where the art can draw it; otherwise the junction is searched again from
    /// there, and with none it runs on alone to the nearest free coast (a new mouth), or is dropped (null).
    /// </summary>
    private static List<HexCoord>? TraceDrainage(
        Drainage drainage,
        HexCoord spring,
        Claim?[] claims,
        bool[] onPath,
        WorldGenerationOptions options,
        out bool merged,
        int startIn = -1)
    {
        // Version 2: a course (down its trunk, when it joins one) never runs ShoreRunLimit tiles within two hexes of the sea; such a walk is not taken.
        bool Ok(List<HexCoord>? t, bool m) => t is null || drainage.NearSea is null || CourseShoreRun(drainage, t, m, claims) < ShoreRunLimit;

        // The meandering walk can box itself in; then the plain cheapest way is better than no river.
        if (drainage.MeanderSteer > 0.0)
        {
            var steered = TraceDrainage(drainage, spring, claims, onPath, options, out merged, startIn, steer: true);
            if (steered is not null && steered.Count >= options.MinRiverLength && Ok(steered, merged))
            {
                return steered;
            }
        }

        var plain = TraceDrainage(drainage, spring, claims, onPath, options, out merged, startIn, steer: false);
        return Ok(plain, merged) ? plain : null;
    }

    /// <summary>
    /// Version 2: the longest run of tiles within two hexes of the sea along a traced <paramref name="path"/>, followed on down the
    /// trunk it joins (the earlier rivers' claims) to the sea.
    /// </summary>
    private static int CourseShoreRun(Drainage drainage, List<HexCoord> path, bool merged, Claim?[] claims)
    {
        var run = 0;
        var best = 0;
        void Visit(int i)
        {
            run = drainage.NearSea![i] ? run + 1 : 0;
            best = Math.Max(best, run);
        }

        for (var k = 0; k < path.Count - (merged ? 1 : 0); k++)
        {
            Visit(drainage.Index[path[k]]);
        }

        if (merged)
        {
            var cur = drainage.Index[path[^1]];
            for (var guard = drainage.Tiles.Length; cur >= 0 && guard > 0; guard--)
            {
                Visit(cur);
                var o = claims[cur]!.Out;
                cur = o >= 0 ? drainage.Neighbour[(cur * 6) + o] : -1;
            }
        }

        return best;
    }

    private static List<HexCoord>? TraceDrainage(
        Drainage drainage,
        HexCoord spring,
        Claim?[] claims,
        bool[] onPath,
        WorldGenerationOptions options,
        out bool merged,
        int startIn,
        bool steer)
    {
        merged = false;
        var seed = drainage.Seed;
        var side = ValueNoise.Hash2(spring.Q, spring.R, seed + 113) < 0.5 ? 1 : -1;
        var stretch = 0;
        var stretchSpan = drainage.MeanderMaxStretch - drainage.MeanderMinStretch + 1;
        var left = drainage.MeanderMinStretch + (int)Math.Floor(ValueNoise.Hash2(spring.Q, spring.R, seed + 127) * stretchSpan);
        var len = left;
        var path = new List<HexCoord> { spring };
        var tiles = new List<int>();

        // Tiles beside the walk's own course up to the third to last tile: the next step may touch only the last two.
        var besideWalk = new bool[drainage.Tiles.Length];
        var current = drainage.Index[spring];
        tiles.Add(current);
        onPath[current] = true;
        try
        {
            var inDir = startIn;
            var guard = drainage.Tiles.Length * 2;
            Func<int, bool> taken = i => claims[i] is not null || onPath[i];
            var anyClaims = claims.Any(c => c is not null);

            if (anyClaims)
            {
                // Join a nearby trunk at a drawable Y unless that is much longer than running on alone.
                var route = SearchJunction(drainage, path, claims, onPath, drainage.BestOut(current, inDir, null).Cost + options.MergeSlack, options.MergeReach, options.RiverStreamBonus);
                if (route is not null)
                {
                    path.AddRange(route);
                    merged = true;
                    return path;
                }
            }

            while (guard-- > 0)
            {
                // Outlets are seeded head-on only (Dist is finite at an outlet just for arrivals with sea straight ahead)
                // and BestOut never offers an infinite state, so the walk can only end on an outlet as a delta.
                if (drainage.Outlet[current])
                {
                    return path;
                }

                var (naturalOut, naturalCost) = drainage.BestOut(current, inDir, null);
                if (naturalOut < 0)
                {
                    return null;
                }

                // The walk's own pick also keeps off earlier rivers; the junction searches are priced with the plain natural cost.
                var crowdClaims = anyClaims ? claims : null;
                var walkOut = crowdClaims is null ? drainage.BestOut(current, inDir, n => besideWalk[n]).Out : drainage.CrowdedOut(current, inDir, crowdClaims, besideWalk);
                if (walkOut < 0)
                {
                    // Every way on runs back beside the walk's own course.
                    return null;
                }

                var outDir = walkOut;
                if (steer && inDir >= 0)
                {
                    // Each stretch of the walk bends to one side through its middle half, then the side flips: the river arcs.
                    if (left <= 0)
                    {
                        side = -side;
                        stretch++;
                        left = drainage.MeanderMinStretch + (int)Math.Floor(ValueNoise.Hash2(spring.Q + (stretch * 7), spring.R, seed + 127) * stretchSpan);
                        len = left;
                    }

                    left--;
                    var at = len - 1 - left;
                    var bent = at >= len * 0.25 && at < len * 0.75;
                    var target = bent ? (((walkOut + side) % 6) + 6) % 6 : walkOut;
                    var steered = drainage.SteeredOut(current, inDir, target, onPath, besideWalk, crowdClaims);
                    if (steered >= 0)
                    {
                        outDir = steered;
                    }
                }

                var next = drainage.Neighbour[(current * 6) + outDir];

                // A free tile with no earlier river beside it is a plain step. Beside an earlier river (or onto one) the walk joins
                // it at a drawable Y if one is near, else runs on alone: a river never runs along another one.
                if (!taken(next) && (!anyClaims || Crowding(drainage, claims, next) == 0.0))
                {
                    Step(next, outDir);
                    continue;
                }

                if (claims[next] is { } claim)
                {
                    if (claim.Joinable && !drainage.Gorge[next] && RiverConfluence.IsRepresentable(claim.In1, (outDir + 3) % 6, claim.Out)
                        && TouchesOnlyJoin(drainage, claims, current, next, claim)
                        && TouchesOnlyJoin(drainage, claims, drainage.Index[path[0]], next, claim))
                    {
                        path.Add(drainage.Tiles[next]);
                        merged = true;
                        return path;
                    }
                }

                if (anyClaims)
                {
                    var route = SearchJunction(drainage, path, claims, onPath, naturalCost + options.MergeSlack, options.MergeReach, options.RiverStreamBonus);
                    if (route is not null)
                    {
                        path.AddRange(route);
                        merged = true;
                        return path;
                    }
                }

                if (anyClaims)
                {
                    // Next to an existing mouth naturalCost is ~0, so the slack above rejects every junction: join the trunk
                    // upstream whatever it costs rather than end a second river beside the first one's mouth.
                    var upstream = SearchJunction(drainage, path, claims, onPath, double.PositiveInfinity, options.MergeReach, options.RiverStreamBonus);
                    if (upstream is not null)
                    {
                        path.AddRange(upstream);
                        merged = true;
                        return path;
                    }
                }

                // No drawable junction: run on alone to the nearest free coast (a new mouth). Head-on mouths are rarer than
                // any coastal tile, so the reach is 10x MergeReach: at 3x about 2% more rivers found none and were dropped.
                var alone = SearchJunction(drainage, path, claims, onPath, double.PositiveInfinity, options.MergeReach * 10.0, 0.0, true, options.MinMouthSpacing);
                if (alone is not null)
                {
                    path.AddRange(alone);
                    return path;
                }

                return null;
            }

            return null;

            void Step(int to, int dir)
            {
                path.Add(drainage.Tiles[to]);
                tiles.Add(to);
                onPath[to] = true;
                if (path.Count >= 3)
                {
                    var older = drainage.Index[path[^3]];
                    for (var d = 0; d < 6; d++)
                    {
                        var nb = drainage.Adjacent[(older * 6) + d];
                        if (nb >= 0)
                        {
                            besideWalk[nb] = true;
                        }
                    }
                }

                current = to;
                inDir = (dir + 3) % 6;
            }
        }
        finally
        {
            foreach (var t in tiles)
            {
                onPath[t] = false;
            }
        }
    }

    /// <summary>
    /// The cheapest way for the walk (at its last tile) to join an earlier river at a Y the art
    /// can draw: a Dijkstra over (tile, arrival direction) states across free interior tiles,
    /// ending on a joinable trunk tile approached from a side its Y allows. A route is priced as
    /// its own cost plus the trunk's remaining cost to its outlet, and only counts when that is
    /// at most <paramref name="limit"/> (the walk's own way to an outlet plus the merge slack) and
    /// the route itself costs at most <paramref name="reach"/>, so a tributary joins a nearby trunk unless that would be much
    /// longer than running on alone. Returns the tiles to append (ending on the trunk tile), or
    /// null.
    /// </summary>
    private static List<HexCoord>? SearchJunction(
        Drainage drainage,
        List<HexCoord> path,
        Claim?[] claims,
        bool[] onPath,
        double limit,
        double reach,
        double riverStreamBonus,
        bool toMouth = false,
        int minMouthSpacing = 0)
    {
        // A new mouth keeps its distance from every existing sea mouth: all outlets (used or not) and the end of every committed river that reaches the sea.
        var mouths = new List<HexCoord>();
        if (toMouth && minMouthSpacing > 0)
        {
            for (var i = 0; i < drainage.Tiles.Length; i++)
            {
                if (drainage.Outlet[i] || (claims[i] is { Out: < 0, Spring: false }))
                {
                    mouths.Add(drainage.Tiles[i]);
                }
            }
        }

        // A route never runs back beside the walk's own course: tiles next to any earlier tile of it are off limits. Only the
        // last two tiles may be touched, and only by the first steps: the first route tile touches the last one, and a sharp
        // bend touches the tile before it (the first route tile) or the one after (the second).
        var besideOwn = new bool[drainage.Tiles.Length];
        var besideLast = new bool[drainage.Tiles.Length];
        var besideLast2 = new bool[drainage.Tiles.Length];
        for (var i = 0; i < path.Count; i++)
        {
            var pi = drainage.Index[path[i]];
            var mark = i == path.Count - 1 ? besideLast : i == path.Count - 2 ? besideLast2 : besideOwn;
            for (var d = 0; d < 6; d++)
            {
                var nb = drainage.Adjacent[(pi * 6) + d];
                if (nb >= 0)
                {
                    mark[nb] = true;
                }
            }
        }

        var first = drainage.Index[path[0]];
        var last = path[^1];
        var start = drainage.Index[last];
        var startIn = path.Count > 1 ? DirectionIndex(last, path[^2]) : -1;
        var startKey = (start * 6) + Math.Max(startIn, 0);
        var cost = new Dictionary<int, double> { [startKey] = 0.0 };
        var parent = new Dictionary<int, int> { [startKey] = -1 };
        var heap = new Heap();
        heap.Push(0.0, startKey);

        var depth = 0;
        bool TouchesOwn(int n) => besideOwn[n] || (depth > 1 && besideLast[n]) || (depth > 0 && besideLast2[n]);

        var found = false;
        var bestTotal = limit;
        var bestState = -1;
        var bestJunction = -1;
        while (heap.Count > 0)
        {
            var (d, state) = heap.Pop();
            if (d > cost[state] || d > bestTotal || d > reach)
            {
                continue;
            }

            var tile = state / 6;
            var inDir = state == startKey ? startIn : state % 6;
            depth = state == startKey ? 0 : parent[state] == startKey ? 1 : 2;

            // A tile beside an earlier river is only ever the final approach of a junction: it may join, never run on.
            var approachOnly = !toMouth && state != startKey && drainage.ClaimedAround(tile, claims) > 0;
            for (var dir = 0; dir < 6; dir++)
            {
                var turn = drainage.TurnCost(inDir, dir);
                var n = drainage.Neighbour[(tile * 6) + dir];
                if (turn < 0 || n < 0 || !drainage.AllowedOut(tile, inDir, dir))
                {
                    continue;
                }

                // A gorge is entered across a gorge edge only (and left by the other one).
                if (drainage.Gorge[n] && drainage.GorgeOut[(n * 6) + ((dir + 3) % 6)] < 0)
                {
                    continue;
                }

                if (toMouth)
                {
                    // Alone to the sea: any free coastal tile with sea straight ahead is a new mouth.
                    if (claims[n] is not null || onPath[n] || TouchesOwn(n) || drainage.ClaimedAround(n, claims) > 0)
                    {
                        continue;
                    }

                    if (!drainage.Interior[n])
                    {
                        // A new mouth must be head-on too: the sea straight ahead of the step.
                        if (!drainage.SeaAt[(n * 6) + dir])
                        {
                            continue;
                        }

                        if (TooCloseToMouth(drainage.Tiles[n], mouths, minMouthSpacing))
                        {
                            continue;
                        }

                        var total = d + turn + drainage.Step[n] + drainage.Edge[(tile * 6) + dir];
                        if (!found || total < bestTotal)
                        {
                            found = true;
                            bestTotal = total;
                            bestState = state;
                            bestJunction = n;
                        }

                        continue;
                    }
                }
                else if (claims[n] is { } claim)
                {
                    if (!claim.Joinable || drainage.Gorge[n] || !RiverConfluence.IsRepresentable(claim.In1, (dir + 3) % 6, claim.Out))
                    {
                        continue;
                    }

                    // The approach tile (and the spring) may touch the trunk only at the join: its tile and the tiles right before and after it.
                    if (!TouchesOnlyJoin(drainage, claims, tile, n, claim) || !TouchesOnlyJoin(drainage, claims, first, n, claim))
                    {
                        continue;
                    }

                    var total = d + turn + drainage.Step[n] + drainage.Edge[(tile * 6) + dir] + drainage.Dist[(n * 6) + claim.In1];

                    // A stream reaching a river trunk prefers the wide Y: the river-stream Y needs no widening first.
                    var preferred = claim.Downstream && RiverConfluence.Classify(claim.In1, (dir + 3) % 6, claim.Out) == ConfluenceKind.Wide
                        ? total - riverStreamBonus
                        : total;
                    if (total <= limit && (!found || preferred < bestTotal))
                    {
                        found = true;
                        bestTotal = preferred;
                        bestState = state;
                        bestJunction = n;
                    }

                    continue;
                }

                if (approachOnly || !drainage.Interior[n] || onPath[n] || claims[n] is not null || TouchesOwn(n)
                    || (toMouth && drainage.ClaimedAround(n, claims) > 0))
                {
                    continue;
                }

                var key = (n * 6) + ((dir + 3) % 6);
                var nd = d + turn + drainage.Step[n] + drainage.Edge[(tile * 6) + dir];
                if (nd <= reach && (!cost.TryGetValue(key, out var known) || nd < known))
                {
                    cost[key] = nd;
                    parent[key] = state;
                    heap.Push(nd, key);
                }
            }
        }

        if (!found)
        {
            return null;
        }

        var route = new List<HexCoord> { drainage.Tiles[bestJunction] };
        for (var cur = bestState; cur >= 0 && cur != startKey; cur = parent[cur])
        {
            route.Insert(0, drainage.Tiles[cur / 6]);
        }

        // A shortest route in state space can, rarely, cross its own tile in another state, or fold back beside the walk or itself.
        if (route.Distinct().Count() != route.Count)
        {
            return null;
        }

        var along = new Dictionary<HexCoord, int>();
        foreach (var c in path.Concat(route))
        {
            along[c] = along.Count;
        }

        // The water goes on down the trunk: the tile after the join counts as part of the course.
        if (!toMouth && claims[bestJunction]!.Out is >= 0 and var trunkOut && drainage.Neighbour[(bestJunction * 6) + trunkOut] is >= 0 and var afterTile)
        {
            along.TryAdd(drainage.Tiles[afterTile], along.Count);
        }

        foreach (var (c, i) in along)
        {
            foreach (var nb in c.Neighbours())
            {
                if (along.TryGetValue(nb, out var j) && j > i + 2)
                {
                    return null;
                }
            }
        }

        return route;
    }

    /// <summary>Whether every earlier-river neighbour of the approach <paramref name="tile"/> is the joined trunk tile or the one before or after it.</summary>
    private static bool TouchesOnlyJoin(Drainage drainage, Claim?[] claims, int tile, int joined, Claim claim)
    {
        var before = drainage.Adjacent[(joined * 6) + claim.In1];
        var after = drainage.Adjacent[(joined * 6) + claim.Out];
        for (var d = 0; d < 6; d++)
        {
            var c = drainage.Adjacent[(tile * 6) + d];
            if (c >= 0 && claims[c] is not null && c != joined && c != before && c != after)
            {
                return false;
            }
        }

        return true;
    }

    private static bool TooCloseToMouth(HexCoord tile, List<HexCoord> mouths, int spacing)
    {
        foreach (var m in mouths)
        {
            if (HexCoord.Distance(tile, m) < spacing)
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>Extra cost of a tile beside an earlier river on a walk that is not joining it: keeps rivers that run on alone from hugging one another.</summary>
    private static double Crowding(Drainage drainage, Claim?[] claims, int tile)
    {
        var crowding = 0.0;
        for (var d = 0; d < 6; d++)
        {
            var n = drainage.Adjacent[(tile * 6) + d];
            if (n >= 0 && claims[n] is not null)
            {
                crowding += CrowdingCost;
            }
        }

        return crowding;
    }

    private const double CrowdingCost = 2.0;

    /// <summary>
    /// Spring candidates: mountain tiles of clusters of at least two that sit on a range edge (a
    /// non-mountain land neighbour) and do not touch the sea (falling back to any mountain tile
    /// of such a cluster that does not touch the sea).
    /// </summary>
    private static List<HexCoord> SpringCandidates(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land,
        HashSet<HexCoord> islandLand)
    {
        var strict = new List<HexCoord>();
        var loose = new List<HexCoord>();
        foreach (var cluster in ClusterMountains(islandTiles, land))
        {
            if (cluster.Count < 2)
            {
                continue;
            }

            foreach (var tile in cluster)
            {
                var seaAdjacent = false;
                var rangeEdge = false;
                foreach (var n in tile.Neighbours())
                {
                    if (!islandLand.Contains(n))
                    {
                        seaAdjacent = true;
                        break;
                    }

                    if (land[n] != Terrain.Mountain)
                    {
                        rangeEdge = true;
                    }
                }

                if (seaAdjacent)
                {
                    continue;
                }

                loose.Add(tile);
                if (rangeEdge)
                {
                    strict.Add(tile);
                }
            }
        }

        return strict.Count > 0 ? strict : loose;
    }

    /// <summary>How many springs an island of this size gets: <c>round(land / RiverTilesPerSpring)</c>, at least 1, at most <see cref="WorldGenerationOptions.MaxSpringsPerIsland"/>.</summary>
    internal static int PlannedSprings(int islandTileCount, WorldGenerationOptions options) =>
        Math.Clamp((int)Math.Floor((islandTileCount / (double)options.RiverTilesPerSpring) + 0.5), 1, options.MaxSpringsPerIsland);

    /// <summary>
    /// Springs by farthest-point sampling over the candidates the drainage field can carry to an
    /// outlet. The first is the most inland candidate; each next one maximises its distance to
    /// the springs already chosen, until <c>K</c> springs or the best is closer than
    /// <see cref="WorldGenerationOptions.MinSpringSpacing"/>.
    /// </summary>
    private static List<HexCoord> PickSprings(
        List<HexCoord> allCandidates,
        int islandTileCount,
        Func<HexCoord, double?> depthAt,
        Drainage drainage,
        WorldGenerationOptions options,
        int seed)
    {
        // Version 2: a slot whose plain way to the sea runs along the coast is passed over, so another slot gets the river.
        var candidates = allCandidates
            .Where(c => drainage.BestOut(drainage.Index[c], -1, null).Out >= 0 && (drainage.NearSea is null || drainage.ShoreRun(drainage.Index[c]) < ShoreRunLimit))
            .OrderBy(c => c.Q)
            .ThenBy(c => c.R)
            .ToList();
        var springs = new List<HexCoord>();
        if (candidates.Count == 0)
        {
            return springs;
        }

        var hash = new double[candidates.Count];
        for (var i = 0; i < candidates.Count; i++)
        {
            hash[i] = ValueNoise.Hash2(candidates[i].Q, candidates[i].R, seed + 41);
        }

        var k = PlannedSprings(islandTileCount, options);

        var first = 0;
        var firstDepth = depthAt(candidates[0]) ?? 0.0;
        for (var i = 1; i < candidates.Count; i++)
        {
            var d = depthAt(candidates[i]) ?? 0.0;
            if (d < firstDepth || (d == firstDepth && hash[i] > hash[first]))
            {
                first = i;
                firstDepth = d;
            }
        }

        springs.Add(candidates[first]);
        var minDistance = new int[candidates.Count];
        for (var i = 0; i < candidates.Count; i++)
        {
            minDistance[i] = HexCoord.Distance(candidates[i], candidates[first]);
        }

        while (springs.Count < k)
        {
            var best = -1;
            for (var i = 0; i < candidates.Count; i++)
            {
                if (best < 0 || minDistance[i] > minDistance[best]
                    || (minDistance[i] == minDistance[best] && hash[i] > hash[best]))
                {
                    best = i;
                }
            }

            if (minDistance[best] < options.MinSpringSpacing || minDistance[best] == 0)
            {
                break;
            }

            springs.Add(candidates[best]);
            for (var i = 0; i < candidates.Count; i++)
            {
                minDistance[i] = Math.Min(minDistance[i], HexCoord.Distance(candidates[i], candidates[best]));
            }
        }

        return springs;
    }

    /// <summary>Connected groups of mountain tiles within one island (mountain-to-mountain adjacency only).</summary>
    private static List<List<HexCoord>> ClusterMountains(
        IReadOnlyList<HexCoord> islandTiles,
        Dictionary<HexCoord, Terrain> land)
    {
        var mountains = new HashSet<HexCoord>();
        foreach (var tile in islandTiles)
        {
            if (land[tile] == Terrain.Mountain)
            {
                mountains.Add(tile);
            }
        }

        var visited = new HashSet<HexCoord>();
        var clusters = new List<List<HexCoord>>();

        // Sorted scan order keeps cluster (and therefore spring) assignment
        // stable for a given seed, the same reasoning WorldGenerator.Generate
        // applies to island indices.
        foreach (var start in mountains.OrderBy(c => c.Q).ThenBy(c => c.R))
        {
            if (!visited.Add(start))
            {
                continue;
            }

            var cluster = new List<HexCoord>();
            var pending = new Stack<HexCoord>();
            pending.Push(start);

            while (pending.TryPop(out var coord))
            {
                cluster.Add(coord);
                foreach (var neighbour in coord.Neighbours())
                {
                    if (mountains.Contains(neighbour) && visited.Add(neighbour))
                    {
                        pending.Push(neighbour);
                    }
                }
            }

            clusters.Add(cluster);
        }

        return clusters;
    }

    /// <summary>The highest seed-hash-scored tile in a qualifying cluster.</summary>
    private static HexCoord PickSpring(List<HexCoord> cluster, int seed)
    {
        var best = cluster[0];
        var bestScore = -1.0;

        foreach (var coord in cluster.OrderBy(c => c.Q).ThenBy(c => c.R))
        {
            var score = ValueNoise.Hash2(coord.Q, coord.R, seed + 41);
            if (score > bestScore)
            {
                bestScore = score;
                best = coord;
            }
        }

        return best;
    }

    /// <summary>
    /// Walks from a spring toward the coast: prefers stepping to a
    /// non-decreasing-depth neighbour, scored by depth plus a meander noise
    /// term, and stops the step *before* it would leave land, so the last
    /// tile in the path is always the river's mouth. Once the walk already
    /// has an inflow direction, a step that would turn 120° off
    /// straight-ahead (a <see cref="RiverTileShape.Bend60"/> tile) is a legal
    /// candidate, just scored down by
    /// <see cref="WorldGenerationOptions.SharpBendPenalty"/> so it stays
    /// rarer than a straight continuation or the gentler 60°-off
    /// <see cref="RiverTileShape.Bend"/> curve (see
    /// <c>docs/design/river-generation.md</c>).
    /// </summary>
    /// <remarks>
    /// The non-decreasing-depth rule is a preference, not a hard constraint:
    /// when every non-decreasing-depth neighbour is a dead end (already
    /// visited by this walk, or itself only leads to dead ends), the walk
    /// backtracks and falls back to a lower-depth neighbour instead of
    /// stopping short of the coast. Without this, a local dip in the depth
    /// field strands the river mid-island with no route out, and it still
    /// gets classified as a <see cref="RiverTileShape.Mouth"/> tile even
    /// though it never touches the sea. <paramref name="reachedSea"/> is
    /// <see langword="false"/> only when no route to the coast exists at
    /// all (or the backtracking budget below is exhausted), in which case
    /// the caller discards the path.
    /// </remarks>
    private static List<HexCoord> TracePath(
        HexCoord spring,
        HashSet<HexCoord> islandLand,
        Func<HexCoord, double?> depthAt,
        Func<HexCoord, bool> isLand,
        WorldGenerationOptions options,
        int seed,
        out TraceOutcome outcome)
    {
        var path = new List<HexCoord> { spring };
        var visited = new HashSet<HexCoord> { spring };
        var frames = new Stack<TraceFrame>();
        frames.Push(new TraceFrame(BuildCandidates(spring, path, islandLand, visited, depthAt, options, seed)));

        // Each tile's candidate list is built once, when it's pushed, and
        // every candidate in it is consumed at most once before the frame is
        // popped — so total work is bounded by edges in the island's tile
        // graph, not exponential. This cap is a defensive backstop against
        // any pathological island shape, not the normal exit path.
        var budget = islandLand.Count * 8;

        while (frames.Count > 0 && budget-- > 0)
        {
            var current = path[^1];
            if (TouchesSea(current, isLand))
            {
                outcome = TraceOutcome.Sea;
                return path;
            }

            var frame = frames.Peek();
            if (frame.NextIndex >= frame.Candidates.Count)
            {
                // Dead end: no candidate from here leads anywhere new.
                // Backtrack — unvisit this tile so a different branch from
                // its parent can still route through it.
                frames.Pop();
                visited.Remove(current);
                path.RemoveAt(path.Count - 1);
                continue;
            }

            var next = frame.Candidates[frame.NextIndex++];
            if (!visited.Add(next))
            {
                continue;
            }

            path.Add(next);
            frames.Push(new TraceFrame(BuildCandidates(next, path, islandLand, visited, depthAt, options, seed)));
        }

        outcome = TraceOutcome.Failed;
        return path;
    }

    /// <summary>
    /// A tile "touches the sea" when at least one of its neighbours is not
    /// land, per <paramref name="isLand"/> — a green island's own
    /// <c>sampler.IsLand</c>, or a wasted island's own land set (since
    /// <c>TerrainAt</c> reports wasted land as Sea).
    /// </summary>
    private static bool TouchesSea(HexCoord tile, Func<HexCoord, bool> isLand)
    {
        foreach (var neighbour in tile.Neighbours())
        {
            if (!isLand(neighbour))
            {
                return true;
            }
        }

        return false;
    }

    private sealed class TraceFrame(List<HexCoord> candidates)
    {
        public List<HexCoord> Candidates { get; } = candidates;
        public int NextIndex { get; set; }
    }

    /// <summary>
    /// Unvisited land neighbours of <paramref name="tile"/>, non-decreasing-depth
    /// candidates first (ordered best score to worst), then lower-depth
    /// fallback candidates (also best score to worst) — so the walk only
    /// ever reaches for a downhill step once every uphill/flat option is
    /// exhausted or has backtracked out as a dead end.
    /// </summary>
    private static List<HexCoord> BuildCandidates(
        HexCoord tile,
        List<HexCoord> path,
        HashSet<HexCoord> islandLand,
        HashSet<HexCoord> visited,
        Func<HexCoord, double?> depthAt,
        WorldGenerationOptions options,
        int seed)
    {
        var neighbours = tile.Neighbours();

        // The two candidate directions a 120°-off-straight-ahead turn would
        // take, once there's a previous tile to measure "straight ahead"
        // from — scored down below rather than excluded, so a Bend60 tile
        // stays possible but rarer. The direction straight back to that
        // previous tile is excluded anyway by the `visited` check below.
        int? sharpTurnA = null;
        int? sharpTurnB = null;
        if (path.Count >= 2)
        {
            var inIndex = DirectionIndex(tile, path[^2]);
            var straightAhead = (inIndex + 3) % 6;
            sharpTurnA = (straightAhead + 2) % 6;
            sharpTurnB = (straightAhead + 4) % 6;
        }

        var currentDepth = depthAt(tile) ?? 0.0;
        var forward = new List<(HexCoord Coord, double Score)>();
        var fallback = new List<(HexCoord Coord, double Score)>();

        for (var i = 0; i < neighbours.Length; i++)
        {
            var neighbour = neighbours[i];
            if (!islandLand.Contains(neighbour) || visited.Contains(neighbour))
            {
                continue;
            }

            var depth = depthAt(neighbour);
            if (depth is null)
            {
                continue;
            }

            var noise = ValueNoise.Hash2(neighbour.Q, neighbour.R, seed + 43);
            var score = depth.Value + (options.RiverMeanderWeight * noise);
            if (i == sharpTurnA || i == sharpTurnB)
            {
                score -= options.SharpBendPenalty;
            }

            (depth.Value >= currentDepth ? forward : fallback).Add((neighbour, score));
        }

        forward.Sort((a, b) => b.Score.CompareTo(a.Score));
        fallback.Sort((a, b) => b.Score.CompareTo(a.Score));

        var candidates = new List<HexCoord>(forward.Count + fallback.Count);
        candidates.AddRange(forward.Select(c => c.Coord));
        candidates.AddRange(fallback.Select(c => c.Coord));
        return candidates;
    }

    /// <summary>
    /// Deterministic-priority pass over independently-traced paths: the
    /// first two to reach a tile share it (a confluence); a path is
    /// truncated the moment it reaches a tile already claimed twice, and
    /// discarded if that leaves it under the minimum length.
    /// </summary>
    private static List<List<HexCoord>> ResolveCollisions(
        List<List<HexCoord>> paths,
        WorldGenerationOptions options,
        bool allowConfluence)
    {
        var ordered = paths.OrderBy(p => p[0].Q).ThenBy(p => p[0].R).ToList();
        var claimCount = new Dictionary<HexCoord, int>();
        var survivors = new List<List<HexCoord>>();

        foreach (var path in ordered)
        {
            if (!allowConfluence)
            {
                // Lava streams never merge, never share a tile: a path that
                // reaches any tile an earlier path already claimed is
                // dropped entirely rather than truncated into a confluence.
                if (path.Any(tile => claimCount.ContainsKey(tile)))
                {
                    continue;
                }

                if (path.Count < options.MinRiverLength)
                {
                    continue;
                }

                foreach (var tile in path)
                {
                    claimCount[tile] = 1;
                }

                survivors.Add(path);
                continue;
            }

            var truncated = new List<HexCoord>();

            foreach (var tile in path)
            {
                var count = claimCount.GetValueOrDefault(tile);
                if (count >= 2)
                {
                    break;
                }

                truncated.Add(tile);
                claimCount[tile] = count + 1;

                if (count >= 1)
                {
                    // This tile just became a confluence: this path merges
                    // into whichever path already owns it rather than
                    // continuing past it as an independent line.
                    break;
                }
            }

            if (truncated.Count >= options.MinRiverLength)
            {
                survivors.Add(truncated);
            }
        }

        return survivors;
    }

    private static List<Node> BuildRiverTiles(BogPaths bp) => BuildRiverTiles(bp.Paths, bp.ForcedOut, bp.BogIn);

    private static List<Node> BuildRiverTiles(
        List<List<HexCoord>> paths,
        Dictionary<HexCoord, int>? forcedOut = null,
        Dictionary<HexCoord, int>? bogIn = null)
    {
        var inDirections = new Dictionary<HexCoord, List<TileOrientation>>();
        var outDirection = new Dictionary<HexCoord, TileOrientation>();
        var allTiles = new HashSet<HexCoord>();

        foreach (var path in paths)
        {
            for (var i = 0; i < path.Count; i++)
            {
                var tile = path[i];
                allTiles.Add(tile);

                if (i > 0)
                {
                    var previous = path[i - 1];
                    var direction = (TileOrientation)DirectionIndex(tile, previous);
                    if (!inDirections.TryGetValue(tile, out var list))
                    {
                        list = [];
                        inDirections[tile] = list;
                    }

                    list.Add(direction);
                }

                if (i < path.Count - 1)
                {
                    var next = path[i + 1];
                    outDirection[tile] = (TileOrientation)DirectionIndex(tile, next);
                }
            }
        }

        // A river handing its water to a bog creek flows out toward it; one coming out of a creek flows in from it.
        if (forcedOut is not null)
        {
            foreach (var kv in forcedOut)
            {
                if (allTiles.Contains(kv.Key))
                {
                    outDirection[kv.Key] = (TileOrientation)kv.Value;
                }
            }
        }

        if (bogIn is not null)
        {
            foreach (var kv in bogIn)
            {
                if (!allTiles.Contains(kv.Key))
                {
                    continue;
                }

                if (!inDirections.TryGetValue(kv.Key, out var list))
                {
                    list = [];
                    inDirections[kv.Key] = list;
                }

                list.Add((TileOrientation)kv.Value);
            }
        }

        var result = new List<Node>();
        foreach (var tile in allTiles.OrderBy(t => t.Q).ThenBy(t => t.R))
        {
            var ins = inDirections.TryGetValue(tile, out var list) ? list.Select(d => (int)d).ToList() : [];
            var hasOut = outDirection.TryGetValue(tile, out var outDir);
            var outIndex = hasOut ? (int)outDir : -1;
            result.Add(new Node(tile, ShapeOf(ins, outIndex), ins, outIndex) { BogIn = bogIn is not null && bogIn.ContainsKey(tile) });
        }

        return result;
    }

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

        // 0 degrees: continues straight through. 60 either side: a gentle Bend. 120 either
        // side: the sharper Bend60.
        var opposite = (ins[0] + 3) % 6;
        var turn = Math.Min((outDir - opposite + 6) % 6, (opposite - outDir + 6) % 6);
        return turn switch
        {
            0 => RiverTileShape.Straight,
            2 => RiverTileShape.Bend60,
            _ => RiverTileShape.Bend,
        };
    }

    /// <summary>A traced river hex on its way to becoming a <see cref="RiverTile"/>.</summary>
    private sealed class Node(HexCoord coord, RiverTileShape shape, List<int> ins, int outDir)
    {
        public HexCoord Coord { get; } = coord;
        public RiverTileShape Shape { get; set; } = shape;
        public List<int> Ins { get; } = ins;
        public int Out { get; } = outDir;
        public RiverWidth Width { get; set; } = RiverWidth.River;
        public bool OutRiver { get; set; }
        public bool Removed { get; set; }

        /// <summary>The (single) inflow comes out of a bog creek, not out of another river tile.</summary>
        public bool BogIn { get; set; }

        public RiverTile ToTile(RiverWidth width) => new(
            Coord,
            Shape,
            Ins.Select(d => (TileOrientation)d).ToList(),
            Out >= 0 ? (TileOrientation)Out : null,
            width);
    }

    /// <summary>
    /// Assigns each tile's width. Every tile starts as a stream; two streams meeting widen at
    /// the Y (smallwide Y, river below); a branch that must arrive at river width (the sea
    /// mouth, a confluence with a river) widens on a Straight tile chosen by hash from the
    /// second half of its stream run, and is truncated when that half has none.
    /// </summary>
    /// <param name="touchesRange">Version 2: whether a tile has a closed mountain beside it. River-width water there would close the
    /// land between the river and the range, so a widening goes below the chain's last such tile where it can.</param>
    private static List<RiverTile> AssignWidths(
        List<Node> nodes, int seed, RiverStats? stats, HashSet<HexCoord>? requireRiver = null, Func<HexCoord, bool>? touchesRange = null)
    {
        var byCoord = nodes.ToDictionary(n => n.Coord);

        // A tile fed by a bog creek starts a river-width run: the creek is river width.
        var pending = nodes.ToDictionary(n => n.Coord, n => n.Ins.Count - (n.BogIn ? 1 : 0));
        var queue = new Queue<Node>(nodes.Where(n => n.Ins.Count - (n.BogIn ? 1 : 0) == 0));

        Node Upstream(Node n, int dir) => byCoord[n.Coord + HexCoord.Directions[dir]];

        // The pure stream run ending at `last`, spring first.
        List<Node> Chain(Node last)
        {
            var chain = new List<Node>();
            var cur = last;
            while (true)
            {
                chain.Add(cur);
                if (cur.Ins.Count == 0 || cur.BogIn)
                {
                    break;
                }

                cur = Upstream(cur, cur.Ins[0]);
            }

            chain.Reverse();
            return chain;
        }

        // The Straight tiles of the chain from index `from` on.
        static List<int> StraightsFrom(List<Node> chain, int from)
        {
            var candidates = new List<int>();
            for (var i = from; i < chain.Count; i++)
            {
                if (chain[i].Shape == RiverTileShape.Straight)
                {
                    candidates.Add(i);
                }
            }

            return candidates;
        }

        // Widens somewhere in the second half of the chain; false when no Straight tile lives there. Version 2: below the chain's
        // last tile beside a range when the second half has a Straight tile there.
        bool TryWiden(List<Node> chain, HexCoord requirement)
        {
            var half = Math.Max(1, (chain.Count + 1) / 2);
            var lastBesideRange = 0;
            if (touchesRange is not null)
            {
                for (var i = 0; i < chain.Count; i++)
                {
                    if (touchesRange(chain[i].Coord))
                    {
                        lastBesideRange = i;
                    }
                }
            }

            var candidates = StraightsFrom(chain, Math.Max(half, lastBesideRange));
            if (candidates.Count == 0)
            {
                candidates = StraightsFrom(chain, half);
            }

            if (candidates.Count == 0)
            {
                return false;
            }

            WidenAt(chain, candidates[(int)Math.Floor(ValueNoise.Hash2(requirement.Q, requirement.R, seed + 47) * candidates.Count)]);
            return true;
        }

        // Widens on the Straight tile nearest the end of the chain (never the spring); false when there is none.
        bool TryWidenNearest(List<Node> chain)
        {
            for (var i = chain.Count - 1; i >= 1; i--)
            {
                if (chain[i].Shape == RiverTileShape.Straight)
                {
                    WidenAt(chain, i);
                    return true;
                }
            }

            return false;
        }

        // The tile at `pick` widens; every tile after it is river width.
        void WidenAt(List<Node> chain, int pick)
        {
            chain[pick].Width = RiverWidth.Widen;
            chain[pick].OutRiver = true;
            for (var i = pick + 1; i < chain.Count; i++)
            {
                chain[i].Width = RiverWidth.River;
                chain[i].OutRiver = true;
            }

            if (stats is not null)
            {
                stats.Widenings++;
            }
        }

        void Remove(List<Node> chain)
        {
            foreach (var n in chain)
            {
                n.Removed = true;
            }
        }

        while (queue.Count > 0)
        {
            var v = queue.Dequeue();
            if (v.BogIn)
            {
                v.Width = RiverWidth.River;
                v.OutRiver = true;
            }
            else
            switch (v.Shape)
            {
                case RiverTileShape.Spring:
                    v.Width = RiverWidth.Stream;
                    v.OutRiver = false;
                    break;

                case RiverTileShape.Confluence:
                {
                    var a = Upstream(v, v.Ins[0]);
                    var b = Upstream(v, v.Ins[1]);
                    if (!a.OutRiver && !b.OutRiver)
                    {
                        v.Width = RiverWidth.Widen;
                        v.OutRiver = true;
                        if (stats is not null)
                        {
                            stats.Widenings++;
                        }
                    }
                    else if (a.OutRiver && b.OutRiver)
                    {
                        v.Width = RiverWidth.River;
                        v.OutRiver = true;
                    }
                    else if (v.Out >= 0 && RiverConfluence.Classify(v.Ins[0], v.Ins[1], v.Out) == ConfluenceKind.Wide)
                    {
                        // A stream joining a river at the wide Y: the river-stream Y, no widening needed.
                        // The stream inflow is stored first so the renderer can orient the tributary art
                        // (rivertile_smallwide_bend120_tributary) by it.
                        v.Width = RiverWidth.RiverStream;
                        v.OutRiver = true;
                        if (a.OutRiver)
                        {
                            (v.Ins[0], v.Ins[1]) = (v.Ins[1], v.Ins[0]);
                        }

                        if (stats is not null)
                        {
                            stats.RiverStreamJoins++;
                        }
                    }
                    else
                    {
                        var (streamBranch, streamDir, riverBranch) = a.OutRiver ? (b, v.Ins[1], a) : (a, v.Ins[0], b);
                        var chain = Chain(streamBranch);
                        if (TryWiden(chain, v.Coord))
                        {
                            v.Width = RiverWidth.River;
                        }
                        else
                        {
                            // No straight tile to widen on: the branch is dropped up to where it would join,
                            // and this tile carries on as a plain tile of the river.
                            Remove(chain);
                            v.Ins.Remove(streamDir);
                            v.Shape = ShapeOf(v.Ins, v.Out);
                            v.Width = RiverWidth.River;
                            if (stats is not null)
                            {
                                stats.TruncatedBranches++;
                            }
                        }

                        v.OutRiver = true;
                    }

                    break;
                }

                case RiverTileShape.Mouth:
                {
                    var up = Upstream(v, v.Ins[0]);
                    if (up.OutRiver)
                    {
                        v.Width = RiverWidth.River;
                        v.OutRiver = true;
                    }
                    else
                    {
                        var chain = Chain(up);
                        if (TryWiden(chain, v.Coord))
                        {
                            v.Width = RiverWidth.River;
                        }
                        else if (TryWidenNearest(chain))
                        {
                            // Never on the mouth itself: the nearest straight tile upstream carries the widening.
                            v.Width = RiverWidth.River;
                        }
                        else
                        {
                            chain.Add(v);
                            Remove(chain);
                            if (stats is not null)
                            {
                                stats.DroppedRivers++;
                            }
                        }

                        v.OutRiver = true;
                    }

                    break;
                }

                default:
                {
                    var up = Upstream(v, v.Ins[0]);
                    v.Width = up.OutRiver ? RiverWidth.River : RiverWidth.Stream;
                    v.OutRiver = up.OutRiver;

                    // A river handing its water to a bog creek must be river width there: widen upstream, or drop the branch.
                    if (!v.OutRiver && requireRiver is not null && requireRiver.Contains(v.Coord))
                    {
                        var chain = Chain(v);
                        if (!TryWiden(chain, v.Coord))
                        {
                            Remove(chain);
                        }
                    }

                    break;
                }
            }

            // A tile that hands its water to a bog creek has no next river tile.
            if (v.Out >= 0 && !v.Removed && byCoord.TryGetValue(v.Coord + HexCoord.Directions[v.Out], out var next))
            {
                if (--pending[next.Coord] == 0)
                {
                    queue.Enqueue(next);
                }
            }
        }

        return nodes.Where(n => !n.Removed).Select(n => n.ToTile(n.Width)).ToList();
    }

    /// <summary>The direction index (0-5, matching <see cref="TileOrientation"/>) from one hex to an adjacent one.</summary>
    private static int DirectionIndex(HexCoord from, HexCoord to)
    {
        var neighbours = from.Neighbours();
        for (var i = 0; i < neighbours.Length; i++)
        {
            if (neighbours[i] == to)
            {
                return i;
            }
        }

        throw new InvalidOperationException($"{to} is not a neighbour of {from}");
    }
}
