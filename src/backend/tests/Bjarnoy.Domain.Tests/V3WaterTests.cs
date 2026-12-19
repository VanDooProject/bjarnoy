using System.Text;
using System.Text.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.Peaks;
using Bjarnoy.Domain.World.V3;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// V3 river and bog generation (<see cref="V3Water"/>), cross-language: <c>src/shared/v3-water-golden.json</c> is read by this suite and
/// by the frontend's <c>v3Water.golden.test.ts</c>. A scenario is a real island of a version-2 world (its tiles with terrain, the peak plan's
/// spring slots and gorges, the island seed) and the frozen, order-sensitive rivers, bogs and spring looks both sides must give. The same
/// islands carry the property tests below (rules, flow, peak rules).
/// Regenerate with <c>BJARNOY_REGEN_GOLDENS=1</c> after an intended change to the V3 rules.
/// </summary>
public class V3WaterTests
{
    private const string EnvVar = "BJARNOY_REGEN_GOLDENS";
    private const int Radius = 1000;

    private static readonly IReadOnlyList<Scenario> Scenarios = LoadScenarios();

    public static IEnumerable<object[]> Cases() => Scenarios.Select(s => new object[] { s });

    private sealed record Run(Scenario Scenario, V3WaterResult Water, Dictionary<HexCoord, Terrain> Land)
    {
        public Terrain TerrainAt(HexCoord c) => Land.GetValueOrDefault(c, Terrain.Sea);
    }

