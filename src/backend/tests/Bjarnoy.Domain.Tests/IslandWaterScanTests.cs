using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// Finding an island from a hex (<see cref="IslandWater.ShapesCovering"/>, <see cref="IslandWater.LandmassesIn"/>): the scan of the land
/// boxes that cover a hex finds the islands world generation made, with their enclosed water, without scanning the world.
/// </summary>
public class IslandWaterScanTests
{
    [Fact]
    public void The_boxes_covering_an_island_hex_find_the_generated_island_and_its_enclosed_water()
    {
        var options = TestWorlds.Options(1);
        var generated = TestWorlds.Generate(options);
        var sampler = new TerrainSampler(options);
        var green = generated.Islands.Where(i => !i.IsWasted).ToList();
        Assert.NotEmpty(green);

        foreach (var island in green.Take(5))
        {
            var found = IslandWater.ShapesCovering(sampler, island.Centre)
                .SelectMany(shape => IslandWater.LandmassesIn(sampler, shape))
                .Where(mass => mass.Tiles.Contains(island.Centre))
                .ToList();

            Assert.NotEmpty(found);
            Assert.All(found, mass =>
            {
                Assert.Equal(island.Tiles, mass.Tiles);
                Assert.Equal(island.InlandLakeTiles.Select(t => new HexCoord(t.Q, t.R)).OrderBy(c => c.Q).ThenBy(c => c.R), mass.EnclosedWater);
            });
        }
    }

    [Fact]
    public void Open_sea_far_from_every_island_is_covered_by_no_box()
    {
        var options = TestWorlds.Options(1);
        var sampler = new TerrainSampler(options);

        Assert.Empty(IslandWater.ShapesCovering(sampler, new HexCoord(options.Radius * 4, 0)));
    }
}
