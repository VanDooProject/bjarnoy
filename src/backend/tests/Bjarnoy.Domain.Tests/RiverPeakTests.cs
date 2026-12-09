using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// Rivers on mountain generation version 2 (the peak plan): mountains are closed to water, a river starts on a plan spring slot
/// and leaves by its edge, and crosses a mountain range only through a gorge, straight from one gorge edge to the other.
/// </summary>
public class RiverPeakTests
{
    private static readonly int[] CompactSeeds = [1, 2, 3];

    private static GeneratedWorld CompactV2(int seed) =>
        TestWorlds.Generate(WorldGenerationOptions.Compact(seed, 300) with { MountainGenVersion = MountainGenVersions.V2 });

    private static IEnumerable<(int Seed, GeneratedIsland Island, TerrainSampler Sampler, PeakPlan Plan)> Islands()
    {
        foreach (var seed in CompactSeeds)
        {
            var world = CompactV2(seed);
            var sampler = new TerrainSampler(world.Options);
            foreach (var island in world.Islands.Where(i => !i.IsWasted))
            {
                var plan = sampler.PeakPlanAt(island.Tiles[0]);
                Assert.NotNull(plan);
                yield return (seed, island, sampler, plan);
            }
        }
    }

    [Fact]
    public void Rivers_cross_mountains_only_on_spring_and_gorge_tiles()
    {
        var rivers = 0;
        var springsOnMountains = 0;
        var gorgesCrossed = 0;
        foreach (var (seed, island, _, plan) in Islands())
        {
            var gorges = plan.Gorges.ToDictionary(g => g.Cell);
            foreach (var tile in island.RiverTiles)
            {
                if (!plan.Mountains.Contains(tile.Coord))
                {
                    continue;
                }

                var where = $"seed {seed} island {island.Index} tile {tile.Coord}";
                if (tile.Shape == RiverTileShape.Spring)
                {
                    springsOnMountains++;
                    var slot = Assert.Contains(tile.Coord, island.PeakSprings);
                    Assert.Equal((int)tile.OutDirection!.Value, slot.Edge);
                    continue;
                }

                gorgesCrossed++;
                Assert.True(gorges.TryGetValue(tile.Coord, out var gorge), $"{where}: a river tile on a mountain that is neither a spring nor a gorge");
                var ins = tile.InDirections.Select(d => (int)d).ToList();
                var inDir = Assert.Single(ins);
                var outDir = (int)tile.OutDirection!.Value;
                Assert.True(
                    (inDir == gorge!.EdgeA && outDir == gorge.EdgeB) || (inDir == gorge.EdgeB && outDir == gorge.EdgeA),
                    $"{where}: gorge ({gorge.EdgeA},{gorge.EdgeB}) crossed {inDir} -> {outDir}");
            }

            rivers += island.RiverTiles.Count(t => t.Shape == RiverTileShape.Spring);
        }

        Assert.True(rivers > 5, $"only {rivers} springs");
        Assert.True(springsOnMountains > 0, "no spring on a mountain");
        _ = gorgesCrossed;
    }

    [Fact]
    public void Every_recorded_spring_look_is_a_slot_cell_and_a_river_spring_tile()
    {
        var looks = 0;
        foreach (var (seed, island, _, plan) in Islands())
        {
            var slots = plan.Springs.Select(s => s.Cell).ToHashSet();
            var byCoord = island.RiverTiles.ToDictionary(t => t.Coord);
            foreach (var (coord, slot) in island.PeakSprings)
            {
                looks++;
                Assert.Contains(coord, slots);
                Assert.Contains(slot, plan.Springs);
                Assert.Equal(coord, slot.Cell);
                Assert.True(byCoord.TryGetValue(coord, out var tile) && tile.Shape == RiverTileShape.Spring, $"seed {seed} island {island.Index}: look at {coord} is not a river spring");
            }

            // Every river spring on a slot cell has its look recorded.
            foreach (var spring in island.RiverTiles.Where(t => t.Shape == RiverTileShape.Spring && slots.Contains(t.Coord)))
            {
                Assert.True(island.PeakSprings.ContainsKey(spring.Coord), $"seed {seed}: spring {spring.Coord} has no look");
            }
        }

        Assert.True(looks > 5, $"only {looks} looks");
    }