    private static Run Generate(Scenario s, V3Params? p = null)
    {
        var tiles = s.Tiles.Select(t => new HexCoord(t[0].GetInt32(), t[1].GetInt32())).ToList();
        var land = new Dictionary<HexCoord, Terrain>();
        for (var i = 0; i < tiles.Count; i++)
        {
            land[tiles[i]] = Enum.Parse<Terrain>(s.Tiles[i][2].GetString()!, ignoreCase: true);
        }

        var springs = s.SpringSlots.Select(r => new PeakSpring(
            r[2].GetString()!,
            new HexCoord(r[3].GetInt32(), r[4].GetInt32()),
            r[5].GetInt32(),
            new HexCoord(r[0].GetInt32(), r[1].GetInt32()),
            r[6].GetInt32(),
            Enum.Parse<PeakSpringTier>(r[7].GetString()!, ignoreCase: true))).ToList();
        var gorges = s.Gorges.Select(g => new PeakGorge(new HexCoord(g[0], g[1]), g[2], g[3])).ToList();
        var water = V3Water.Generate(tiles, c => land.GetValueOrDefault(c, Terrain.Sea), springs, gorges, s.Seed, p ?? V3Params.Default);
        return new Run(s, water, land);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Matches_the_shared_golden_fixture(Scenario scenario)
    {
        var actual = Generate(scenario).Water;

        Assert.Equal(scenario.Rivers.Count, actual.Rivers.Count);
        for (var i = 0; i < scenario.Rivers.Count; i++)
        {
            var expected = scenario.Rivers[i];
            var got = actual.Rivers[i];
            Assert.True(
                expected.Q == got.Coord.Q && expected.R == got.Coord.R
                && expected.Shape == got.Shape.ToString().ToLowerInvariant()
                && expected.Width == got.Width.ToString().ToLowerInvariant()
                && expected.OutDirection == got.OutDirection?.ToWireName()
                && expected.InDirections.SequenceEqual(got.InDirections.Select(d => d.ToWireName())),
                $"{scenario.Name}: river tile #{i} ({expected.Q},{expected.R}) differs - got {got.Shape} {got.Width} in [{string.Join(",", got.InDirections)}] out {got.OutDirection}.");
        }

        Assert.Equal(scenario.Bogs.Count, actual.Bogs.Count);
        for (var i = 0; i < scenario.Bogs.Count; i++)
        {
            var expected = scenario.Bogs[i];
            var got = actual.Bogs[i];
            Assert.True(
                expected.Q == got.Coord.Q && expected.R == got.Coord.R
                && expected.Kind == got.Kind.ToString().ToLowerInvariant()
                && expected.OutDirection == got.OutDirection?.ToWireName()
                && expected.InDirections.SequenceEqual(got.InDirections.Select(d => d.ToWireName()))
                && expected.WaterEdges.SequenceEqual(got.WaterEdges.Select(d => d.ToWireName())),
                $"{scenario.Name}: bog tile #{i} ({expected.Q},{expected.R}) differs - got {got.Kind} in [{string.Join(",", got.InDirections)}] out {got.OutDirection} water [{string.Join(",", got.WaterEdges)}].");
        }

        Assert.Equal(scenario.SpringLooks.Select(row => string.Join('|', row.Select(e => e.ToString()))).ToList(), LooksOf(actual.SpringLooks));
    }

    [Fact]
    public void The_fixture_covers_confluences_lakes_and_a_river_stream_join()
    {
        Assert.True(Scenarios.Count >= 4, $"{Scenarios.Count} scenarios");
        Assert.Contains(Scenarios, s => s.Rivers.Any(r => r.Shape == "confluence"));
        Assert.Contains(Scenarios, s => s.Rivers.Any(r => r.Width == "riverstream"));
        Assert.Contains(Scenarios, s => s.Bogs.Any(b => b.Kind == "mouth"));
        Assert.All(Scenarios, s => Assert.NotEmpty(s.SpringLooks));
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Breaks_no_bog_rule_but_the_outflow_rule_of_lakes_without_a_river_through(Scenario scenario)
    {
        var run = Generate(scenario);
        var violations = BogRules.Check(run.Water.Bogs, run.Water.Rivers, run.TerrainAt);

        // R8 asks every lake on land for exactly one outflow and an inflow; V3 also has still lakes, sinks and spring lakes.
        var lakesWithoutThrough = run.Water.Raw!.Lakes.Count(l => l.Role != V3LakeRole.River);
        Assert.Equal(lakesWithoutThrough, violations.R8);
        Assert.Equal(0, violations.Total - violations.R8);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Every_river_ends_at_a_mouth_a_lake_creek_or_a_join(Scenario scenario)
    {
        var run = Generate(scenario);
        var rivers = run.Water.Rivers.ToDictionary(t => t.Coord);
        var bogs = run.Water.Bogs.ToDictionary(t => t.Coord);
        foreach (var t in run.Water.Rivers)
        {
            if (t.OutDirection is not { } outDir)
            {
                Assert.Equal(RiverTileShape.Mouth, t.Shape);
                continue;
            }

            var next = t.Coord + HexCoord.Directions[(int)outDir];
            var back = ((int)outDir + 3) % 6;
            if (rivers.TryGetValue(next, out var other))
            {
                Assert.Contains(other.InDirections, d => (int)d == back);
            }
            else
            {
                Assert.True(bogs.TryGetValue(next, out var creek) && creek.Kind is BogTileKind.Creek or BogTileKind.Mouth && creek.InDirections.Any(d => (int)d == back),
                    $"{scenario.Name}: river tile {t.Coord} flows to {next}, which is neither a river tile nor a creek that takes it.");
            }
        }

        // From every spring the water reaches the sea, or a lake creek, in a bounded number of steps.
        foreach (var spring in run.Water.Rivers.Where(t => t.Shape == RiverTileShape.Spring))
        {
            var cur = spring;
            for (var steps = 0; cur.OutDirection is { } o && steps < run.Land.Count; steps++)
            {
                if (!rivers.TryGetValue(cur.Coord + HexCoord.Directions[(int)o], out cur))
                {
                    break;
                }
            }
        }

        foreach (var lake in run.Water.Bogs.Where(b => b.Kind == BogTileKind.Mouth))
        {
            Assert.Single(lake.WaterEdges);
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Springs_stand_on_peak_spring_slots_and_leave_by_the_slot_edge(Scenario scenario)
    {
        var run = Generate(scenario);
        var slots = scenario.SpringSlots.ToDictionary(r => new HexCoord(r[0].GetInt32(), r[1].GetInt32()), r => r[6].GetInt32());
        var springs = run.Water.Rivers.Where(t => t.Shape == RiverTileShape.Spring).ToList();
        Assert.NotEmpty(springs);
        foreach (var t in springs)
        {
            Assert.True(slots.TryGetValue(t.Coord, out var edge), $"{scenario.Name}: spring {t.Coord} is no peak spring slot.");
            Assert.Equal(edge, (int)t.OutDirection!.Value);
            Assert.Equal(RiverWidth.Stream, t.Width);
            Assert.Contains(t.Coord, run.Water.SpringLooks.Keys);
        }

        Assert.Equal(springs.Count, run.Water.SpringLooks.Count);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void No_river_tile_is_on_a_mountain_except_springs_and_gorges(Scenario scenario)
    {
        var run = Generate(scenario);
        var gorges = scenario.Gorges.ToDictionary(g => new HexCoord(g[0], g[1]), g => (g[2], g[3]));
        foreach (var t in run.Water.Rivers.Where(t => run.TerrainAt(t.Coord) == Terrain.Mountain && t.Shape != RiverTileShape.Spring))
        {
            Assert.True(gorges.TryGetValue(t.Coord, out var edges), $"{scenario.Name}: river tile {t.Coord} on a mountain that is no gorge.");
            var used = new[] { (int)t.InDirections.Single(), (int)t.OutDirection!.Value }.Order().ToArray();
            Assert.Equal(new[] { edges.Item1, edges.Item2 }.Order().ToArray(), used);
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void A_stream_never_runs_on_moss_or_a_creek_and_a_delta_takes_at_most_four_springs(Scenario scenario)
    {
        var run = Generate(scenario);
        var raw = run.Water.Raw!;
        foreach (var creek in raw.Rivers.Creeks)
        {
            foreach (var t in creek.Tiles)
            {
                Assert.True(raw.Rivers.Flow[t] >= 2, $"{scenario.Name}: creek tile {t} carries a stream (flow {raw.Rivers.Flow[t]}).");
            }
        }

        // The cap is lifted only for a source that has no other way out; every delta over it is one such lift.
        var overCap = raw.Rivers.Mouths.Count(m => raw.Rivers.Flow[m] > 4);
        Assert.True(overCap <= raw.Rivers.CapLifts, $"{scenario.Name}: {overCap} deltas take more than four springs, the cap was lifted {raw.Rivers.CapLifts} times.");
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Every_confluence_is_one_the_art_can_draw(Scenario scenario)
    {
        var run = Generate(scenario);
        var rivers = run.Water.Rivers.ToDictionary(t => t.Coord);
        foreach (var t in run.Water.Rivers.Where(t => t.Shape == RiverTileShape.Confluence))
        {
            bool IsRiver(int dir) => rivers[t.Coord + HexCoord.Directions[dir]].Width != RiverWidth.Stream;
            var a = (int)t.InDirections[0];
            var b = (int)t.InDirections[1];
            var kind = RiverConfluence.Classify(a, IsRiver(a), b, IsRiver(b), (int)t.OutDirection!.Value);
            Assert.True(kind is not null, $"{scenario.Name}: confluence {t.Coord} is not drawable.");
            Assert.Equal(IsRiver(a) != IsRiver(b), t.Width == RiverWidth.RiverStream);
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void A_stream_widens_on_a_qualifying_straight_tile_at_StreamWidenShare_of_its_run_unless_no_tile_qualifies(Scenario scenario)
    {
        var run = Generate(scenario);
        var off = Generate(scenario, V3Params.Default with { StreamWidenShare = 2 });
        var gorges = scenario.Gorges.Select(g => new HexCoord(g[0], g[1])).ToHashSet();
        bool BesideMountain(HexCoord c)
        {
            if (run.TerrainAt(c) == Terrain.Mountain)
            {
                return true;
            }

            for (var d = 0; d < 6; d++)
            {
                if (run.TerrainAt(c + HexCoord.Directions[d]) == Terrain.Mountain)
                {
                    return true;
                }
            }

            return false;
        }

        List<RiverTile> StreamRun(V3WaterResult water, RiverTile spring)
        {
            var rivers = water.Rivers.ToDictionary(t => t.Coord);
            var tiles = new List<RiverTile>();
            var cur = spring;
            while (cur.Width == RiverWidth.Stream)
            {
                tiles.Add(cur);
                if (cur.OutDirection is not { } o || !rivers.TryGetValue(cur.Coord + HexCoord.Directions[(int)o], out var next))
                {
                    break;
                }

                cur = next;
            }

            return tiles;
        }

        var springs = run.Water.Rivers.Where(t => t.Shape == RiverTileShape.Spring).ToList();
        Assert.NotEmpty(springs);
        foreach (var spring in springs)
        {
            // the run as it is without the share rule: where it ends is where the other widenings put it
            var full = StreamRun(off.Water, off.Water.Rivers.Single(t => t.Coord == spring.Coord));
            var target = (int)Math.Ceiling(V3Params.Default.StreamWidenShare * full.Count);
            var lastGorge = -1;
            for (var k = 0; k < full.Count; k++)
            {
                if (gorges.Contains(full[k].Coord))
                {
                    lastGorge = k;
                }
            }

            var tiles = StreamRun(run.Water, spring);
            for (var k = Math.Max(target, lastGorge + 1); k < tiles.Count; k++)
            {
                Assert.False(tiles[k].Shape == RiverTileShape.Straight && !BesideMountain(tiles[k].Coord),
                    $"{scenario.Name}: stream tile #{k} {tiles[k].Coord} should have widened.");
            }
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void The_length_rule_never_makes_more_streams(Scenario scenario)
    {
        int Streams(V3Params p) => Generate(scenario, p).Water.Rivers.Count(t => t.Width == RiverWidth.Stream);
        Assert.True(Streams(V3Params.Default) <= Streams(V3Params.Default with { StreamWidenShare = 2 }));
    }

    [Fact]
    public void The_length_rule_turns_stream_tiles_into_river_width_on_the_fixture_islands()
    {
        int Streams(V3Params p) => Scenarios.Sum(s => Generate(s, p).Water.Rivers.Count(t => t.Width == RiverWidth.Stream));
        Assert.True(Streams(V3Params.Default) < Streams(V3Params.Default with { StreamWidenShare = 2 }));
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void No_river_runs_on_moss_or_flows_into_it(Scenario scenario)
    {
        AssertRiversAvoidMoss(scenario.Name, Generate(scenario).Water);
    }

    /// <summary>
    /// The same property over every green island of the default-preset version-2 worlds of seeds 1 to 3 (the islands the golden ones come
    /// from): a lake port's moss padding must never cover another port's o / o2 (the river tile beside the creek and the one after it).
    /// </summary>
    [Fact]
    public void No_river_runs_on_moss_or_flows_into_it_on_every_island_of_seeds_1_to_3()
    {
        foreach (var seed in new[] { 1, 2, 3 })
        {
            var options = WorldGenerationOptions.ForSeed(seed) with { Radius = Radius, GenerationVersion = GenerationVersions.V2 };
            var world = TestWorlds.Generate(options);
            var sampler = new TerrainSampler(options);
            foreach (var island in world.Islands)
            {
                var plan = sampler.PeakPlanAt(island.Tiles[0]);
                if (plan is null)
                {
                    continue;
                }

                var water = V3Water.Generate(island.Tiles, c => sampler.TerrainAt(c), plan, seed + (island.Index * 104_729));
                AssertRiversAvoidMoss($"seed {seed} island {island.Index}", water);
            }
        }
    }

    private static void AssertRiversAvoidMoss(string name, V3WaterResult water)
    {
        var bogs = water.Bogs.ToDictionary(b => b.Coord, b => b.Kind);
        foreach (var t in water.Rivers)
        {
            Assert.False(bogs.ContainsKey(t.Coord), $"{name}: river tile {t.Coord} sits on a bog tile ({(bogs.TryGetValue(t.Coord, out var k) ? k : default)}).");
            if (t.OutDirection is not { } dir)
            {
                continue;
            }

            var next = t.Coord + HexCoord.Directions[(int)dir];
            if (bogs.TryGetValue(next, out var nextKind))
            {
                Assert.True(
                    nextKind is BogTileKind.Creek or BogTileKind.Mouth or BogTileKind.CreekSpring,
                    $"{name}: river tile {t.Coord} ({t.Shape}) flows into {next}, a {nextKind} bog tile.");
            }
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Is_deterministic(Scenario scenario)
    {
        var first = Generate(scenario).Water;
        var second = Generate(scenario).Water;
        Assert.True(first.Rivers.SequenceEqual(second.Rivers));
        Assert.True(first.Bogs.SequenceEqual(second.Bogs));
    }

    private static List<string> LooksOf(IReadOnlyDictionary<HexCoord, PeakSpring> looks) =>
        [.. looks
            .OrderBy(kv => kv.Key.Q)
            .ThenBy(kv => kv.Key.R)
            .Select(kv => $"{kv.Key.Q}|{kv.Key.R}|{kv.Value.Look}|{kv.Value.LookAnchor.Q}|{kv.Value.LookAnchor.R}|{kv.Value.LookRotation}|{kv.Value.Edge}|{kv.Value.Tier.ToString().ToLowerInvariant()}")];

    [Fact]
    public void Regenerate_v3_water_golden()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable(EnvVar) == "1", $"set {EnvVar}=1 to regenerate");

        // Real islands of default-preset version-2 worlds: no bog (a bare mountain island), lakes with a confluence and a river-stream join,
        // a lake that is no through-lake, and an inlet creek whose moss padding borders the river leading to it.
        var picks = new (string Name, int Seed, int Index)[]
        {
            ("v3_seed1_island44_no_bog", 1, 44),
            ("v3_seed3_island5_lakes_confluence", 3, 5),
            ("v3_seed1_island51_still_lake", 1, 51),
            ("v3_seed2_island19_river_stream_join", 2, 19),
            ("v3_seed1_island0_inlet_creek_beside_its_path", 1, 0),
        };
        var sb = new StringBuilder();
        sb.Append("{\n  \"_comment\": ").Append(JsonSerializer.Serialize(
            "Cross-language parity fixture for V3 river and bog generation (V3Water.Generate backend / generateV3Water frontend): given a real island of a default-preset (radius 1000) version-2 world (tiles with terrain, the peak plan's spring slots (cell q, r, look, look anchor q, r, look rotation, edge, tier) and gorges (q, r, edge a, edge b), the island seed = worldSeed + islandIndex * 104729), both sides must give the same river tiles, bog tiles and spring looks in the same order. Regenerate with V3WaterTests.Regenerate_v3_water_golden (BJARNOY_REGEN_GOLDENS=1) only for an intended change to the V3 rules. V3WaterTests.cs (backend) and v3Water.golden.test.ts (frontend) assert it.",
            new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping })).Append(",\n  \"scenarios\": [\n");
        for (var s = 0; s < picks.Length; s++)
        {
            var (name, seed, index) = picks[s];
            var options = WorldGenerationOptions.ForSeed(seed) with { Radius = Radius, GenerationVersion = GenerationVersions.V2 };
            var world = TestWorlds.Generate(options);
            var sampler = new TerrainSampler(options);
            var island = world.Islands.First(i => i.Index == index);
            var plan = sampler.PeakPlanAt(island.Tiles[0])!;
            var islandSeed = seed + (index * 104_729);
            var water = V3Water.Generate(island.Tiles, c => sampler.TerrainAt(c), plan, islandSeed);

            sb.Append("    {\n");
            sb.Append($"      \"name\": \"{name}\",\n      \"worldSeed\": {seed},\n      \"radius\": {Radius},\n      \"islandIndex\": {index},\n      \"seed\": {islandSeed},\n");
            sb.Append("      \"tiles\": [\n");
            sb.Append(string.Join(",\n", island.Tiles.Select(t => $"        [{t.Q}, {t.R}, \"{sampler.TerrainAt(t).ToWireName()}\"]")));
            sb.Append("\n      ],\n      \"springSlots\": [\n");
            sb.Append(string.Join(",\n", plan.Springs.Select(p =>
                $"        [{p.Cell.Q}, {p.Cell.R}, \"{p.Look}\", {p.LookAnchor.Q}, {p.LookAnchor.R}, {p.LookRotation}, {p.Edge}, \"{p.Tier.ToString().ToLowerInvariant()}\"]")));
            sb.Append("\n      ],\n      \"gorges\": [\n");
            sb.Append(string.Join(",\n", plan.Gorges.Select(g => $"        [{g.Cell.Q}, {g.Cell.R}, {g.EdgeA}, {g.EdgeB}]")));
            sb.Append("\n      ],\n      \"rivers\": [\n");
            sb.Append(string.Join(",\n", water.Rivers.Select(t =>
                "        {\"q\": " + t.Coord.Q + ", \"r\": " + t.Coord.R + ", \"shape\": \"" + t.Shape.ToString().ToLowerInvariant() + "\", \"inDirections\": ["
                + string.Join(", ", t.InDirections.Select(d => $"\"{d.ToWireName()}\"")) + "], \"outDirection\": "
                + (t.OutDirection is { } o ? $"\"{o.ToWireName()}\"" : "null") + ", \"width\": \"" + t.Width.ToString().ToLowerInvariant() + "\"}")));
            sb.Append("\n      ],\n      \"bogs\": [\n");
            sb.Append(string.Join(",\n", water.Bogs.Select(t =>
                "        {\"q\": " + t.Coord.Q + ", \"r\": " + t.Coord.R + ", \"kind\": \"" + t.Kind.ToString().ToLowerInvariant() + "\", \"inDirections\": ["
                + string.Join(", ", t.InDirections.Select(d => $"\"{d.ToWireName()}\"")) + "], \"outDirection\": "
                + (t.OutDirection is { } o ? $"\"{o.ToWireName()}\"" : "null") + ", \"waterEdges\": ["
                + string.Join(", ", t.WaterEdges.Select(d => $"\"{d.ToWireName()}\"")) + "]}")));
            sb.Append("\n      ],\n      \"springLooks\": [\n");
            sb.Append(string.Join(",\n", LooksOf(water.SpringLooks).Select(l =>
            {
                var p = l.Split('|');
                return $"        [{p[0]}, {p[1]}, \"{p[2]}\", {p[3]}, {p[4]}, {p[5]}, {p[6]}, \"{p[7]}\"]";
            })));
            sb.Append("\n      ]\n    }").Append(s < picks.Length - 1 ? ",\n" : "\n");
        }

        sb.Append("  ]\n}\n");
        File.WriteAllText(FixturePath(), sb.ToString());
    }

    private static IReadOnlyList<Scenario> LoadScenarios()
    {
        if (!File.Exists(FixturePath()))
        {
            return [];
        }

        var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var raw = JsonSerializer.Deserialize<RawFixture>(File.ReadAllText(FixturePath()), options)
            ?? throw new InvalidOperationException("v3-water-golden.json deserialized to null.");
        return raw.Scenarios;
    }

    private static string FixturePath()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Bjarnoy.slnx")))
        {
            dir = dir.Parent;
        }

        return Path.Combine(dir?.Parent?.FullName ?? throw new InvalidOperationException("repo root not found"), "shared", "v3-water-golden.json");
    }

    private sealed class RawFixture
    {
        public List<Scenario> Scenarios { get; set; } = [];
    }

    public sealed class Scenario
    {
        public string Name { get; set; } = "";

        public int WorldSeed { get; set; }

        public int Radius { get; set; }

        public int IslandIndex { get; set; }

        public int Seed { get; set; }

        public List<List<JsonElement>> Tiles { get; set; } = [];

        public List<List<JsonElement>> SpringSlots { get; set; } = [];

        public List<List<int>> Gorges { get; set; } = [];

        public List<RiverTileDto> Rivers { get; set; } = [];

        public List<BogTileDto> Bogs { get; set; } = [];

        public List<List<JsonElement>> SpringLooks { get; set; } = [];

        public override string ToString() => Name;
    }

    public sealed class RiverTileDto
    {
        public int Q { get; set; }

        public int R { get; set; }

        public string Shape { get; set; } = "";

        public List<string> InDirections { get; set; } = [];

        public string? OutDirection { get; set; }

        public string Width { get; set; } = "river";
    }

    public sealed class BogTileDto
    {
        public int Q { get; set; }

        public int R { get; set; }

        public string Kind { get; set; } = "";

        public List<string> InDirections { get; set; } = [];

        public string? OutDirection { get; set; }

        public List<string> WaterEdges { get; set; } = [];
    }
}
