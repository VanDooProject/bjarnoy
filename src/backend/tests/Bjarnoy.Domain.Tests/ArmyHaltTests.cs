using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using MovementLeg = Bjarnoy.Domain.Movement.Movement;
using static Bjarnoy.Domain.Tests.ArmyFieldRetreatTests;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// <see cref="Army.Halt"/> (<c>docs/design/troop-movement-range.md</c> §3a): an army on the move walks on to the next hex centre and
/// stands there like an army that has reached its destination.
/// </summary>
public sealed class ArmyHaltTests
{
    private static DateTimeOffset MidEdge(MovementLeg leg, int index) =>
        leg.DepartedAt + TimeSpan.FromHours((leg.EdgeHours[index] + leg.CumulativeHours[index]) / 2);

    private static (double Q, double R) Marker(MovementLeg leg, DateTimeOffset now)
    {
        var i = leg.CentreIndexAt(now);
        if (i >= leg.Path.Count - 1)
        {
            return (leg.Path[^1].Q, leg.Path[^1].R);
        }

        var t = Math.Clamp(((now - leg.DepartedAt).TotalHours - leg.CumulativeHours[i]) / (leg.CumulativeHours[i + 1] - leg.CumulativeHours[i]), 0, 1);
        return (
            leg.Path[i].Q + ((leg.Path[i + 1].Q - leg.Path[i].Q) * t),
            leg.Path[i].R + ((leg.Path[i + 1].R - leg.Path[i].R) * t));
    }

    private static void AssertSameMarker((double Q, double R) expected, (double Q, double R) actual)
    {
        Assert.Equal(expected.Q, actual.Q, 6);
        Assert.Equal(expected.R, actual.R, 6);
    }

