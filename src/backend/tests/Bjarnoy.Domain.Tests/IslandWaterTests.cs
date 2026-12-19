using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.V3;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// <see cref="IslandWater"/>: one place that produces a green island's water for any generation version. Version 3 takes it from
/// <see cref="V3Water"/> (computed at creation and, on a server, again on demand), versions 1 and 2 from the river generator.
/// </summary>
public class IslandWaterTests
{
    private const int Radius = 1000;

    private static GeneratedWorld Generate(int seed, int version) =>
        TestWorlds.Generate(WorldGenerationOptions.ForSeed(seed) with { Radius = Radius, GenerationVersion = version });

    [Fact]
    public void Version_3_is_accepted_and_is_the_latest()
    {
        (WorldGenerationOptions.ForSeed(1) with { GenerationVersion = GenerationVersions.V3 }).Validate();
        Assert.Equal(GenerationVersions.V3, GenerationVersions.Latest);
        Assert.Equal(GenerationVersions.V2, GenerationVersions.NewWorldDefault);
    }

    [Fact]
    public void A_version_3_world_has_the_terrain_and_mountains_of_version_2()
    {
        var v2 = new TerrainSampler(WorldGenerationOptions.ForSeed(2) with { Radius = Radius, GenerationVersion = GenerationVersions.V2 });
        var v3 = new TerrainSampler(WorldGenerationOptions.ForSeed(2) with { Radius = Radius, GenerationVersion = GenerationVersions.V3 });
        var checkedHexes = 0;
        for (var q = -120; q <= 120; q++)
        {
            for (var r = -120; r <= 120; r++)
            {
                var c = new HexCoord(q, r);
                Assert.Equal(v2.TerrainAt(c), v3.TerrainAt(c));
                checkedHexes++;
            }
        }

        Assert.True(checkedHexes > 0);
    }

    [Fact]
    public void A_version_3_islands_water_is_what_V3Water_makes_of_it_and_start_positions_avoid_its_rivers()
    {
        var withWater = 0;
        foreach (var seed in new[] { 1, 2, 3 })
        {
            var world = Generate(seed, GenerationVersions.V3);
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted))
            {
                var expected = V3Water.Generate(island.Tiles, sampler.TerrainAt, sampler.PeakPlanAt(island.Tiles[0])!, seed + (island.Index * 104_729));
                Assert.Equal(expected.Rivers, island.RiverTiles);
                Assert.Equal(expected.Bogs, island.BogTiles);
                Assert.Equal(expected.SpringLooks, island.PeakSprings);

                var riverHexes = island.RiverTiles.Select(t => t.Coord).ToHashSet();
                Assert.All(island.StartPositions, p => Assert.DoesNotContain(p, riverHexes));
                withWater += island.RiverTiles.Count > 0 ? 1 : 0;
            }
        }

        Assert.True(withWater > 0);
    }

    [Fact]
    public void Rebuilding_an_island_from_its_centre_gives_the_water_world_generation_made_for_every_version()
    {
        foreach (var version in new[] { GenerationVersions.V2, GenerationVersions.V3 })
        {
            var world = Generate(3, version);
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted))
            {
                var rebuilt = IslandWater.Rebuild(world.Options, sampler, island.Index, island.Centre);
                Assert.Equal(island.RiverTiles, rebuilt.Rivers);
                Assert.Equal(island.BogTiles, rebuilt.Bogs);
                Assert.Equal(island.InlandLakeTiles, rebuilt.InlandLakes);
            }
        }
    }

    [Fact]
    public void Versions_1_and_2_still_get_the_river_generators_water()
    {
        var world = Generate(1, GenerationVersions.V2);
        var sampler = new TerrainSampler(world.Options);
        var island = world.Islands.First(i => !i.IsWasted && i.RiverTiles.Count > 0);
        var land = island.Tiles.ToDictionary(t => t, sampler.TerrainAt);
        var expected = RiverGenerator.GenerateWithBogs(island.Tiles, land, sampler, world.Options, island.Index);

        var actual = IslandWater.Generate(island.Tiles, land, sampler, world.Options, island.Index);

        Assert.Equal(expected.Rivers, actual.Rivers);
        Assert.Equal(expected.Bogs, actual.Bogs);
        Assert.Equal(expected.InlandLakes, actual.InlandLakes);
    }
}
