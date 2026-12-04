using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// How bridges open wide rivers to land armies (<c>docs/design/economy.md</c> section 5, <see cref="BridgeIndex"/>): a wide river is shut
/// without one; level 1 and 2 make the crossing slower than any terrain, level 3 is as free as the land, level 4 is free for the owner and
/// their friends only. The scene is a strip of grass (q 0..6, r -3..3) cut in two by a wide river down the column q = 3 whose ends are closed by mountains.
/// </summary>
public sealed class BridgeMovementTests
{
    private static readonly Guid Owner = Guid.Parse("00000000-0000-0000-0000-00000000000a");
    private static readonly Guid Friend = Guid.Parse("00000000-0000-0000-0000-00000000000c");
    private static readonly Guid Stranger = Guid.Parse("00000000-0000-0000-0000-00000000000b");

    private static readonly HexCoord West = new(1, 0);
    private static readonly HexCoord East = new(5, 0);
    private static readonly HexCoord Span = new(3, 0);

    private static Dictionary<HexCoord, Terrain> Strip()
    {
        var terrain = new Dictionary<HexCoord, Terrain>();
        for (var q = 0; q <= 6; q++)
        {
            for (var r = -3; r <= 3; r++)
            {
                terrain[new HexCoord(q, r)] = Terrain.Grass;
            }
        }

        terrain[new HexCoord(3, -4)] = Terrain.Mountain;
        terrain[new HexCoord(3, 4)] = Terrain.Mountain;
        return terrain;
    }

    private static bool IsRiver(HexCoord h) => h.Q == 3 && h.R is >= -3 and <= 3;

    private static BridgeIndex Index(IReadOnlyDictionary<HexCoord, Terrain> terrain, int? level, Guid? owner = null, Func<Guid, Guid, bool>? friends = null) =>
        new(level is { } l ? [new StandingBridge(Span, l, owner ?? Owner)] : [], h => terrain.GetValueOrDefault(h, Terrain.Sea), friends);

    private static bool Friends(Guid a, Guid b) => (a == Owner && b == Friend) || (a == Friend && b == Owner);

    private static IReadOnlyList<HexCoord>? Route(IReadOnlyDictionary<HexCoord, Terrain> terrain, BridgeIndex bridges, Guid walker, Func<HexCoord, bool>? wide = null) =>
        HexPathfinder.FindPath(
            West, East, h => terrain.GetValueOrDefault(h, Terrain.Sea), true,
            IsRiver, wide ?? IsRiver, bridgeCost: bridges.ForOwner(walker));

    private static double Hours(IReadOnlyDictionary<HexCoord, Terrain> terrain, BridgeIndex bridges, Guid walker, IReadOnlyList<HexCoord> path) =>
        HexPathfinder.CumulativeHours(
            path, h => terrain.GetValueOrDefault(h, Terrain.Sea), 1.0, isRiver: IsRiver, isWideRiver: IsRiver, bridgeCost: bridges.ForOwner(walker))[^1];

    [Fact]
    public void Without_a_bridge_the_wide_river_is_shut_to_everyone()
    {
        var terrain = Strip();
        Assert.Null(Route(terrain, Index(terrain, null), Owner));
        Assert.Null(Route(terrain, Index(terrain, null), Stranger));
    }

    [Fact]
    public void A_foundation_does_not_open_the_river()
    {
        var terrain = Strip();
        Assert.Null(Route(terrain, Index(terrain, 0), Owner));
    }

    [Theory]
    [InlineData(1, 3 + 6.0)] // three grass steps plus the span
    [InlineData(2, 3 + 4.0)]
    [InlineData(3, 3 + 1.5)]
    [InlineData(4, 3 + 1.5)]
    public void Each_level_prices_the_crossing_for_the_owner_and_for_a_stranger_alike_up_to_level_3(int level, double expected)
    {
        var terrain = Strip();
        var bridges = Index(terrain, level);

        var path = Route(terrain, bridges, Owner);
        Assert.NotNull(path);
        Assert.Contains(Span, path!);
        Assert.Equal(expected, Hours(terrain, bridges, Owner, path));

        if (level <= 3)
        {
            var strangerPath = Route(terrain, bridges, Stranger);
            Assert.NotNull(strangerPath);
            Assert.Equal(expected, Hours(terrain, bridges, Stranger, strangerPath!));
        }
    }

