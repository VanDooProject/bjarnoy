using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// Once the world's endboss has triggered the rules' sampler (<see cref="TerrainSampler.WithWastedRevealed"/>) answers the
/// wasted layer, so fleets route around wasted land and armies can stand on it; before that it stays sea.
/// </summary>
public class WastedRevealTerrainTests
{
    // Seed 6 (the radius-1000 test world) places several wasted islands.
    private const int Seed = 6;

    private static readonly GeneratedWorld World = TestWorlds.Default(Seed);

    private static IReadOnlyList<GeneratedIsland> Wasted => [.. World.Islands.Where(i => i.IsWasted)];

    [Fact]
    public void A_revealed_sampler_answers_the_wasted_layer_where_the_plain_one_answers_sea()
    {
        var plain = new TerrainSampler(World.Options);
        var revealed = plain.WithWastedRevealed();

        Assert.NotEmpty(Wasted);
        foreach (var tile in Wasted.SelectMany(i => i.Tiles))
        {
            Assert.Equal(Terrain.Sea, plain.TerrainAt(tile));
            Assert.Equal(plain.WastedTerrainAt(tile), revealed.TerrainAt(tile));
            Assert.True(revealed.TerrainAt(tile).IsLand());
        }
    }

    [Fact]
    public void A_revealed_sampler_leaves_green_islands_untouched()
    {
        var plain = new TerrainSampler(World.Options);
        var revealed = plain.WithWastedRevealed();

        foreach (var tile in World.Islands.Where(i => !i.IsWasted).SelectMany(i => i.Tiles).Where((_, n) => n % 7 == 0))
        {
            Assert.Equal(plain.TerrainAt(tile), revealed.TerrainAt(tile));
        }

        Assert.Same(revealed, revealed.WithWastedRevealed());
        Assert.Same(plain, plain.WithWastedRevealed(false));
    }

    [Fact]
    public void A_fleet_sails_around_wasted_land_once_it_is_revealed_but_over_it_before()
    {
        var plain = new TerrainSampler(World.Options);
        var revealed = plain.WithWastedRevealed();
        // A small island: the pathfinder's search box is only as wide as the two endpoints are far apart, so a huge island would
        // leave no room to sail around it.
        var island = Wasted.Where(i => i.Tiles.Count >= 20).OrderBy(i => i.Tiles.Count).First();
        var tiles = island.Tiles.ToHashSet();
        var row = island.Tiles.Where(t => t.R == island.Centre.R).ToList();
        var west = new HexCoord(row.Min(t => t.Q) - 2, island.Centre.R);
        var east = new HexCoord(row.Max(t => t.Q) + 2, island.Centre.R);
        Assert.Equal(Terrain.Sea, revealed.TerrainAt(west));
        Assert.Equal(Terrain.Sea, revealed.TerrainAt(east));

        var before = HexPathfinder.FindPath(west, east, plain.TerrainAt, isLandUnit: false);
        var after = HexPathfinder.FindPath(west, east, revealed.TerrainAt, isLandUnit: false);

        Assert.NotNull(before);
        Assert.Contains(before, tiles.Contains);
        Assert.NotNull(after);
        var allWasted = Wasted.SelectMany(i => i.Tiles).ToHashSet();
        Assert.DoesNotContain(after, allWasted.Contains);
    }

    [Fact]
    public void A_land_army_walks_a_revealed_wasted_island_but_not_a_hidden_one()
    {
        var plain = new TerrainSampler(World.Options);
        var revealed = plain.WithWastedRevealed();
        var island = Wasted.OrderByDescending(i => i.Tiles.Count).First();
        var walkable = island.Tiles.Where(t => revealed.TerrainAt(t) is Terrain.Grass or Terrain.Sand or Terrain.Forest).ToList();
        var from = walkable[0];
        var to = walkable.First(t => t.DistanceTo(from) >= 2 && HexPathfinder.FindPath(from, t, revealed.TerrainAt, isLandUnit: true) is not null);

        Assert.NotNull(HexPathfinder.FindPath(from, to, revealed.TerrainAt, isLandUnit: true));
        Assert.Null(HexPathfinder.FindPath(from, to, plain.TerrainAt, isLandUnit: true));
    }
}
