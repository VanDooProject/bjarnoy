using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>Where the hörgr go when a midgame starts (<c>runes.md</c>, "Hörgr").</summary>
public class HorgrPlacementTests
{
    private static HorgrIsland Island(int index, bool free, double share, int hexes) =>
        new(
            new Guid(index + 1, 0, 0, [0, 0, 0, 0, 0, 0, 0, 0]),
            index,
            free,
            share,
            [.. Enumerable.Range(0, hexes).Select(i => new HexCoord(index * 1000 + i, -(index * 1000 + i) / 2))]);

    private static List<HorgrIsland> World(int free, int settled, int hexes = 40)
    {
        var islands = new List<HorgrIsland>();
        for (var i = 0; i < free; i++)
        {
            islands.Add(Island(i, true, 1, hexes));
        }

        for (var i = 0; i < settled; i++)
        {
            islands.Add(Island(free + i, false, 0.9 - (i * 0.05), hexes));
        }

        return islands;
    }

    [Fact]
    public void PlacesCopiesTimesTwentyFourHorgr()
    {
        var placed = HorgrPlacement.Place(World(30, 30), copies: 2, seed: 42);

        Assert.Equal(48, placed.Count);
    }

    [Fact]
    public void EveryRuneGetsExactlyTheCopies()
    {
        var placed = HorgrPlacement.Place(World(10, 4), copies: 3, seed: 7);

        foreach (var rune in RuneFacts.All)
        {
            Assert.Equal(3, placed.Count(h => h.Rune == rune));
        }
    }

    [Fact]
    public void SameInputsGiveTheSameResultAndAnotherSeedAnotherOne()
    {
        var islands = World(30, 10);

        var a = HorgrPlacement.Place(islands, 2, 99);
        var b = HorgrPlacement.Place([.. islands], 2, 99);
        var c = HorgrPlacement.Place(islands, 2, 100);

        Assert.Equal(a, b);
        Assert.NotEqual(a, c);
    }

    [Fact]
    public void FreeIslandsComeFirstThenTheSettledWithTheMostFreeLand()
    {
        var islands = new List<HorgrIsland>
        {
            Island(0, false, 0.2, 10),
            Island(1, true, 1, 10),
            Island(2, false, 0.8, 10),
            Island(3, true, 1, 10),
            Island(4, false, 0.5, 10),
        };

        var order = HorgrPlacement.OrderIslands(islands, 5).Select(i => i.Index).ToList();

        Assert.Equal(new[] { 1, 3 }, order.Take(2).OrderBy(i => i));
        Assert.Equal(new[] { 2, 4, 0 }, order.Skip(2));
    }

    [Fact]
    public void WithEnoughIslandsEachGetsOneHorgrAndFreeOnesAreUsedFirst()
    {
        var islands = World(free: 30, settled: 30);

        var placed = HorgrPlacement.Place(islands, copies: 2, seed: 11);

        Assert.Equal(48, placed.Select(h => h.IslandId).Distinct().Count());
        var freeIds = islands.Where(i => i.Free).Select(i => i.Id).ToHashSet();
        Assert.Equal(30, placed.Count(h => freeIds.Contains(h.IslandId)));
    }

    [Fact]
    public void FewerIslandsThanHorgrGoRoundTheSameOrderAgain()
    {
        var islands = World(free: 3, settled: 1);

        var placed = HorgrPlacement.Place(islands, copies: 2, seed: 3);

        Assert.Equal(48, placed.Count);
        Assert.All(islands, island => Assert.Equal(12, placed.Count(h => h.IslandId == island.Id)));
        // The first pass visits every island once before any island gets a second hörgr.
        Assert.Equal(4, placed.Take(4).Select(h => h.IslandId).Distinct().Count());
        Assert.Equal(4, placed.Skip(4).Take(4).Select(h => h.IslandId).Distinct().Count());
    }

    [Fact]
    public void NoHexIsUsedTwiceAndEveryHorgrStandsOnAFreeHexOfItsIsland()
    {
        var islands = World(free: 3, settled: 2);

        var placed = HorgrPlacement.Place(islands, copies: 2, seed: 8);

        Assert.Equal(placed.Count, placed.Select(h => h.Coord).Distinct().Count());
        foreach (var h in placed)
        {
            Assert.Contains(h.Coord, islands.Single(i => i.Id == h.IslandId).FreeHexes);
        }
    }

    [Fact]
    public void AnIslandWithoutFreeHexesGetsNone()
    {
        var islands = new List<HorgrIsland> { Island(0, true, 1, 0), Island(1, true, 1, 30) };

        var placed = HorgrPlacement.Place(islands, copies: 2, seed: 1);

        Assert.Equal(30, placed.Count);
        Assert.All(placed, h => Assert.Equal(islands[1].Id, h.IslandId));
    }

    [Fact]
    public void NoIslandsGiveNoHorgr() =>
        Assert.Empty(HorgrPlacement.Place([], copies: 2, seed: 1));

    [Fact]
    public void RuneWireNamesAndAettirFollowTheFuthark()
    {
        Assert.Equal(24, RuneFacts.All.Count);
        Assert.Equal("fehu", RuneFacts.WireName(RuneType.Fehu));
        Assert.Equal(Aett.Freyr, RuneFacts.AettOf(RuneType.Wunjo));
        Assert.Equal(Aett.Hagal, RuneFacts.AettOf(RuneType.Hagalaz));
        Assert.Equal(Aett.Tyr, RuneFacts.AettOf(RuneType.Tiwaz));
        Assert.Equal(Aett.Tyr, RuneFacts.AettOf(RuneType.Othala));
        Assert.True(RuneFacts.TryParse("thurisaz", out var rune));
        Assert.Equal(RuneType.Thurisaz, rune);
        Assert.False(RuneFacts.TryParse("nope", out _));
    }
}
