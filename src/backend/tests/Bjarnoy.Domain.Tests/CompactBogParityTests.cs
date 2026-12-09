using System.Text.Json;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// The compact preset switches the bog guarantee and the landing-spot bog rule off (<c>BogReach</c> and
/// <c>BogGuaranteeMinTiles</c> 0). <c>src/shared/bog-compact-parity-golden.json</c> is read by this suite and by the frontend's
/// <c>bogCompactParity.test.ts</c>: one real 312-tile island of compact seed 1, on which the frontend alone used to place 58
/// guarantee bog tiles because it hardcoded 12 / 150. Each side generates it with its own implementation and must give no bog
/// and the same river tiles.
/// </summary>
public class CompactBogParityTests
{
    private static readonly JsonElement Fixture = JsonDocument.Parse(File.ReadAllText(FixturePath())).RootElement;

    [Fact]
    public void A_compact_island_gets_no_guarantee_bog_and_the_same_rivers_as_the_frontend()
    {
        var tiles = new List<HexCoord>();
        var land = new Dictionary<HexCoord, Terrain>();
        foreach (var t in Fixture.GetProperty("tiles").EnumerateArray())
        {
            var coord = new HexCoord(t[0].GetInt32(), t[1].GetInt32());
            tiles.Add(coord);
            land[coord] = ParseTerrain(t[2].GetString()!);
        }

        var options = WorldGenerationOptions.Compact(Fixture.GetProperty("worldSeed").GetInt32(), Fixture.GetProperty("radius").GetInt32());
        Assert.Equal(0, options.BogReach);
        Assert.Equal(0, options.BogGuaranteeMinTiles);

        var actual = RiverGenerator.GenerateWithBogs(tiles, land, new TerrainSampler(options), options, Fixture.GetProperty("islandIndex").GetInt32());

        Assert.Empty(actual.Bogs);
        var expected = Fixture.GetProperty("rivers").EnumerateArray().Select(r => (r[0].GetInt32(), r[1].GetInt32())).ToList();
        Assert.Equal(expected, actual.Rivers.Select(r => (r.Coord.Q, r.Coord.R)).ToList());
    }

    private static Terrain ParseTerrain(string wireName) => wireName switch
    {
        "sea" => Terrain.Sea,
        "sand" => Terrain.Sand,
        "grass" => Terrain.Grass,
        "forest" => Terrain.Forest,
        "mountain" => Terrain.Mountain,
        _ => throw new InvalidOperationException($"Unexpected terrain '{wireName}' in the fixture"),
    };

    private static string FixturePath()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Bjarnoy.slnx")))
        {
            dir = dir.Parent;
        }

        return Path.Combine(dir?.Parent?.FullName ?? throw new InvalidOperationException("repo root not found"), "shared", "bog-compact-parity-golden.json");
    }
}