    [Fact]
    public void A_version_1_world_records_no_spring_looks()
    {
        var world = TestWorlds.Generate(WorldGenerationOptions.Compact(1, 300) with { MountainGenVersion = MountainGenVersions.V1 });
        Assert.All(world.Islands, i => Assert.Empty(i.PeakSprings));
    }

    private const int WallRadius = 14;
    private static readonly HexCoord Gorge = new(0, 3);
    private static readonly HexCoord WallSpring = new(0, -6);

    /// <summary>
    /// A hand-built island: a grass disc cut in two by a closed mountain wall (the column q = 0), one gorge in the wall and one
    /// spring slot in it. The west side has no coast (the land goes on there), so the one outlet lies east and the river from
    /// the spring (which lets its water out westwards) can only reach it through the gorge.
    /// </summary>
    private static (RiverGenerator.Result Result, PeakSpring Slot) WallIsland(int seed, int springEdge)
    {
        var origin = new HexCoord(0, 0);
        var tiles = new List<HexCoord>();
        for (var q = -WallRadius; q <= WallRadius; q++)
        {
            for (var r = Math.Max(-WallRadius, -q - WallRadius); r <= Math.Min(WallRadius, -q + WallRadius); r++)
            {
                tiles.Add(new HexCoord(q, r));
            }
        }

        var land = tiles.ToDictionary(t => t, t => t.Q == 0 ? Terrain.Mountain : Terrain.Grass);
        var slot = new PeakSpring("seep", WallSpring, 0, WallSpring, springEdge, PeakSpringTier.Reads);
        var roles = tiles.Where(t => t.Q == 0).ToDictionary(t => t, _ => PeakCellRole.Crest);
        var plan = new PeakPlan([], roles, new HashSet<HexCoord>(), [slot], [new PeakGorge(Gorge, 3, 0)]);
        var options = WorldGenerationOptions.ForSeed(seed);
        var result = RiverGenerator.GenerateGreen(
            tiles,
            land,
            new HashSet<HexCoord>(tiles),
            c => (WallRadius - HexCoord.Distance(origin, c)) / (double)WallRadius,
            c => c.Q <= 0 || HexCoord.Distance(origin, c) <= WallRadius,
            options,
            seed,
            null,
            plan);
        return (result, slot);
    }

    [Fact]
    public void A_river_crosses_a_mountain_wall_only_through_its_gorge()
    {
        foreach (var seed in new[] { 1, 2, 3 })
        {
            var (result, slot) = WallIsland(seed, springEdge: 3);
            var onWall = result.Rivers.Where(t => t.Coord.Q == 0).ToList();

            // The spring on the wall and the gorge are the only river tiles on the mountains.
            Assert.True(new HashSet<HexCoord> { WallSpring, Gorge }.SetEquals(onWall.Select(t => t.Coord)), "the spring and the gorge are the only river tiles on the wall");
            var spring = onWall.Single(t => t.Coord == WallSpring);
            Assert.Equal(RiverTileShape.Spring, spring.Shape);
            Assert.Equal((TileOrientation)3, spring.OutDirection);

            // Water arrives across one gorge edge (west) and leaves by the other (east).
            var gorge = onWall.Single(t => t.Coord == Gorge);
            Assert.Equal([(TileOrientation)3], gorge.InDirections);
            Assert.Equal((TileOrientation)0, gorge.OutDirection);
            Assert.Equal(RiverTileShape.Straight, gorge.Shape);
            Assert.Equal(slot, Assert.Single(result.SpringLooks).Value);
        }
    }

    [Fact]
    public void A_spring_lets_its_water_out_by_its_slot_edge_only()
    {
        // The slot edge points east: the river leaves the wall eastwards and never needs the gorge.
        var (result, _) = WallIsland(1, springEdge: 0);
        var spring = result.Rivers.Single(t => t.Shape == RiverTileShape.Spring);
        Assert.Equal(WallSpring, spring.Coord);
        Assert.Equal((TileOrientation)0, spring.OutDirection);
        Assert.DoesNotContain(result.Rivers, t => t.Coord.Q == 0 && t.Coord != WallSpring);
        Assert.All(result.Rivers.Where(t => t.Coord != WallSpring), t => Assert.True(t.Coord.Q > 0));
    }
}
