using System.Text;
using System.Text.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// The mountain giant on a mountain generation version 2 green island sits on a range core of the island's peak plan
/// (<see cref="GiantGenerator.PlaceCore"/> with a plan). Property checks over compact seeds 1-3, and the shared golden
/// <c>src/shared/giant-placement-v2-golden.json</c> the frontend's <c>giantPlacementV2.golden.test.ts</c> reads too.
/// </summary>
public class GiantPlacementV2Tests
{
    private const string EnvVar = "BJARNOY_REGEN_GOLDENS";

    private static GeneratedWorld World(int seed, int version) =>
        TestWorlds.Generate(WorldGenerationOptions.Compact(seed, 300) with { MountainGenVersion = version });

    public static TheoryData<int> Seeds() => new() { 1, 2, 3 };

    [Theory]
    [MemberData(nameof(Seeds))]
    public void Every_mountain_giant_sits_on_a_core_with_its_footprint_inside_it(int seed)
    {
        var options = WorldGenerationOptions.Compact(seed, 300);
        var sampler = new TerrainSampler(options);
        var world = World(seed, MountainGenVersions.V2);
        var checkedGiants = 0;
        foreach (var island in world.Islands.Where(i => !i.IsWasted))
        {
            var plan = sampler.PeakPlanAt(island.Tiles[0])!;
            var mountain = island.Giants.Where(g => g.Family == GiantGenerator.MountainFamily).ToList();
            Assert.True(mountain.Count <= (island.Tiles.Count >= GiantGenerator.LargeIslandGiantThreshold ? 2 : island.Tiles.Count >= GiantGenerator.SmallIslandGiantThreshold ? 1 : 0));
            var rivers = island.RiverTiles.Select(t => t.Coord).ToHashSet();
            foreach (var giant in mountain)
            {
                var core = plan.Pieces.FirstOrDefault(p =>
                    p.Kind == PeakPieceKind.Core && p.Anchor == giant.Anchor && p.Cells.Count >= GiantGenerator.MinimumCoreCells);
                Assert.NotNull(core);
                var cells = core.Cells.ToHashSet();
                Assert.All(Giant.Footprint(giant.Anchor), h =>
                {
                    Assert.Contains(h, cells);
                    Assert.DoesNotContain(h, rivers);
                });
                checkedGiants++;
            }

            for (var a = 0; a < mountain.Count; a++)
            {
                for (var b = a + 1; b < mountain.Count; b++)
                {
                    Assert.True(mountain[a].Anchor.DistanceTo(mountain[b].Anchor) >= GiantGenerator.MinimumGiantSpacing);
                }
            }
        }

        Assert.True(checkedGiants > 0, $"seed {seed} has no v2 mountain giant");
    }

    [Fact]
    public void A_version_1_world_scans_for_mountain_clusters_as_before()
    {
        var sampler = new TerrainSampler(WorldGenerationOptions.Compact(1, 300) with { MountainGenVersion = MountainGenVersions.V1 });
        Assert.Null(sampler.PeakPlanAt(World(1, MountainGenVersions.V1).Islands.First(i => !i.IsWasted).Tiles[0]));
        var giants = World(1, MountainGenVersions.V1).Islands.SelectMany(i => i.Giants).Where(g => g.Family == GiantGenerator.MountainFamily);
        Assert.NotEmpty(giants);
    }

    private sealed record Pick(int Seed, GeneratedIsland Island);

    private static IEnumerable<Pick> GoldenIslands() =>
        Enumerable.Range(1, 3).SelectMany(seed => World(seed, MountainGenVersions.V2).Islands
            .Where(i => !i.IsWasted && i.Giants.Any(g => g.Family == GiantGenerator.MountainFamily))
            .OrderBy(i => i.Tiles.Count).Take(2).Select(i => new Pick(seed, i)));