    [Fact]
    public void The_step_costs_are_the_causeway_and_footbridge_constants_over_the_base_step()
    {
        var terrain = Strip();
        Assert.Equal(1.0 + HexPathfinder.CausewayCrossingCost, Index(terrain, 1).CrossingCost(Span, Owner));
        Assert.Equal(6.0, Index(terrain, 1).CrossingCost(Span, Owner));
        Assert.Equal(1.0 + HexPathfinder.FootbridgeCrossingCost, Index(terrain, 2).CrossingCost(Span, Owner));
        Assert.Equal(4.0, Index(terrain, 2).CrossingCost(Span, Owner));
    }

    [Fact]
    public void A_kings_and_a_guarded_bridge_cost_1_5_whatever_the_ground_under_the_river()
    {
        var terrain = Strip();
        foreach (var ground in new[] { Terrain.Grass, Terrain.Sand, Terrain.Forest })
        {
            terrain[Span] = ground;
            Assert.Equal(1.0 + HexPathfinder.KingsBridgeCrossingCost, Index(terrain, 3).CrossingCost(Span, Stranger));
            Assert.Equal(1.5, Index(terrain, 3).CrossingCost(Span, Stranger));
            Assert.Equal(1.5, Index(terrain, 4).CrossingCost(Span, Owner));
        }
    }

    [Fact]
    public void A_guarded_bridge_opens_for_its_owner_and_friends_and_not_for_strangers()
    {
        var terrain = Strip();
        var bridges = Index(terrain, 4, friends: Friends);

        Assert.NotNull(Route(terrain, bridges, Owner));
        Assert.NotNull(Route(terrain, bridges, Friend));
        Assert.Null(Route(terrain, bridges, Stranger));
        Assert.Null(bridges.CrossingCost(Span, Stranger));
    }

    [Fact]
    public void A_level_3_bridge_is_open_to_a_stranger_where_the_level_4_one_was_not()
    {
        var terrain = Strip();
        Assert.Null(Route(terrain, Index(terrain, 4), Stranger));
        Assert.NotNull(Route(terrain, Index(terrain, 3), Stranger));
    }

    [Fact]
    public void A_bridge_never_changes_the_price_of_a_stream()
    {
        var terrain = Strip();
        var bridges = Index(terrain, 1);

        // The river is only a stream here: the flat stream price, whatever bridge stands on it.
        var path = Route(terrain, bridges, Owner, wide: _ => false);
        Assert.NotNull(path);
        Assert.Equal(3 + 1.0 + HexPathfinder.RiverCrossingCost, HexPathfinder.CumulativeHours(path!, h => terrain.GetValueOrDefault(h, Terrain.Sea), 1.0, isRiver: IsRiver, isWideRiver: _ => false, bridgeCost: bridges.ForOwner(Owner))[^1], 1e-9);
    }

    [Fact]
    public void A_sieged_guarded_bridge_burns_one_level_and_opens_to_everyone()
    {
        var terrain = Strip();
        List<PlacedBuilding> buildings = [new(new HexCoord(0, 0), BuildingType.Longhouse, 7), new(Span, BuildingType.Bridge, 4)];

        // Ten catapults would take a building down many levels; a bridge only ever burns one per siege.
        var outcome = SiegeResolver.Resolve([new UnitStack(UnitType.Catapult, 10)], buildings, requestedTargetCoord: Span, seed: 1);

        Assert.True(outcome.Applied);
        Assert.Equal(BuildingType.Bridge, outcome.TargetType);
        Assert.Equal(4, outcome.LevelBefore);
        Assert.Equal(3, outcome.LevelAfter);
        Assert.Contains(outcome.UpdatedBuildings!, b => b.Type == BuildingType.Bridge && b.Level == 3);

        var before = Index(terrain, 4);
        Assert.Null(Route(terrain, before, Stranger));

        var after = new BridgeIndex(
            outcome.UpdatedBuildings!.Where(b => b.Type == BuildingType.Bridge).Select(b => new StandingBridge(b.Coord, b.Level, Owner)),
            h => terrain.GetValueOrDefault(h, Terrain.Sea));
        Assert.NotNull(Route(terrain, after, Stranger));
    }

