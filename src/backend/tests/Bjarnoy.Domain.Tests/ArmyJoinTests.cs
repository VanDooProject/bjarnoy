using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>Two of one owner's armies that stand on the same destination join into one (<c>docs/design/combat.md</c> section 3).</summary>
public class ArmyJoinTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Home = new(0, 0);
    private static readonly HexCoord Spot = new(5, 0);

    private static Bjarnoy.Domain.Movement.Movement MovementOf(Army army) => ((ArmyLocation.InTransit)army.Location).Movement;

    private static (Army First, Army Second) TwoMoves(HexCoord firstTo, HexCoord secondTo, TimeSpan secondDepartsAfter, double provisions = 20)
    {
        var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 5)]);
        var settlement = new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = Home,
            Buildings = [new PlacedBuilding(Home, BuildingType.Longhouse, 5)],
            Resources = ResourcePool.Create(
                new ResourceAmounts(1_000_000, 1_000_000, 1_000_000, 1_000_000), production, capacity, T0),
        }.WithGarrison([new UnitStack(UnitType.Axeman, 100), new UnitStack(UnitType.Spearman, 100)]);

        var first = TestArmy.PlanDispatch(
            settlement, [new UnitStack(UnitType.Axeman, 10)], provisions, [], firstTo, T0, Guid.CreateVersion7(), _ => Terrain.Grass);
        var second = TestArmy.PlanDispatch(
            first.Settlement!, [new UnitStack(UnitType.Spearman, 5)], provisions, [], secondTo, T0 + secondDepartsAfter,
            Guid.CreateVersion7(), _ => Terrain.Grass);
        Assert.True(first.Accepted && second.Accepted, $"{first.Rejection} {second.Rejection}");
        return (first.Army!, second.Army!);
    }

    [Fact]
    public void Armies_standing_on_the_same_destination_join_when_the_second_arrives()
    {
        var (first, second) = TwoMoves(Spot, Spot, TimeSpan.FromHours(1));

        var at = Army.JoinInstant(first, second);

        Assert.Equal(MovementOf(second).ArrivesAt, at);
        Assert.True(MovementOf(second).ArrivesAt > MovementOf(first).ArrivesAt);
    }

    [Fact]
    public void Armies_with_different_destinations_do_not_join() =>
        Assert.Null(Army.JoinInstant(TwoMoves(Spot, new HexCoord(5, 1), TimeSpan.Zero).First, TwoMoves(Spot, new HexCoord(5, 1), TimeSpan.Zero).Second));

    [Fact]
    public void An_army_that_has_already_turned_around_before_the_other_arrives_is_not_joined()
    {
        var (standing, second) = TwoMoves(Spot, Spot, TimeSpan.FromHours(1));
        var leaves = MovementOf(standing).ArrivesAt + TimeSpan.FromMinutes(10);
        var first = standing with { Location = new ArmyLocation.InTransit(MovementOf(standing) with { TurnAroundAt = leaves }) };

        Assert.True(MovementOf(first).TurnAroundAt <= MovementOf(second).ArrivesAt);
        Assert.Null(Army.JoinInstant(first, second));
    }

    [Fact]
    public void An_army_only_stands_between_its_arrival_and_its_turn_around()
    {
        var (first, _) = TwoMoves(Spot, Spot, TimeSpan.Zero);
        var movement = MovementOf(first);

        Assert.False(first.StandsAtDestination(movement.ArrivesAt - TimeSpan.FromMinutes(1)));
        Assert.True(first.StandsAtDestination(movement.ArrivesAt));
        Assert.False(first.StandsAtDestination(movement.TurnAroundAt));
    }

    [Fact]
    public void The_army_that_stood_first_keeps_its_movement_and_takes_the_newcomers_units_provisions_and_loot()
    {
        var (first, second) = TwoMoves(Spot, Spot, TimeSpan.FromHours(1));
        first = first with { Loot = new ResourceAmounts(10, 0, 0, 0) };
        second = second with { Loot = new ResourceAmounts(0, 7, 0, 0) };
        var at = Army.JoinInstant(first, second)!.Value;
        var provisions = first.ProvisionsAt(at) + second.ProvisionsAt(at);

        var joined = Army.JoinStanding(first, second, at);

        Assert.Equal(first.Id, joined.Id);
        Assert.Equal(10, joined.Stacks.Single(s => s.Type == UnitType.Axeman).Count);
        Assert.Equal(5, joined.Stacks.Single(s => s.Type == UnitType.Spearman).Count);
        Assert.Equal(new ResourceAmounts(10, 7, 0, 0), joined.Loot);
        Assert.Equal(provisions, joined.ProvisionsAt(at), precision: 6);
        Assert.Equal(first.HomeSpot, joined.HomeSpot);
        Assert.Equal(first.Mission, joined.Mission);
        Assert.Equal(MovementOf(first).TurnAroundAt, MovementOf(joined).TurnAroundAt);
        Assert.Equal(MovementOf(first).ReturnPath, MovementOf(joined).ReturnPath);
    }
}