    [Fact]
    public void An_outbound_army_walks_on_to_the_next_centre_and_stands_there()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3);

        var halted = army.Halt(now, Home, Strip)!;
        var standing = MovementOf(halted);

        Assert.False(standing.IsReturning);
        Assert.Equal(leg.Path[3], standing.Path[^1]);
        Assert.Equal(leg.Path[2], standing.Path[0]);
        Assert.Equal(leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[3]), standing.ArrivesAt);
        // It stands on the destination of its new leg: the way home runs from the halt hex.
        Assert.Equal(leg.Path[3], standing.ReturnPath[0]);
        Assert.Equal(Home, standing.ReturnPath[^1]);
        Assert.True(standing.TurnAroundAt >= standing.ArrivesAt);
    }

    [Fact]
    public void Halting_does_not_move_the_marker()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3);
        var standing = MovementOf(army.Halt(now, Home, Strip)!);

        for (var minutes = 0; minutes <= 20; minutes++)
        {
            var at = now.AddMinutes(minutes);
            if (at > standing.ArrivesAt)
            {
                break;
            }

            AssertSameMarker(Marker(leg, at), Marker(standing, at));
        }
    }

    [Fact]
    public void The_turn_around_is_recomputed_from_the_food_left_at_the_halt_hex()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3);

        var halted = army.Halt(now, Home, Strip)!;
        var standing = MovementOf(halted);

        var upkeep = army.TotalUpkeepPerHour;
        var provisionsAtHalt = army.ProvisionsAt(standing.ArrivesAt);
        var expected = standing.ArrivesAt + TimeSpan.FromHours(Math.Max(0, (provisionsAtHalt - (standing.ReturnCumulativeHours[^1] * upkeep)) / upkeep));
        Assert.Equal(expected, standing.TurnAroundAt);
        Assert.NotEqual(leg.TurnAroundAt, standing.TurnAroundAt);
        Assert.Equal(army.ProvisionsAt(now), halted.ProvisionsAt(now), 6);
        Assert.Equal(provisionsAtHalt, halted.ProvisionsAt(standing.ArrivesAt), 6);
    }

    [Fact]
    public void A_halted_army_turns_home_on_its_own_when_its_food_only_covers_the_way_back()
    {
        var halted = Marching(provisions: 400).Halt(MidEdge(MovementOf(Marching(provisions: 400)), 3), Home, Strip)!;
        var standing = MovementOf(halted);

        var settled = halted.SettleTo(standing.TurnAroundAt.AddMinutes(1)).Army;

        Assert.True(MovementOf(settled).IsReturning);
    }

    [Fact]
    public void An_army_on_a_centre_halts_there_at_once()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[2]);

        var standing = MovementOf(army.Halt(now, Home, Strip)!);

        Assert.Equal(now, standing.DepartedAt);
        Assert.Equal([leg.Path[2]], standing.Path);
        Assert.Equal(now, standing.ArrivesAt);
    }

    [Theory]
    [InlineData(ArmyMission.Attack)]
    [InlineData(ArmyMission.Raid)]
    [InlineData(ArmyMission.Hunt)]
    [InlineData(ArmyMission.Support)]
    [InlineData(ArmyMission.Found)]
    public void A_halted_march_loses_its_target(ArmyMission mission)
    {
        var army = Marching(provisions: 400) with
        {
            Mission = mission,
            TargetSettlementId = Guid.NewGuid(),
            TargetBuildingCoord = new HexCoord(8, 1),
            TargetCampCoord = new HexCoord(8, 2),
        };

        var halted = army.Halt(MidEdge(MovementOf(army), 3), Home, Strip)!;

        Assert.Equal(ArmyMission.Move, halted.Mission);
        Assert.Null(halted.TargetSettlementId);
        Assert.Null(halted.TargetBuildingCoord);
        Assert.Null(halted.TargetCampCoord);
    }

    [Fact]
    public void An_army_on_its_way_home_can_be_halted()
    {
        var army = Marching(provisions: 400);
        var turned = army.SettleTo(MovementOf(army).TurnAroundAt.AddMinutes(1)).Army;
        var back = MovementOf(turned);
        Assert.True(back.IsReturning);
        var now = MidEdge(back, 2);

        var halted = turned.Halt(now, Home, Strip)!;
        var standing = MovementOf(halted);

        Assert.False(standing.IsReturning);
        Assert.Equal(back.Path[2], standing.Path[^1]);
        Assert.Equal(Home, standing.ReturnPath[^1]);
        AssertSameMarker(Marker(back, now), Marker(standing, now));
    }

    [Fact]
    public void Halting_a_fleeing_army_ends_its_protection()
    {
        var battleAt = T0.AddHours(6);
        var fleeing = Marching(provisions: 400).ForceFieldRetreat(battleAt, new HexCoord(4, 0), Home, Strip);
        var back = MovementOf(fleeing);
        Assert.True(back.IsFleeing);
        var now = MidEdge(back, 2);

        var halted = fleeing.Halt(now, Home, Strip)!;
        var standing = MovementOf(halted);

        Assert.Null(standing.FieldBattleImmuneUntil);
        Assert.False(standing.IsFleeing);
        Assert.False(standing.IsFieldBattleImmuneAt(now));
        Assert.Equal(back.Path[2], standing.Path[^1]);
    }

    [Fact]
    public void An_army_that_stands_on_its_destination_has_nothing_to_halt()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);

        Assert.Null(army.Halt(leg.ArrivesAt, Home, Strip));
        Assert.Null(army.Halt(leg.ArrivesAt.AddMinutes(10), Home, Strip));
    }

    [Fact]
    public void A_halted_army_stands_and_cannot_be_halted_again()
    {
        var army = Marching(provisions: 400);
        var halted = army.Halt(MidEdge(MovementOf(army), 3), Home, Strip)!;
        var arrived = MovementOf(halted).ArrivesAt;

        Assert.Null(halted.Halt(arrived.AddMinutes(1), Home, Strip));
    }

    [Fact]
    public void A_halted_army_takes_a_field_order_and_can_be_recalled()
    {
        var army = Marching(provisions: 400);
        var halted = army.Halt(MidEdge(MovementOf(army), 3), Home, Strip)!;
        var standing = MovementOf(halted);
        var later = standing.ArrivesAt.AddMinutes(5);

        var order = Army.PlanFieldOrder(halted, [], new HexCoord(6, 1), Home, later, Strip, isPremium: false);
        Assert.True(order.Accepted, order.Rejection.ToString());
        Assert.Equal(standing.Path[^1], MovementOf(order.Army!).Path[0]);

        var recalled = halted.Recall(later, Home, Strip);
        Assert.NotNull(recalled);
    }

    [Fact]
    public void A_stranded_army_has_nothing_to_halt()
    {
        var stranded = Marching(provisions: 400).Strand(T0.AddHours(2), new HexCoord(2, 0));

        Assert.Null(stranded.Halt(T0.AddHours(3), Home, Strip));
    }

    [Fact]
    public void A_guest_and_an_army_at_home_have_nothing_to_halt()
    {
        var army = Marching(provisions: 400);

        Assert.Null((army with { Location = new ArmyLocation.Supporting(Guid.NewGuid(), new HexCoord(4, 0), T0) }).Halt(T0.AddHours(3), Home, Strip));
        Assert.Null((army with { Location = new ArmyLocation.AtHome() }).Halt(T0.AddHours(3), Home, Strip));
    }

    [Fact]
    public void An_army_with_no_route_home_from_the_halt_hex_is_stranded_there()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3);
        var unreachableHome = new HexCoord(20, 20);

        var halted = army.Halt(now, unreachableHome, Strip)!;
        var stranded = MovementOf(halted);

        Assert.True(stranded.IsStranded);
        Assert.True(halted.CannotGetHome);
        Assert.Equal(leg.Path[3], stranded.Path[^1]);
        AssertSameMarker(Marker(leg, now), Marker(stranded, now));
        Assert.Equal(army.ProvisionsAt(now), halted.ProvisionsAt(now), 6);
        Assert.NotNull(halted.StarvesAt);
        Assert.Equal(halted.StarvesAt, stranded.TurnAroundAt);
        Assert.Equal(ArmyMission.Move, halted.Mission);
    }

    [Fact]
    public void An_army_without_a_home_is_stranded_on_the_halt_hex()
    {
        var army = Marching(provisions: 400) with { SettlementId = null };
        var leg = MovementOf(army);

        var halted = army.Halt(MidEdge(leg, 3), null, Strip)!;

        Assert.True(MovementOf(halted).IsStranded);
        Assert.Equal(leg.Path[3], MovementOf(halted).Path[^1]);
    }

    [Fact]
    public void A_halted_fleeing_army_that_cannot_get_home_loses_its_protection_too()
    {
        var fleeing = Marching(provisions: 400).ForceFieldRetreat(T0.AddHours(6), new HexCoord(4, 0), Home, Strip);
        var back = MovementOf(fleeing);

        var halted = fleeing.Halt(MidEdge(back, 2), new HexCoord(20, 20), Strip)!;

        Assert.True(MovementOf(halted).IsStranded);
        Assert.Null(MovementOf(halted).FieldBattleImmuneUntil);
    }

    [Fact]
    public void A_gathering_group_that_has_not_left_its_spot_stays_home()
    {
        var gatheringId = Guid.NewGuid();
        var group = Marching(provisions: 400) with
        {
            Location = new ArmyLocation.InTransit(Bjarnoy.Domain.Movement.Movement.Create(
                T0, [Home], [0], [0], [Home], [0], [0], 400, UnitCatalogue.Get(UnitType.Spearman).UpkeepPerHour * 10)),
        };
        group = group.JoinGathering(gatheringId, T0.AddHours(5));

        var halted = group.Halt(T0.AddHours(1), Home, Strip)!;

        Assert.Null(halted.GatheringId);
        Assert.Null(halted.GatherDepartAt);
        var home = MovementOf(halted);
        Assert.True(home.IsReturning);
        Assert.Equal([Home], home.Path);
        Assert.Equal(home.DepartedAt, home.ArrivesAt);
    }

    [Fact]
    public void A_gathering_group_on_its_way_to_the_meeting_halts_and_leaves_the_gathering()
    {
        var army = Marching(provisions: 400).JoinGathering(Guid.NewGuid(), T0.AddHours(30));

        var halted = army.Halt(MidEdge(MovementOf(army), 3), Home, Strip)!;

        Assert.Null(halted.GatheringId);
        Assert.Null(halted.GatherDepartAt);
        Assert.False(MovementOf(halted).IsReturning);
    }
}