    [Fact]
    public void A_level_1_bridge_burnt_once_is_gone_and_the_river_shuts_again()
    {
        var terrain = Strip();
        List<PlacedBuilding> buildings = [new(new HexCoord(0, 0), BuildingType.Longhouse, 7), new(Span, BuildingType.Bridge, 1)];

        var outcome = SiegeResolver.Resolve([new UnitStack(UnitType.Catapult, 1)], buildings, requestedTargetCoord: Span, seed: 1);

        Assert.Equal(0, outcome.LevelAfter);
        Assert.DoesNotContain(outcome.UpdatedBuildings!, b => b.Type == BuildingType.Bridge);
        Assert.Null(Route(terrain, new BridgeIndex([], h => terrain.GetValueOrDefault(h, Terrain.Sea)), Owner));
    }

    [Fact]
    public void The_route_rules_pass_the_bridge_on_with_or_without_walls()
    {
        var terrain = Strip();
        var noWalls = new PalisadeIndex([], h => terrain.GetValueOrDefault(h, Terrain.Sea), _ => false);

        Assert.Null(new LandRouteIndex(noWalls, Index(terrain, null)).ForOwner(Owner));

        var rules = new LandRouteIndex(noWalls, Index(terrain, 2)).ForOwner(Owner);
        Assert.NotNull(rules?.BridgeCost);
        Assert.Equal(4.0, rules!.BridgeCost!(Span));
        Assert.False(rules.Blocked(Span));
    }

    private static BridgeIndex FordIndex(IReadOnlyDictionary<HexCoord, Terrain> terrain, int? bridgeLevel = null, Guid? bridgeOwner = null) =>
        new(
            bridgeLevel is { } l ? [new StandingBridge(Span, l, bridgeOwner ?? Owner)] : [],
            h => terrain.GetValueOrDefault(h, Terrain.Sea), fords: [Span]);

    [Fact]
    public void A_ford_alone_opens_the_wide_river_at_the_stream_price_for_everyone()
    {
        var terrain = Strip();
        var ford = FordIndex(terrain);

        Assert.False(ford.IsEmpty);
        Assert.Equal(1.0 + HexPathfinder.RiverCrossingCost, ford.CrossingCost(Span, Stranger));
        Assert.Equal(9.0, ford.CrossingCost(Span, Owner));
        Assert.Null(ford.CrossingCost(new HexCoord(3, 1), Owner));
        Assert.NotNull(Route(terrain, ford, Stranger));
        Assert.True(Hours(terrain, ford, Stranger, Route(terrain, ford, Stranger)!) > 0);
    }

    [Fact]
    public void A_standing_bridge_on_the_ford_wins_over_the_ford_price()
    {
        var terrain = Strip();
        Assert.Equal(1.5, FordIndex(terrain, 3).CrossingCost(Span, Stranger));
        Assert.Equal(4.0, FordIndex(terrain, 2).CrossingCost(Span, Stranger));
        Assert.Equal(6.0, FordIndex(terrain, 1).CrossingCost(Span, Stranger));
    }

    [Fact]
    public void A_guarded_bridge_on_the_ford_still_shuts_it_to_a_stranger()
    {
        var terrain = Strip();
        var ford = FordIndex(terrain, BridgeIndex.GuardedLevel);

        Assert.Null(ford.CrossingCost(Span, Stranger));
        Assert.Null(Route(terrain, ford, Stranger));
        Assert.Equal(1.5, ford.CrossingCost(Span, Owner));
    }

    [Fact]
    public void A_ford_is_a_route_rule_on_its_own()
    {
        var terrain = Strip();
        var noWalls = new PalisadeIndex([], h => terrain.GetValueOrDefault(h, Terrain.Sea), _ => false);

        var rules = new LandRouteIndex(noWalls, FordIndex(terrain)).ForOwner(Owner);
        Assert.Equal(9.0, rules!.BridgeCost!(Span));
    }
}
