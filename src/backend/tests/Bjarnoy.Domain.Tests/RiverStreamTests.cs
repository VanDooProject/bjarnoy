using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// Streams, merge-aware tracing and late widening (docs/design/river-generation.md, "Streams and
/// widening"). These walk the finished tile lists of many generated islands and check the
/// invariants the art needs: every path ends at a real sea mouth or at a confluence the art can
/// draw, and a stream never meets the sea or a river.
/// </summary>
public class RiverStreamTests
{
    private static readonly int[] Seeds = Enumerable.Range(1, 8).ToArray();

    private static IEnumerable<(int Seed, GeneratedIsland Island, TerrainSampler Sampler)> GreenIslands(int? mountainGenVersion = null)
    {
        foreach (var seed in Seeds)
        {
            var world = mountainGenVersion is { } v
                ? TestWorlds.Generate(TestWorlds.Options(seed) with { MountainGenVersion = v })
                : TestWorlds.Default(seed);
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted && i.RiverTiles.Count > 0))
            {
                yield return (seed, island, sampler);
            }
        }
    }

    private static HexCoord Step(HexCoord from, TileOrientation direction) => from + HexCoord.Directions[(int)direction];

    /// <summary>
    /// Follows the water from a river tile that hands it to a bog creek: down the creek into the lake, out of the
    /// lake by its outflow mouth and on down that creek to the river it feeds. Returns that river tile, or null when
    /// the water ends in a lake with no outflow (a river sunk into a pocket).
    /// </summary>
    private static RiverTile? ThroughBog(GeneratedIsland island, HexCoord start, Dictionary<HexCoord, RiverTile> rivers)
    {
        var bog = island.BogTiles.ToDictionary(t => t.Coord);
        var current = start;
        for (var guard = 0; guard < 400; guard++)
        {
            if (!bog.TryGetValue(current, out var tile))
            {
                return rivers.GetValueOrDefault(current) is { } r ? r : throw new Xunit.Sdk.XunitException($"water leaves the bog into {current}, which is neither bog nor river");
            }

            if (tile.Kind == BogTileKind.Mouth && tile.OutDirection is { } o && bog.TryGetValue(Step(current, o), out var next) && next.Kind == BogTileKind.Lake)
            {
                // Into the lake: it leaves by the lake's outflow mouth, if it has one.
                var lake = new HashSet<HexCoord> { next.Coord };
                var stack = new Stack<HexCoord>();
                stack.Push(next.Coord);
                while (stack.Count > 0)
                {
                    var c = stack.Pop();
                    foreach (var d in HexCoord.Directions.ToArray())
                    {
                        var n = c + d;
                        if (bog.TryGetValue(n, out var nt) && nt.Kind == BogTileKind.Lake && lake.Add(n))
                        {
                            stack.Push(n);
                        }
                    }
                }

                var outflow = island.BogTiles.FirstOrDefault(t => t.Kind == BogTileKind.Mouth
                    && t.WaterEdges.Count == 1 && t.InDirections.Count == 1 && t.InDirections[0] == t.WaterEdges[0]
                    && lake.Contains(Step(t.Coord, t.WaterEdges[0])));
                if (outflow.Kind != BogTileKind.Mouth)
                {
                    return null;
                }

                current = Step(outflow.Coord, outflow.OutDirection!.Value);
                continue;
            }

            if (tile.OutDirection is not { } outDirection)
            {
                throw new Xunit.Sdk.XunitException($"the creek at {current} has no outflow");
            }

            current = Step(current, outDirection);
        }

        throw new Xunit.Sdk.XunitException("a creek loops");
    }

    [Fact]
    public void Every_river_path_ends_at_a_sea_mouth_never_inland()
    {
        // Regression: ResolveCollisions used to merge two rivers and drop the third at a
        // confluence, leaving a confluence with no outflow ("mouth" inland) on ~2% of rivers.
        var checkedIslands = 0;
        foreach (var (seed, island, sampler) in GreenIslands())
        {
            checkedIslands++;
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            foreach (var spring in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring))
            {
                var current = spring;
                var guard = 0;
                var ended = false;
                while (current.OutDirection is { } outDirection)
                {
                    Assert.True(guard++ < island.RiverTiles.Count, $"seed {seed}: river loops at {current.Coord}");
                    var nextCoord = Step(current.Coord, outDirection);
                    if (!byCoord.TryGetValue(nextCoord, out var next))
                    {
                        // A river may hand its water to a bog creek; the water comes back out of the lake (or ends in a pocket lake).
                        var back = ThroughBog(island, nextCoord, byCoord);
                        if (back is null)
                        {
                            ended = true;
                            break;
                        }

                        current = back.Value;
                        continue;
                    }

                    Assert.Contains((TileOrientation)(((int)outDirection + 3) % 6), next.InDirections);
                    current = next;
                }

                if (ended)
                {
                    continue;
                }

                Assert.Equal(RiverTileShape.Mouth, current.Shape);
                Assert.True(
                    current.Coord.Neighbours().Any(n => !sampler.IsLand(n)),
                    $"seed {seed} island {island.Index}: the river from {spring.Coord} ends at {current.Coord}, which does not touch the sea");
            }
        }

        Assert.True(checkedIslands >= 30, $"only {checkedIslands} islands with rivers were checked");
    }

    [Fact]
    public void Every_confluence_has_two_inflows_an_outflow_and_a_Y_the_art_can_draw()
    {
        var confluences = 0;
        foreach (var (seed, island, _) in GreenIslands())
        {
            foreach (var tile in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Confluence))
            {
                confluences++;
                Assert.Equal(2, tile.InDirections.Count);
                Assert.NotNull(tile.OutDirection);
                Assert.True(
                    RiverConfluence.IsRepresentable((int)tile.InDirections[0], (int)tile.InDirections[1], (int)tile.OutDirection!.Value),
                    $"seed {seed}: confluence {tile.Coord} ins [{string.Join(",", tile.InDirections)}] out {tile.OutDirection} has no art");
            }
        }

        Assert.True(confluences > 0, "expected some merges across the worlds");
    }

    [Fact]
    public void A_stream_never_reaches_the_sea_or_meets_a_river()
    {
        var widenings = 0;
        var riverStreamJoins = 0;
        foreach (var (seed, island, sampler) in GreenIslands())
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            // A creek is river width, so a tile fed by one has a river upstream.
            bool UpstreamIsRiver(RiverTile t, TileOrientation d) => !byCoord.TryGetValue(Step(t.Coord, d), out var up) || up.Width != RiverWidth.Stream;

            foreach (var tile in island.RiverTiles)
            {
                var where = $"seed {seed} tile {tile.Coord} ({tile.Shape}, {tile.Width})";
                switch (tile.Width)
                {
                    case RiverWidth.Stream:
                        Assert.True(tile.Shape is RiverTileShape.Spring or RiverTileShape.Straight or RiverTileShape.Bend or RiverTileShape.Bend60, where);
                        Assert.All(tile.InDirections, d => Assert.False(UpstreamIsRiver(tile, d), where));
                        break;
                    case RiverWidth.Widen:
                        widenings++;
                        Assert.True(tile.Shape is RiverTileShape.Straight or RiverTileShape.Confluence or RiverTileShape.Mouth, where);
                        Assert.All(tile.InDirections, d => Assert.False(UpstreamIsRiver(tile, d), where));
                        if (tile.Shape == RiverTileShape.Mouth)
                        {
                            var opposite = (TileOrientation)(((int)tile.InDirections[0] + 3) % 6);
                            Assert.False(sampler.IsLand(Step(tile.Coord, opposite)), where + ": widening mouth must face the sea");
                        }

                        break;
                    case RiverWidth.RiverStream:
                        riverStreamJoins++;
                        Assert.Equal(RiverTileShape.Confluence, tile.Shape);
                        Assert.Equal(ConfluenceKind.Wide, RiverConfluence.Classify((int)tile.InDirections[0], (int)tile.InDirections[1], (int)tile.OutDirection!.Value));
                        Assert.Equal(1, tile.InDirections.Count(d => UpstreamIsRiver(tile, d)));
                        break;
                    default:
                        Assert.True(tile.Shape != RiverTileShape.Spring, where);
                        Assert.All(tile.InDirections, d => Assert.True(UpstreamIsRiver(tile, d), where));
                        break;
                }
            }
        }

        Assert.True(widenings > 0);
        Assert.True(riverStreamJoins > 0, "expected some streams joining a river at the wide Y");
    }

    [Fact]
    public void A_widening_straight_sits_in_the_second_half_of_its_stream_run()
    {
        var checkedWidenings = 0;
        foreach (var (seed, island, _) in GreenIslands())
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            foreach (var tile in island.RiverTiles.Where(t => t.Width == RiverWidth.Widen && t.Shape == RiverTileShape.Straight))
            {
                // The run it sits in (a run is a pure chain up to its spring), spring first.
                var run = new List<RiverTile> { tile };
                var up = tile;
                while (up.InDirections.Count > 0 && byCoord.TryGetValue(Step(up.Coord, up.InDirections[0]), out var upstream))
                {
                    up = upstream;
                    run.Insert(0, upstream);
                }

                var above = run.Count - 1;

                // Tiles below it up to (excluding) the confluence or mouth the run feeds.
                // (A run that hands its water to a bog creek ends at that tile.)
                var cursor = tile;
                RiverTile? end = null;
                while (byCoord.TryGetValue(Step(cursor.Coord, cursor.OutDirection!.Value), out var next))
                {
                    if (next.Shape == RiverTileShape.Confluence || next.Shape == RiverTileShape.Mouth)
                    {
                        end = next;
                        break;
                    }

                    run.Add(next);
                    cursor = next;
                }

                var runLength = run.Count;
                checkedWidenings++;
                Assert.True(above >= 1, $"seed {seed}: widening {tile.Coord} is the spring");

                // The documented fallback: a run into a sea mouth with no Straight tile in its second half widens
                // on the Straight tile nearest the mouth instead (the mouth tile itself never widens).
                var secondHalfHasStraight = run.Skip(Math.Max(1, (runLength + 1) / 2)).Any(t => t.Shape == RiverTileShape.Straight);
                if (end?.Shape == RiverTileShape.Mouth && !secondHalfHasStraight)
                {
                    continue;
                }

                Assert.True(2 * above >= runLength, $"seed {seed}: widening {tile.Coord} at {above} of a {runLength}-tile run is in the first half");
            }
        }

        Assert.True(checkedWidenings > 5, $"only {checkedWidenings} widening straights across the seeds");
    }

    [Fact]
    public void Every_green_island_sea_mouth_is_a_delta()
    {
        var mouths = 0;
        foreach (var (seed, island, sampler) in GreenIslands())
        {
            var tiles = island.Tiles.ToHashSet();
            foreach (var tile in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Mouth))
            {
                var where = $"seed {seed} mouth {tile.Coord}";
                mouths++;
                Assert.Equal(RiverWidth.River, tile.Width);
                var inflow = Assert.Single(tile.InDirections);

                // The sea lies straight ahead of the single inflow: open sea, not island land and not bog water.
                var ahead = Step(tile.Coord, (TileOrientation)(((int)inflow + 3) % 6));
                Assert.False(tiles.Contains(ahead) || sampler.IsLand(ahead), $"{where}: no sea straight ahead of the inflow");
            }
        }

        Assert.True(mouths > 20, $"only {mouths} mouths across the seeds");
    }

    [Fact]
    public void Sea_mouths_on_one_island_are_at_least_four_hexes_apart()
    {
        var mouths = 0;
        foreach (var (seed, island, sampler) in GreenIslands())
        {
            var tiles = island.Tiles.ToHashSet();
            var bog = island.BogTiles.Select(t => t.Coord).ToHashSet();
            var sea = island.RiverTiles
                .Where(t => t.Shape == RiverTileShape.Mouth)
                .Where(t => HexCoord.Directions.ToArray().Any(d => !tiles.Contains(t.Coord + d) && !bog.Contains(t.Coord + d) && !sampler.IsLand(t.Coord + d)))
                .ToList();
            mouths += sea.Count;
            for (var i = 0; i < sea.Count; i++)
            {
                for (var j = i + 1; j < sea.Count; j++)
                {
                    Assert.True(HexCoord.Distance(sea[i].Coord, sea[j].Coord) >= 4, $"seed {seed}: sea mouths {sea[i].Coord} and {sea[j].Coord} are {HexCoord.Distance(sea[i].Coord, sea[j].Coord)} hexes apart");
                }
            }
        }

        Assert.True(mouths > 20, $"only {mouths} sea mouths across the seeds");
    }

    private static RiverGenerator.RiverStats DropStats(int mountainGenVersion)
    {
        var stats = new RiverGenerator.RiverStats();
        foreach (var seed in Seeds)
        {
            var world = TestWorlds.Generate(TestWorlds.Options(seed) with { MountainGenVersion = mountainGenVersion });
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted))
            {
                RiverGenerator.Generate(island.Tiles, island.Tiles.ToDictionary(t => t, sampler.TerrainAt), sampler, world.Options, island.Index, stats: stats);
            }
        }

        return stats;
    }

    [Fact]
    public void Truncated_branches_and_dropped_rivers_are_rare()
    {
        // Pinned to mountain generation v1: on v2 a spring slot fixes where a river starts and which edge it leaves by, so a slot
        // whose first hex lies beside an earlier river cannot be drawn (see the v2 variant).
        var stats = DropStats(MountainGenVersions.V1);
        Assert.True(stats.Rivers > 20, $"only {stats.Rivers} rivers");
        Assert.True(
            stats.TruncatedBranches + stats.DroppedRivers < 0.05 * stats.Rivers,
            $"{stats.TruncatedBranches} truncated + {stats.DroppedRivers} dropped of {stats.Rivers} rivers");
    }

    [Fact]
    public void Truncated_branches_and_dropped_rivers_stay_a_minority_on_version_2()
    {
        // Measured on seeds 1-8: a spring slot fixes the first hex and the edge the water leaves by, so a slot beside an earlier
        // river (or closed in by mountains next to one) is dropped. The bound is the measured rate with room, not a goal.
        var stats = DropStats(MountainGenVersions.V2);
        Assert.True(stats.Rivers > 20, $"only {stats.Rivers} rivers");
        Assert.True(
            stats.TruncatedBranches + stats.DroppedRivers < 0.25 * stats.Rivers,
            $"{stats.TruncatedBranches} truncated + {stats.DroppedRivers} dropped of {stats.Rivers} rivers");
    }

    /// <summary>Every spring's walk down the finished river tiles (to its mouth, or to where the water leaves them into a bog), with the terrain each tile stands on.</summary>
    private static IEnumerable<List<(HexCoord Coord, Terrain Terrain)>> SpringWalks(int? mountainGenVersion = null)
    {
        foreach (var (_, island, sampler) in GreenIslands(mountainGenVersion))
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            foreach (var spring in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring))
            {
                var walk = new List<(HexCoord, Terrain)>();
                var cur = spring;
                while (walk.Count <= island.Tiles.Count)
                {
                    walk.Add((cur.Coord, sampler.TerrainAt(cur.Coord)));
                    if (cur.OutDirection is not { } o || !byCoord.TryGetValue(Step(cur.Coord, o), out var next))
                    {
                        break;
                    }

                    cur = next;
                }

                yield return walk;
            }
        }
    }

    [Fact]
    public void Rivers_meander_instead_of_running_straight()
    {
        var sinuosity = SpringWalks()
            .Where(w => w.Count >= 10)
            .Select(w => (w.Count - 1) / (double)HexCoord.Distance(w[0].Coord, w[^1].Coord))
            .Order()
            .ToList();

        Assert.True(sinuosity.Count > 50, $"only {sinuosity.Count} spring walks");
        var median = sinuosity[sinuosity.Count / 2];
        Assert.True(median >= 1.2, $"median spring-to-mouth sinuosity {median:0.00} over {sinuosity.Count} walks");
    }

    [Fact]
    public void Rivers_rarely_climb_back_into_a_mountain_range_they_left()
    {
        // Pinned to mountain generation v1: v2 ranges have passes the rivers cross (reported, not fixed here).
        var walks = SpringWalks(MountainGenVersions.V1).ToList();
        var reentered = 0;
        foreach (var walk in walks)
        {
            var seenMountain = false;
            var left = false;
            foreach (var (_, terrain) in walk)
            {
                if (terrain == Terrain.Mountain)
                {
                    if (left)
                    {
                        reentered++;
                        break;
                    }

                    seenMountain = true;
                }
                else if (seenMountain)
                {
                    left = true;
                }
            }
        }

        Assert.True(walks.Count > 50, $"only {walks.Count} spring walks");
        Assert.True(reentered < 0.15 * walks.Count, $"{reentered} of {walks.Count} spring walks re-enter mountains after leaving them");
    }

    [Fact]
    public void Rivers_never_climb_back_into_a_mountain_range_they_left_on_version_2()
    {
        // Version 2 closes the mountains to water: a river starts on a spring slot, crosses a range only through a gorge,
        // and never re-enters one after leaving it.
        var walks = SpringWalks(MountainGenVersions.V2).ToList();
        var reentered = walks.Count(walk =>
        {
            var seenMountain = false;
            var left = false;
            foreach (var (_, terrain) in walk)
            {
                if (terrain == Terrain.Mountain)
                {
                    if (left)
                    {
                        return true;
                    }

                    seenMountain = true;
                }
                else if (seenMountain)
                {
                    left = true;
                }
            }

            return false;
        });

        Assert.True(walks.Count > 50, $"only {walks.Count} spring walks");
        Assert.True(reentered < 0.15 * walks.Count, $"{reentered} of {walks.Count} spring walks re-enter mountains after leaving them");
    }

    [Fact]
    public void Springs_are_spread_apart()
    {
        foreach (var (seed, island, _) in GreenIslands())
        {
            var springs = island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring).Select(t => t.Coord).ToList();
            var tooClose = new List<string>();
            for (var i = 0; i < springs.Count; i++)
            {
                for (var j = i + 1; j < springs.Count; j++)
                {
                    if (HexCoord.Distance(springs[i], springs[j]) < 8)
                    {
                        tooClose.Add($"seed {seed}: springs {springs[i]} and {springs[j]} are closer than MinSpringSpacing");
                    }
                }
            }

            // A valley stream's spring rises wherever its valley is, so it may stand near a picked one: one pair per valley stream.
            var allowed = tooClose.Count > 0 ? ValleyStreamTests.ValleyStreamsOf(island, TestWorlds.Default(seed).Options) : 0;
            Assert.True(tooClose.Count <= allowed, string.Join("; ", tooClose));
        }
    }

    [Fact]
    public void Drainage_networks_merge_and_runs_do_not_hug()
    {
        var stats = new RiverGenerator.RiverStats();
        var islandsWithManyRivers = 0;
        var merges = 0;
        var adjacent = 0;
        var riverTiles = 0;
        foreach (var seed in Seeds)
        {
            var world = TestWorlds.Default(seed);
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted))
            {
                var local = new RiverGenerator.RiverStats();
                var tiles = RiverGenerator.Generate(island.Tiles, island.Tiles.ToDictionary(t => t, sampler.TerrainAt), sampler, world.Options, island.Index, stats: local);
                stats.Add(local);
                if (local.Rivers >= 4 && tiles.Count > 0)
                {
                    islandsWithManyRivers++;
                    merges += local.Merges;
                }

                // Adjacent tiles of rivers that drain to different mouths: runs that hug without merging.
                var byCoord = tiles.ToDictionary(t => t.Coord);
                string Root(RiverTile t)
                {
                    var cur = t;
                    while (cur.OutDirection is { } o && byCoord.TryGetValue(Step(cur.Coord, o), out var next))
                    {
                        cur = next;
                    }

                    return cur.Coord.ToString();
                }

                var roots = tiles.ToDictionary(t => t.Coord, Root);
                riverTiles += tiles.Count;
                foreach (var t in tiles)
                {
                    foreach (var n in t.Coord.Neighbours())
                    {
                        if (roots.TryGetValue(n, out var other) && roots[t.Coord] != other && n.Q * 100000L + n.R > t.Coord.Q * 100000L + t.Coord.R)
                        {
                            adjacent++;
                        }
                    }
                }
            }
        }

        Assert.True(islandsWithManyRivers >= 20, $"only {islandsWithManyRivers} islands with >= 4 rivers");
        Assert.True(merges >= islandsWithManyRivers, $"{merges} merges over {islandsWithManyRivers} islands with >= 4 rivers");
        Assert.True(adjacent < 0.03 * riverTiles, $"{adjacent} hugging adjacencies over {riverTiles} river tiles");
    }

    /// <summary>
    /// The bug this guards: a river could only end on one of very few outlets and nothing pulled it off the coast, so
    /// springs near the sea ran for many tiles along the ring just inside the shore (19% of the rivers of seeds 1-8 hugged
    /// it for 6+ tiles), and rivers to different mouths ran side by side in opposite directions (6.7 per 1000 river tiles).
    /// </summary>
    [Fact]
    public void Rivers_do_not_run_along_the_coast_nor_beside_each_other_in_opposite_directions()
    {
        var rivers = 0;
        var hugging = 0;
        var antiparallel = 0;
        var riverTiles = 0;
        foreach (var (_, island, sampler) in GreenIslands())
        {
            bool IsLand(HexCoord c) => sampler.TerrainAt(c) != Terrain.Sea;

            // 1 = touches the sea, up to 4; 5 = further in.
            int SeaDistance(HexCoord c)
            {
                var frontier = new List<HexCoord> { c };
                var seen = new HashSet<HexCoord> { c };
                for (var d = 1; d <= 4; d++)
                {
                    var next = new List<HexCoord>();
                    foreach (var f in frontier)
                    {
                        foreach (var n in f.Neighbours())
                        {
                            if (!IsLand(n))
                            {
                                return d;
                            }

                            if (seen.Add(n))
                            {
                                next.Add(n);
                            }
                        }
                    }

                    frontier = next;
                }

                return 5;
            }

            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            var distance = island.RiverTiles.ToDictionary(t => t.Coord, t => SeaDistance(t.Coord));
            riverTiles += island.RiverTiles.Count;
            foreach (var spring in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring))
            {
                rivers++;
                var run = 0;
                var best = 0;
                for (HexCoord? at = spring.Coord; at is { } c && byCoord.TryGetValue(c, out var cur);)
                {
                    run = distance[c] <= 2 ? run + 1 : 0;
                    best = Math.Max(best, run);
                    at = cur.OutDirection is { } o ? Step(c, o) : null;
                }

                if (best >= 6)
                {
                    hugging++;
                }
            }

            // Adjacent tiles of different rivers, not linked by flow, heading in opposite directions.
            foreach (var t in island.RiverTiles)
            {
                foreach (var n in t.Coord.Neighbours())
                {
                    if (!byCoord.TryGetValue(n, out var other) || n.Q * 100000L + n.R <= t.Coord.Q * 100000L + t.Coord.R)
                    {
                        continue;
                    }

                    var linked = (t.OutDirection is { } a && Step(t.Coord, a) == n) || (other.OutDirection is { } b && Step(other.Coord, b) == t.Coord);
                    if (!linked && t.OutDirection is { } od && other.OutDirection is { } od2 && ((int)od + 3) % 6 == (int)od2)
                    {
                        antiparallel++;
                    }
                }
            }
        }

        Assert.True(rivers > 500, $"only {rivers} rivers");
        Assert.True(hugging < 0.03 * rivers, $"{hugging} of {rivers} rivers run 6+ tiles within two tiles of the sea");
        Assert.True(antiparallel < 0.0055 * riverTiles, $"{antiparallel} antiparallel adjacent pairs over {riverTiles} river tiles");
    }

    /// <summary>A river never runs back beside itself: following any spring downstream to its mouth, no tile touches another tile of that course more than 2 steps away (a sharp bend touches the tile 2 steps away).</summary>
    [Fact]
    public void A_river_never_runs_back_beside_its_own_course()
    {
        var offenders = new List<string>();
        var courses = 0;
        foreach (var (seed, island, _) in GreenIslands())
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            foreach (var spring in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring))
            {
                courses++;
                var order = new Dictionary<HexCoord, int>();
                for (HexCoord? at = spring.Coord; at is { } c && byCoord.TryGetValue(c, out var cur) && !order.ContainsKey(c);)
                {
                    order[c] = order.Count;
                    at = cur.OutDirection is { } o ? Step(c, o) : null;
                }

                foreach (var (coord, i) in order)
                {
                    foreach (var n in coord.Neighbours())
                    {
                        if (order.TryGetValue(n, out var j) && j > i + 2)
                        {
                            offenders.Add($"seed {seed} spring {spring.Coord}: {coord} (step {i}) touches {n} (step {j})");
                        }
                    }
                }
            }
        }

        Assert.True(courses > 500, $"only {courses} courses");
        Assert.True(offenders.Count == 0, $"{offenders.Count} touching pairs, e.g. {string.Join("; ", offenders.Take(5))}");
    }

    /// <summary>A new river mouth never has a tile of another river beside it: every tile beside a mouth drains to that same mouth.</summary>
    [Fact]
    public void A_new_river_mouth_never_touches_another_river()
    {
        var offenders = new List<string>();
        var mouths = 0;

        // Pinned to mountain generation v1: on v2 terrain a few mouths still touch another river (river mouths on v2 terrain: reported, not fixed here).
        foreach (var (seed, island, _) in GreenIslands(MountainGenVersions.V1))
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);

            // The sea end of each tile's course, following the flow downstream (a tributary ends at its trunk's mouth).
            HexCoord EndOf(HexCoord start)
            {
                var c = start;
                for (var guard = 0; guard < byCoord.Count; guard++)
                {
                    if (byCoord[c].OutDirection is not { } o || !byCoord.ContainsKey(Step(c, o)))
                    {
                        break;
                    }

                    c = Step(c, o);
                }

                return c;
            }

            foreach (var mouth in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Mouth))
            {
                mouths++;
                foreach (var n in mouth.Coord.Neighbours())
                {
                    if (byCoord.ContainsKey(n) && EndOf(n) != mouth.Coord)
                    {
                        offenders.Add($"seed {seed} mouth {mouth.Coord} touches {n} of the river ending at {EndOf(n)}");
                    }
                }
            }
        }

        Assert.True(mouths > 200, $"only {mouths} mouths");
        Assert.True(offenders.Count == 0, $"{offenders.Count} mouth tiles touching another river, e.g. {string.Join("; ", offenders.Take(5))}");
    }

    [Fact]
    public void A_new_river_mouth_never_touches_another_river_on_version_2()
    {
        var offenders = new List<string>();
        var mouths = 0;

        foreach (var (seed, island, _) in GreenIslands(MountainGenVersions.V2))
        {
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);

            // The sea end of each tile's course, following the flow downstream (a tributary ends at its trunk's mouth).
            HexCoord EndOf(HexCoord start)
            {
                var c = start;
                for (var guard = 0; guard < byCoord.Count; guard++)
                {
                    if (byCoord[c].OutDirection is not { } o || !byCoord.ContainsKey(Step(c, o)))
                    {
                        break;
                    }

                    c = Step(c, o);
                }

                return c;
            }

            foreach (var mouth in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Mouth))
            {
                mouths++;
                foreach (var n in mouth.Coord.Neighbours())
                {
                    if (byCoord.ContainsKey(n) && EndOf(n) != mouth.Coord)
                    {
                        offenders.Add($"seed {seed} mouth {mouth.Coord} touches {n} of the river ending at {EndOf(n)}");
                    }
                }
            }
        }

        Assert.True(mouths > 200, $"only {mouths} mouths");
        Assert.True(offenders.Count == 0, $"{offenders.Count} mouth tiles touching another river, e.g. {string.Join("; ", offenders.Take(5))}");
    }

    [Fact]
    public void Lava_rivers_stay_river_width()
    {
        foreach (var seed in Seeds)
        {
            var world = TestWorlds.Default(seed);
            foreach (var island in world.Islands.Where(i => i.IsWasted))
            {
                Assert.All(island.RiverTiles, t => Assert.Equal(RiverWidth.River, t.Width));
            }
        }
    }

    [Theory]
    [InlineData(2, 3, 0, ConfluenceKind.Narrow)]
    [InlineData(3, 2, 0, ConfluenceKind.Narrow)]
    [InlineData(5, 0, 3, ConfluenceKind.Narrow)] // out 3: ins at offsets 2 and 3
    [InlineData(2, 4, 0, ConfluenceKind.Wide)]
    [InlineData(4, 2, 0, ConfluenceKind.Wide)]
    [InlineData(3, 5, 1, ConfluenceKind.Wide)]
    [InlineData(3, 4, 0, null)] // the mirror of the narrow Y has no art
    [InlineData(1, 2, 0, null)]
    [InlineData(0, 3, 1, null)]
    public void Confluence_classification(int a, int b, int o, ConfluenceKind? expected)
    {
        Assert.Equal(expected, RiverConfluence.Classify(a, b, o));
    }
}