    [Fact]
    public void Regenerate_giant_placement_v2_golden()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable(EnvVar) == "1", $"set {EnvVar}=1 to regenerate");

        var sb = new StringBuilder();
        sb.Append("{\n  \"_comment\": ").Append(JsonSerializer.Serialize(
            "Cross-language parity fixture for the mountain giant of mountain generation version 2 (GiantGenerator.PlaceCore with a peak plan backend / placeGiants with a peak plan frontend): given a green island's tiles (with terrain), river tiles, the core pieces of its peak plan (anchor and cells), a world seed and an island index, both sides must place the same giants in the same order. Real islands of compact seeds 1-3 (the two smallest with a mountain giant per seed). Regenerate with GiantPlacementV2Tests (BJARNOY_REGEN_GOLDENS=1). GiantPlacementV2Tests (backend) and giantPlacementV2.golden.test.ts (frontend) each compute against this fixture with their own implementation, then assert the frozen `giants` list (order matters)."))
            .Append(",\n  \"scenarios\": [\n");
        var picks = GoldenIslands().ToList();
        for (var s = 0; s < picks.Count; s++)
        {
            var (seed, island) = picks[s];
            var sampler = new TerrainSampler(WorldGenerationOptions.Compact(seed, 300));
            var bogs = island.BogTiles.ToDictionary(b => b.Coord);
            Terrain TerrainOf(HexCoord t) => bogs.TryGetValue(t, out var b) ? b.Terrain : sampler.TerrainAt(t);
            var plan = sampler.PeakPlanAt(island.Tiles[0])!;
            var placements = GiantGenerator.PlaceCore(
                island.Tiles, island.Tiles.ToDictionary(t => t, TerrainOf), island.RiverTiles.Select(t => t.Coord).ToHashSet(),
                seed, island.Index, false, plan);
            sb.Append($"    {{\n      \"name\": \"compact_seed_{seed}_island_{island.Index}\",\n      \"worldSeed\": {seed},\n      \"islandIndex\": {island.Index},\n");
            sb.Append("      \"tiles\": [\n").Append(string.Join(",\n", island.Tiles.Select(t => $"        [{t.Q}, {t.R}, \"{TerrainOf(t).ToWireName()}\"]")));
            sb.Append("\n      ],\n      \"rivers\": [\n").Append(string.Join(",\n", island.RiverTiles.Select(t => $"        [{t.Coord.Q}, {t.Coord.R}]")));
            sb.Append("\n      ],\n      \"cores\": [\n").Append(string.Join(",\n", plan.Pieces.Where(p => p.Kind == PeakPieceKind.Core).Select(p =>
                $"        {{\"anchor\": [{p.Anchor.Q}, {p.Anchor.R}], \"cells\": [{string.Join(", ", p.Cells.Select(c => $"[{c.Q}, {c.R}]"))}]}}")));
            sb.Append("\n      ],\n      \"giants\": [\n").Append(string.Join(",\n", placements.Select(p =>
                $"        {{\"q\": {p.Anchor.Q}, \"r\": {p.Anchor.R}, \"family\": \"{p.Family}\"}}")));
            sb.Append("\n      ]\n    }").Append(s < picks.Count - 1 ? ",\n" : "\n");
        }

        sb.Append("  ]\n}\n");
        File.WriteAllText(SharedPath("giant-placement-v2-golden.json"), sb.ToString());
    }

    [Fact]
    public void Matches_the_shared_v2_golden_fixture()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(SharedPath("giant-placement-v2-golden.json")));
        foreach (var sc in doc.RootElement.GetProperty("scenarios").EnumerateArray())
        {
            var tiles = sc.GetProperty("tiles").EnumerateArray().Select(t => new HexCoord(t[0].GetInt32(), t[1].GetInt32())).ToList();
            var land = new Dictionary<HexCoord, Terrain>();
            foreach (var t in sc.GetProperty("tiles").EnumerateArray())
            {
                land[new HexCoord(t[0].GetInt32(), t[1].GetInt32())] = ParseTerrain(t[2].GetString()!);
            }

            var rivers = sc.GetProperty("rivers").EnumerateArray().Select(r => new HexCoord(r[0].GetInt32(), r[1].GetInt32())).ToHashSet();
            var pieces = sc.GetProperty("cores").EnumerateArray().Select(c => new PeakPiece(
                "core",
                new HexCoord(c.GetProperty("anchor")[0].GetInt32(), c.GetProperty("anchor")[1].GetInt32()),
                0, 0, PeakPieceKind.Core,
                [.. c.GetProperty("cells").EnumerateArray().Select(x => new HexCoord(x[0].GetInt32(), x[1].GetInt32()))],
                [])).ToList();
            var plan = new PeakPlan(pieces, new Dictionary<HexCoord, PeakCellRole>(), new HashSet<HexCoord>(), [], []);

            var actual = GiantGenerator.PlaceCore(
                tiles, land, rivers, sc.GetProperty("worldSeed").GetInt32(), sc.GetProperty("islandIndex").GetInt32(), false, plan);

            var expected = sc.GetProperty("giants").EnumerateArray()
                .Select(g => (g.GetProperty("q").GetInt32(), g.GetProperty("r").GetInt32(), g.GetProperty("family").GetString()!)).ToList();
            Assert.Equal(expected, actual.Select(p => (p.Anchor.Q, p.Anchor.R, p.Family)).ToList());
        }
    }

    private static Terrain ParseTerrain(string wire) => wire switch
    {
        "sea" => Terrain.Sea,
        "sand" => Terrain.Sand,
        "grass" => Terrain.Grass,
        "forest" => Terrain.Forest,
        "mountain" => Terrain.Mountain,
        "bog" => Terrain.Bog,
        "lake" => Terrain.Lake,
        _ => throw new InvalidOperationException($"Unknown terrain wire name '{wire}'."),
    };

    private static string SharedPath(string name)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Bjarnoy.slnx")))
        {
            dir = dir.Parent;
        }

        return Path.Combine(dir?.Parent?.FullName ?? throw new InvalidOperationException("repo root not found"), "shared", name);
    }
}
