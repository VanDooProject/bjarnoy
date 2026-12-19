using Bjarnoy.Domain.World.Peaks;
using Bjarnoy.Domain.World.V3;

namespace Bjarnoy.Domain.World;

/// <summary>One green island's rivers, bogland and inland lakes, from whichever generator its world's version uses.</summary>
/// <param name="Rivers">Every river tile.</param>
/// <param name="Bogs">Every bog tile.</param>
/// <param name="InlandLakes">Enclosed water the bog did not fill, sorted by (Q, R).</param>
/// <param name="SpringLooks">Every spring tile that starts a river, with the peak plan's slot it sits on (versions 2 and later).</param>
public sealed record IslandWaterData(
    IReadOnlyList<RiverTile> Rivers,
    IReadOnlyList<BogTile> Bogs,
    IReadOnlyList<HexCoord> InlandLakes,
    IReadOnlyDictionary<HexCoord, PeakSpring> SpringLooks);

/// <summary>
/// The one place that produces a green island's water for any generation version: versions 1 and 2 run
/// <see cref="RiverGenerator.GenerateWithBogs"/> (and the world stores the result), version 3 runs <see cref="V3Water"/> (and the
/// server computes it on demand, never storing it).
/// </summary>
public static class IslandWater
{
    /// <summary>The seed of island <paramref name="islandIndex"/>: the world seed plus a large prime per index, so two islands never share noise.</summary>
    public static int IslandSeed(WorldGenerationOptions options, int islandIndex) => options.Seed + (islandIndex * 104_729);

    /// <summary>Whether a world of this generation version stores no water: the server computes it per island on demand.</summary>
    public static bool IsComputedOnDemand(int generationVersion) => generationVersion >= GenerationVersions.V3;

    /// <summary>The water of green island <paramref name="islandIndex"/> whose land is <paramref name="tiles"/> (sorted by Q, R) with terrain <paramref name="land"/>.</summary>
    public static IslandWaterData Generate(
        IReadOnlyList<HexCoord> tiles,
        Dictionary<HexCoord, Terrain> land,
        TerrainSampler sampler,
        WorldGenerationOptions options,
        int islandIndex)
    {
        if (!IsComputedOnDemand(options.GenerationVersion))
        {
            var generated = RiverGenerator.GenerateWithBogs(tiles, land, sampler, options, islandIndex);
            return new IslandWaterData(generated.Rivers, generated.Bogs, generated.InlandLakes, generated.SpringLooks);
        }

        var plan = sampler.PeakPlanAt(tiles[0]) ?? throw new InvalidOperationException($"Island {islandIndex} has no peak plan.");
        var water = V3Water.Generate(tiles, sampler.TerrainAt, plan, IslandSeed(options, islandIndex));

        // V3 fills no enclosed sea pocket with bog: every pocket stays an inland lake, as a pocket the version-2 bog left alone does.
        var lakes = EnclosedWater.Tiles(tiles, sampler.IsLand);
        return new IslandWaterData(water.Rivers, water.Bogs, lakes, water.SpringLooks);
    }

    /// <summary>
    /// The water of green island <paramref name="islandIndex"/> rebuilt from the world's options alone: its tiles are the flood fill
    /// from <paramref name="centre"/> (a land hex of the island, the one the island stores), exactly the landmass world generation found.
    /// </summary>
    public static IslandWaterData Rebuild(WorldGenerationOptions options, TerrainSampler sampler, int islandIndex, HexCoord centre)
    {
        var mass = WorldGenerator.LandmassAt(sampler, centre);
        return Generate(mass.SortedTiles(), mass.Land, sampler, options, islandIndex);
    }

    /// <summary>
    /// The green islands' shapes whose land box holds <paramref name="coord"/>: where an island whose water is computed on demand can
    /// be found from a hex (its land, or the sea its land encloses). Empty for open sea.
    /// </summary>
    public static IReadOnlyList<IslandShape> ShapesCovering(TerrainSampler sampler, HexCoord coord) => sampler.GreenShapesCovering(coord);

    /// <summary>
    /// The green landmass that holds <paramref name="start"/> (a land hex of it), found by the same flood fill world generation and
    /// <see cref="Rebuild"/> use, with the sea it encloses. Independent of any box scan.
    /// </summary>
    public static LandmassTiles LandmassAt(TerrainSampler sampler, HexCoord start)
    {
        var tiles = WorldGenerator.LandmassAt(sampler, start).SortedTiles();
        return new LandmassTiles(tiles, EnclosedWater.Tiles(tiles, sampler.IsLand));
    }

    /// <summary>
    /// Every green landmass found in <paramref name="shape"/>'s land box (the scan world generation runs, see
    /// <see cref="WorldGenerator.FindLandmasses"/>), each with the sea it encloses: what maps a hex back to the island it belongs to.
    /// </summary>
    public static IReadOnlyList<LandmassTiles> LandmassesIn(TerrainSampler sampler, IslandShape shape) =>
        [.. WorldGenerator.ScanShape(sampler.TerrainAt, shape).Select(m =>
        {
            var tiles = m.SortedTiles();
            return new LandmassTiles(tiles, EnclosedWater.Tiles(tiles, sampler.IsLand));
        })];
}

/// <summary>One green landmass: its land hexes (sorted by Q, R) and the enclosed sea (inland lake hexes) inside it.</summary>
public sealed record LandmassTiles(IReadOnlyList<HexCoord> Tiles, IReadOnlyList<HexCoord> EnclosedWater);
