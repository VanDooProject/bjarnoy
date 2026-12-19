using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Infrastructure.Tests.Services;

public sealed class IslandWaterLocatorTests
{
    private static readonly WorldGenerationOptions Options =
        WorldGenerationOptions.Compact(2, 400) with { GenerationVersion = GenerationVersions.V3 };

    private static readonly Lazy<(IReadOnlyList<GeneratedIsland> Islands, IReadOnlyList<IslandWaterRow> Rows)> World = new(() =>
    {
        var islands = new WorldGenerator(Options).Generate().Islands.Where(i => !i.IsWasted).ToList();
        return (islands, islands.Select(i => new IslandWaterRow(
            Guid.NewGuid(), i.Index, i.Centre.Q, i.Centre.R, false, GenerationVersions.V3, [], [], [])).ToList());
    });

    private static IslandWaterLocator NewLocator() => new(Guid.NewGuid(), Options, World.Value.Rows);

    [Fact]
    public void A_hex_far_outside_the_world_has_no_island_and_touches_no_cache()
    {
        var locator = NewLocator();
        Assert.True(World.Value.Rows.Count > 0);

        foreach (var far in new[] { new HexCoord(Options.Radius * 40, 0), new HexCoord(-123_457, 99_999), new HexCoord(0, -(Options.Radius + 1000)) })
        {
            Assert.Null(locator.IslandAt(far));
        }

        Assert.Equal(0, locator.CachedCount);
    }

    [Fact]
    public void An_island_is_found_from_any_of_its_hexes_whichever_boxes_earlier_lookups_scanned()
    {
        var (islands, rows) = World.Value;
        var warmed = NewLocator();

        // Warm the second locator with lookups on every island, so its scanned boxes differ from a fresh one's.
        for (var k = 0; k < islands.Count; k++)
        {
            Assert.Equal(rows[k].Id, warmed.IslandAt(islands[k].Centre)!.Id);
        }

        for (var k = 0; k < Math.Min(8, islands.Count); k++)
        {
            var expected = rows[k].Id;
            foreach (var tile in islands[k].Tiles.Where((_, i) => i % 7 == 0).Take(40))
            {
                Assert.Equal(expected, NewLocator().IslandAt(tile)?.Id);
                Assert.Equal(expected, warmed.IslandAt(tile)?.Id);
            }
        }
    }
}
