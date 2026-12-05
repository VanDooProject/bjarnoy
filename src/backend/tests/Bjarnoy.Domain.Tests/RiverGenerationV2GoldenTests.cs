using System.Text;
using System.Text.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// River generation on mountain generation version 2, cross-language: <c>src/shared/river-generation-v2-golden.json</c> is read
/// by this suite and by the frontend's <c>riverGenerator.v2.golden.test.ts</c>. Each side traces the rivers of the same real
/// island of a default-preset version-2 world with its OWN production implementation (the peak plan comes from its own sampler), and
/// asserts the fixture's frozen, order-sensitive river tile list and the spring looks (the peak plan's spring slot of every
/// spring tile). The version-1 fixture (<c>river-generation-golden.json</c>) is never touched by this one.
/// Regenerate with <c>BJARNOY_REGEN_GOLDENS=1</c> after an intended change to the version-2 river rules.
/// </summary>
public class RiverGenerationV2GoldenTests
{
    private const string EnvVar = "BJARNOY_REGEN_GOLDENS";
    private const int Radius = 1000;

    private static readonly IReadOnlyList<Scenario> Scenarios = LoadScenarios();

    public static IEnumerable<object[]> Cases() => Scenarios.Select(s => new object[] { s });

    // The default preset: the compact one switches the bog guarantee's landing-spot reach off, which the frontend has no switch for.
    private static WorldGenerationOptions OptionsFor(int seed) =>
        WorldGenerationOptions.ForSeed(seed) with { Radius = Radius, MountainGenVersion = MountainGenVersions.V2 };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Matches_the_shared_golden_fixture(Scenario scenario)
    {
        var tiles = scenario.Tiles.Select(t => new HexCoord(t[0].GetInt32(), t[1].GetInt32())).ToList();
        var land = new Dictionary<HexCoord, Terrain>();
        for (var i = 0; i < tiles.Count; i++)
        {
            land[tiles[i]] = ParseTerrain(scenario.Tiles[i][2].GetString()!);
        }

        var options = OptionsFor(scenario.WorldSeed);
        var sampler = new TerrainSampler(options);
        var actual = RiverGenerator.GenerateWithBogs(tiles, land, sampler, options, scenario.IslandIndex);

        Assert.Equal(scenario.Rivers.Count, actual.Rivers.Count);
        for (var i = 0; i < scenario.Rivers.Count; i++)
        {
            var expected = scenario.Rivers[i];
            var got = actual.Rivers[i];
            Assert.True(
                expected.Q == got.Coord.Q && expected.R == got.Coord.R,
                $"{scenario.Name}: river tile #{i} coord mismatch - expected ({expected.Q},{expected.R}), got ({got.Coord.Q},{got.Coord.R}).");
            Assert.Equal(expected.Shape, ShapeWireName(got.Shape));
            Assert.Equal(expected.InDirections, got.InDirections.Select(d => d.ToWireName()).ToList());
            Assert.Equal(expected.Width, WidthWireName(got.Width));
            Assert.Equal(expected.OutDirection, got.OutDirection?.ToWireName());
        }

        Assert.Equal(scenario.SpringLooks.Select(row => string.Join('|', row.Select(e => e.ToString()))).ToList(), LooksOf(actual.SpringLooks));
    }

    [Fact]
    public void The_fixture_covers_springs_and_merging_rivers()
    {
        Assert.True(Scenarios.Count >= 4, $"{Scenarios.Count} scenarios");
        Assert.Contains(Scenarios, s => s.Rivers.Any(r => r.Shape == "confluence"));
        Assert.All(Scenarios, s => Assert.NotEmpty(s.SpringLooks));
    }

    private static List<string> LooksOf(IReadOnlyDictionary<HexCoord, PeakSpring> looks) =>
        [.. looks
            .OrderBy(kv => kv.Key.Q)
            .ThenBy(kv => kv.Key.R)
            .Select(kv => $"{kv.Key.Q}|{kv.Key.R}|{kv.Value.Look}|{kv.Value.LookAnchor.Q}|{kv.Value.LookAnchor.R}|{kv.Value.LookRotation}|{kv.Value.Edge}|{kv.Value.Tier.ToString().ToLowerInvariant()}")];

