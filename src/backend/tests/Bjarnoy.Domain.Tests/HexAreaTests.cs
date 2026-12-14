using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// <see cref="HexArea.ForRoutesAmong"/>: walls outside the box a read of the world's walls is narrowed to never change a route between the
/// hexes it was made for, so narrowing the read changes no route.
/// </summary>
public sealed class HexAreaTests
{
    private static readonly Guid Owner = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid Stranger = Guid.Parse("00000000-0000-0000-0000-00000000000b");

    [Fact]
    public void No_point_has_no_area()
    {
        Assert.Null(HexArea.ForRoutesAmong([]));
    }

    [Fact]
    public void The_area_pads_the_points_by_a_multiple_of_their_diameter_and_covers_the_pathfinders_search_box()
    {
        var from = new HexCoord(0, 0);
        var to = new HexCoord(30, 0);

        var area = HexArea.ForRoutesAmong([from, to])!.Value;

        // The pathfinder searches the box of its two ends padded by max(10, distance): this area contains it.
        var distance = from.DistanceTo(to);
        Assert.True(area.Contains(new HexCoord(-distance, -distance)));
        Assert.True(area.Contains(new HexCoord(30 + distance, distance)));
        Assert.False(area.Contains(new HexCoord(1000, 0)));
        Assert.True(area.Covers(new HexArea(0, 30, 0, 0)));
    }

    [Fact]
    public void Close_points_still_get_the_minimum_padding()
    {
        var area = HexArea.ForRoutesAmong([new HexCoord(5, 5)])!.Value;

        Assert.True(area.Contains(new HexCoord(5 + 10, 5 - 10)));
        Assert.True(area.Contains(new HexCoord(5 - 10, 5 + 10)));
    }

    [Fact]
    public void Routes_between_the_points_are_the_same_with_only_the_walls_inside_the_area()
    {
        // A field of grass crossed by many walls, some far from the routes; every route between two points is planned with all the
        // walls and with only those inside the area of the points.
        var walls = new List<StandingWall>();
        var random = new Random(7);
        for (var i = 0; i < 3000; i++)
        {
            var coord = new HexCoord(random.Next(-500, 500), random.Next(-500, 500));
            walls.Add(new StandingWall(coord, IsGate: random.Next(4) == 0, i % 2 == 0 ? Owner : Stranger));
        }

        Terrain Grass(HexCoord h) => Math.Abs(h.Q) <= 600 && Math.Abs(h.R) <= 600 ? Terrain.Grass : Terrain.Sea;
        var points = new[] { new HexCoord(-20, -10), new HexCoord(25, 15), new HexCoord(5, -30), new HexCoord(0, 0) };
        var area = HexArea.ForRoutesAmong(points)!.Value;
        var all = new PalisadeIndex(walls.DistinctBy(w => w.Coord), Grass, _ => false).ForOwner(Owner);
        var near = new PalisadeIndex(walls.Where(w => area.Contains(w.Coord)).DistinctBy(w => w.Coord), Grass, _ => false).ForOwner(Owner);

        Assert.True(walls.Any(w => !area.Contains(w.Coord)), "the scene must have walls outside the area");
        foreach (var from in points)
        {
            foreach (var to in points.Where(p => p != from))
            {
                var wide = HexPathfinder.FindPath(from, to, Grass, true, null, _ => false, all?.Blocked, all?.FriendlyGate, all?.HalfOpen, all?.BridgeCost);
                var narrow = HexPathfinder.FindPath(from, to, Grass, true, null, _ => false, near?.Blocked, near?.FriendlyGate, near?.HalfOpen, near?.BridgeCost);
                Assert.Equal(wide, narrow);
            }
        }
    }
}