    [Fact]
    public void Regenerate_river_generation_v2_golden()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable(EnvVar) == "1", $"set {EnvVar}=1 to regenerate");

        var candidates = new List<(int Seed, GeneratedIsland Island)>();
        for (var seed = 1; seed <= 3; seed++)
        {
            var world = TestWorlds.Generate(OptionsFor(seed));
            candidates.AddRange(world.Islands.Where(i => !i.IsWasted && i.RiverTiles.Count > 0 && i.PeakSprings.Count > 0).Select(i => (seed, i)));
        }

        static bool Has(GeneratedIsland i, RiverTileShape shape) => i.RiverTiles.Any(t => t.Shape == shape);
        (int Seed, GeneratedIsland Island) Smallest(Func<(int Seed, GeneratedIsland Island), bool> where) =>
            candidates.Where(where).OrderBy(c => c.Island.Tiles.Count).ThenBy(c => c.Seed).First();

        var picks = new List<(string Name, (int Seed, GeneratedIsland Island) Pick)>
        {
            ("v2_seed1_smallest_with_river", Smallest(c => c.Seed == 1)),
            ("v2_seed2_smallest_with_river", Smallest(c => c.Seed == 2)),
            ("v2_seed3_smallest_with_river", Smallest(c => c.Seed == 3)),
            ("v2_island_confluence", Smallest(c => Has(c.Island, RiverTileShape.Confluence))),
            ("v2_island_bog", Smallest(c => c.Island.BogTiles.Count > 0)),
        };

        var options = new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        var sb = new StringBuilder();
        sb.Append("{\n  \"_comment\": ").Append(JsonSerializer.Serialize(
            "Cross-language parity fixture for river generation on mountain generation version 2 (rivers and their bogland) (RiverGenerator.GenerateWithBogs backend / generateRiversWithBogs frontend): given a real island of a default-preset (radius 1000) version-2 world (tiles with terrain, world seed, island index), both sides derive the island's peak plan from their own terrain sampler, trace its rivers and must give the same river tiles in the same order and the same spring looks (every spring tile that starts a river with the peak plan's spring slot it sits on: q, r, look, look anchor q, r, look rotation, edge, tier). Regenerate with RiverGenerationV2GoldenTests.Regenerate_river_generation_v2_golden (BJARNOY_REGEN_GOLDENS=1) only for an intended change to the version-2 river rules; the version-1 fixture river-generation-golden.json is never regenerated for it. RiverGenerationV2GoldenTests.cs (backend) and riverGenerator.v2.golden.test.ts (frontend) assert it.",
            options)).Append(",\n  \"scenarios\": [\n");

        for (var s = 0; s < picks.Count; s++)
        {
            var (name, (seed, island)) = picks[s];
            var sampler = new TerrainSampler(OptionsFor(seed));
            sb.Append("    {\n");
            sb.Append($"      \"name\": \"{name}\",\n      \"worldSeed\": {seed},\n      \"radius\": {Radius},\n      \"islandIndex\": {island.Index},\n");
            sb.Append("      \"tiles\": [\n");
            sb.Append(string.Join(",\n", island.Tiles.Select(t => $"        [{t.Q}, {t.R}, \"{sampler.TerrainAt(t).ToWireName()}\"]")));
            sb.Append("\n      ],\n      \"rivers\": [\n");
            sb.Append(string.Join(",\n", island.RiverTiles.Select(t =>
                "        {\"q\": " + t.Coord.Q + ", \"r\": " + t.Coord.R + ", \"shape\": \"" + ShapeWireName(t.Shape) + "\", \"inDirections\": ["
                + string.Join(", ", t.InDirections.Select(d => $"\"{d.ToWireName()}\"")) + "], \"outDirection\": "
                + (t.OutDirection is { } o ? $"\"{o.ToWireName()}\"" : "null") + ", \"width\": \"" + WidthWireName(t.Width) + "\"}")));
            sb.Append("\n      ],\n      \"springLooks\": [\n");
            sb.Append(string.Join(",\n", island.PeakSprings
                .OrderBy(kv => kv.Key.Q)
                .ThenBy(kv => kv.Key.R)
                .Select(kv => $"        [{kv.Key.Q}, {kv.Key.R}, \"{kv.Value.Look}\", {kv.Value.LookAnchor.Q}, {kv.Value.LookAnchor.R}, {kv.Value.LookRotation}, {kv.Value.Edge}, \"{kv.Value.Tier.ToString().ToLowerInvariant()}\"]")));
            sb.Append("\n      ]\n    }").Append(s < picks.Count - 1 ? ",\n" : "\n");
        }

        sb.Append("  ]\n}\n");
        File.WriteAllText(FixturePath(), sb.ToString());
    }

    private static string WidthWireName(RiverWidth width) => width switch
    {
        RiverWidth.River => "river",
        RiverWidth.Stream => "stream",
        RiverWidth.Widen => "widen",
        RiverWidth.RiverStream => "riverstream",
        _ => throw new InvalidOperationException($"Unknown width {width}"),
    };

    private static string ShapeWireName(RiverTileShape shape) => shape switch
    {
        RiverTileShape.Spring => "spring",
        RiverTileShape.Straight => "straight",
        RiverTileShape.Bend => "bend",
        RiverTileShape.Confluence => "confluence",
        RiverTileShape.Mouth => "mouth",
        RiverTileShape.Bend60 => "bend60",
        _ => throw new InvalidOperationException($"Unknown shape {shape}"),
    };

    private static Terrain ParseTerrain(string wireName) => wireName switch
    {
        "sea" => Terrain.Sea,
        "sand" => Terrain.Sand,
        "grass" => Terrain.Grass,
        "forest" => Terrain.Forest,
        "mountain" => Terrain.Mountain,
        "bog" => Terrain.Bog,
        "lake" => Terrain.Lake,
        _ => throw new InvalidOperationException($"Unknown terrain wire name '{wireName}'."),
    };

    private static IReadOnlyList<Scenario> LoadScenarios()
    {
        if (!File.Exists(FixturePath()))
        {
            return [];
        }

        var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var raw = JsonSerializer.Deserialize<RawFixture>(File.ReadAllText(FixturePath()), options)
            ?? throw new InvalidOperationException("river-generation-v2-golden.json deserialized to null.");
        return raw.Scenarios;
    }

    private static string FixturePath()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Bjarnoy.slnx")))
        {
            dir = dir.Parent;
        }

        return Path.Combine(dir?.Parent?.FullName ?? throw new InvalidOperationException("repo root not found"), "shared", "river-generation-v2-golden.json");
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

        public List<List<JsonElement>> Tiles { get; set; } = [];

        public List<RiverTileDto> Rivers { get; set; } = [];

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
}
