using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using static Bjarnoy.Domain.Tests.ArmyFieldRetreatTests;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// A fleet under way when the wasted islands rise (<see cref="Army.LeaveRisenLand"/>, <c>docs/design/endgame.md</c> "Movement"). The scene is open
/// sea with a block of risen land (q 4..6, r -3..3) between <see cref="ArmyFieldRetreatTests.Home"/> (0,0) and the target (10,0); the fleet was
/// planned over the sea as it was before the reveal.
/// </summary>
public sealed class FleetRisenLandTests
{
    private static readonly HexCoord Target = new(10, 0);

    private static bool Risen(HexCoord c) => c.Q is >= 4 and <= 6 && c.R is >= -3 and <= 3;

    /// <summary>The world after the reveal: the block is land.</summary>
    private static Terrain After(HexCoord c) => Risen(c) ? Terrain.Grass : Terrain.Sea;

    private static Terrain Before(HexCoord _) => Terrain.Sea;

    private static Army Fleet(HexCoord target, double provisions = 200)
    {
        var speed = UnitCatalogue.Get(UnitType.Karve).Speed;
        var path = HexPathfinder.FindPath(Home, target, Before, isLandUnit: false)!;
        var hours = HexPathfinder.CumulativeHours(path, Before, speed, isLandUnit: false);
        var edges = HexPathfinder.EdgeHours(path, Before, speed, isLandUnit: false);
        var upkeep = UnitCatalogue.Get(UnitType.Karve).UpkeepPerHour * 5;
        var movement = Bjarnoy.Domain.Movement.Movement.Create(T0, path, hours, edges, path.Reverse().ToList(), hours, edges, provisions, upkeep);
        return new Army
        {
            Id = Guid.CreateVersion7(),
            SettlementId = Guid.CreateVersion7(),
            HomeSpot = Home,
            Stacks = [new UnitStack(UnitType.Karve, 5)],
            Location = new ArmyLocation.InTransit(movement),
            Provisions = provisions,
            Mission = ArmyMission.Move,
        };
    }

    private static DateTimeOffset AtHex(Bjarnoy.Domain.Movement.Movement movement, HexCoord hex) =>
        movement.DepartedAt + TimeSpan.FromHours(movement.EdgeHours[movement.Path.ToList().IndexOf(hex)]);

    [Fact]
    public void An_outbound_fleet_whose_route_crosses_the_new_land_sails_round_it_and_keeps_its_target()
    {
        var targetSettlement = Guid.CreateVersion7();
        var fleet = Fleet(Target) with { Mission = ArmyMission.Attack, TargetSettlementId = targetSettlement };
        var old = MovementOf(fleet);
        Assert.Contains(old.Path, Risen);
        var at = AtHex(old, new HexCoord(2, 0));

        var result = fleet.LeaveRisenLand(at, Home, After, Risen);

        Assert.Null(result.StuckAt);
        var movement = MovementOf(result.Army);
        Assert.Equal(new HexCoord(2, 0), movement.Path[0]);
        Assert.Equal(Target, movement.Path[^1]);
        Assert.DoesNotContain(movement.Path, Risen);
        Assert.DoesNotContain(movement.ReturnPath, Risen);
        Assert.Equal(Home, movement.ReturnPath[^1]);
        Assert.False(movement.IsReturning);
        Assert.Equal(at, movement.RoutePlannedAt);
        Assert.Equal(ArmyMission.Attack, result.Army.Mission);
        Assert.Equal(targetSettlement, result.Army.TargetSettlementId);
    }

    [Fact]
    public void A_fleet_standing_on_the_new_land_is_moved_to_the_nearest_sea_hex_with_the_lowest_q_then_r_on_a_tie()
    {
        var fleet = Fleet(Target);
        var old = MovementOf(fleet);
        var inside = new HexCoord(4, 0);
        Assert.Contains(inside, old.Path);

        var result = fleet.LeaveRisenLand(AtHex(old, inside), Home, After, Risen);

        // Ring 1 around (4,0) holds the sea hexes (3,0) and (3,1): the same q, so the lower r.
        var movement = MovementOf(result.Army);
        Assert.Equal(new HexCoord(3, 0), movement.Path[0]);
        Assert.DoesNotContain(movement.Path, Risen);
        Assert.Equal(Target, movement.Path[^1]);
        Assert.Null(result.StuckAt);
    }

    [Fact]
    public void The_nearest_sea_is_the_first_ring_that_has_one()
    {
        var fleet = Fleet(Target);
        var old = MovementOf(fleet);
        var inside = new HexCoord(5, 0);
        Assert.Contains(inside, old.Path);

        var result = fleet.LeaveRisenLand(AtHex(old, inside), Home, After, Risen);

        // Ring 1 around (5,0) is all land; ring 2 has sea on both sides (q 3 and q 7): the lowest q wins.
        Assert.Equal(new HexCoord(3, 0), MovementOf(result.Army).Path[0]);
    }

    [Fact]
    public void A_fleet_whose_target_rose_drops_it_and_stands_where_it_is_until_its_food_sends_it_home()
    {
        var target = new HexCoord(5, 0);
        var fleet = Fleet(target, provisions: 100) with { Mission = ArmyMission.Attack, TargetSettlementId = Guid.CreateVersion7() };
        var old = MovementOf(fleet);
        var at = AtHex(old, new HexCoord(2, 0));

        var result = fleet.LeaveRisenLand(at, Home, After, Risen);

        Assert.Equal(new HexCoord(2, 0), result.StuckAt);
        Assert.Equal(ArmyMission.Move, result.Army.Mission);
        Assert.Null(result.Army.TargetSettlementId);
        var standing = MovementOf(result.Army);
        Assert.Equal([new HexCoord(2, 0)], standing.Path);
        Assert.False(standing.IsStranded);
        Assert.Equal(Home, standing.ReturnPath[^1]);
        Assert.DoesNotContain(standing.ReturnPath, Risen);
        Assert.True(standing.TurnAroundAt > at);

        var later = result.Army.SettleTo(standing.TurnAroundAt.AddMinutes(1));
        Assert.True(MovementOf(later.Army).IsReturning);
    }

    [Fact]
    public void A_returning_fleet_whose_way_home_crosses_the_new_land_takes_a_new_way_home()
    {
        var recalled = Fleet(Target).Recall(T0.AddHours(1), Home, Before)!;
        var old = MovementOf(recalled);
        Assert.True(old.IsReturning);
        Assert.Contains(old.Path, Risen);
        var at = AtHex(old, new HexCoord(8, 0));

        var result = recalled.LeaveRisenLand(at, Home, After, Risen);

        Assert.Null(result.StuckAt);
        var movement = MovementOf(result.Army);
        Assert.True(movement.IsReturning);
        Assert.Equal(new HexCoord(8, 0), movement.Path[0]);
        Assert.Equal(Home, movement.Path[^1]);
        Assert.DoesNotContain(movement.Path, Risen);
        Assert.Equal(at, movement.RoutePlannedAt);
    }

    [Fact]
    public void A_fleet_with_no_way_home_is_stranded_where_it_is()
    {
        var walledIn = new HashSet<HexCoord>(Home.Neighbours());
        Terrain Enclosed(HexCoord c) => walledIn.Contains(c) ? Terrain.Grass : Terrain.Sea;
        var recalled = Fleet(Target).Recall(T0.AddHours(1), Home, Before)!;
        var old = MovementOf(recalled);
        var at = AtHex(old, new HexCoord(4, 0));

        var result = recalled.LeaveRisenLand(at, Home, Enclosed, walledIn.Contains);

        Assert.Equal(new HexCoord(4, 0), result.StuckAt);
        var movement = MovementOf(result.Army);
        Assert.True(movement.IsStranded);
        Assert.Equal([new HexCoord(4, 0)], movement.Path);
        Assert.True(result.Army.CannotGetHome);
        Assert.NotNull(result.Army.StarvesAt);
    }

    [Fact]
    public void A_fleet_whose_remaining_route_does_not_touch_the_new_land_is_left_alone()
    {
        var recalled = Fleet(Target).Recall(T0.AddHours(1), Home, Before)!;
        var old = MovementOf(recalled);
        var at = AtHex(old, new HexCoord(2, 0));

        // The land is behind it now.
        var result = recalled.LeaveRisenLand(at, Home, After, Risen);

        Assert.Same(recalled, result.Army);
        Assert.Null(result.StuckAt);
    }

    [Fact]
    public void A_fleet_far_from_the_new_land_is_left_alone()
    {
        var fleet = Fleet(Target);

        var result = fleet.LeaveRisenLand(T0.AddMinutes(10), Home, Before, c => c.Q >= 40);

        Assert.Same(fleet, result.Army);
        Assert.Null(result.StuckAt);
    }

    [Fact]
    public void A_land_army_is_never_moved()
    {
        var army = Marching(provisions: 400);

        var result = army.LeaveRisenLand(T0.AddHours(1), Home, Strip, _ => true);

        Assert.Same(army, result.Army);
        Assert.Null(result.StuckAt);
    }

    [Fact]
    public void A_fleet_standing_on_its_destination_keeps_its_leg_and_gets_a_new_way_home_at_its_turn_around()
    {
        var fleet = Fleet(Target);
        var old = MovementOf(fleet);
        var at = old.ArrivesAt.AddHours(1);
        Assert.True(at < old.TurnAroundAt);
        Assert.Contains(old.ReturnPath, Risen);

        // Standing there is not in the land's way: nothing happens at the reveal, the way home counts from the turn-around.
        Assert.Equal(old.TurnAroundAt, old.RisenLandEncounterAt(at, Risen));
        var untouched = fleet.LeaveRisenLand(at, Home, After, Risen);
        Assert.Same(fleet, untouched.Army);

        var turned = fleet.SettleTo(old.TurnAroundAt).Army;
        var result = turned.LeaveRisenLand(old.TurnAroundAt, Home, After, Risen);
        Assert.Null(result.StuckAt);
        var movement = MovementOf(result.Army);
        Assert.True(movement.IsReturning);
        Assert.Equal(old.TurnAroundAt, movement.DepartedAt);
        Assert.Equal(Target, movement.Path[0]);
        Assert.Equal(Home, movement.Path[^1]);
        Assert.DoesNotContain(movement.Path, Risen);
    }

    [Fact]
    public void The_encounter_instant_is_the_reveal_while_the_active_leg_is_touched_and_the_turn_around_for_the_way_home_alone()
    {
        var old = MovementOf(Fleet(Target));
        var early = AtHex(old, new HexCoord(2, 0));

        Assert.Equal(early, old.RisenLandEncounterAt(early, Risen));
        Assert.Equal(old.TurnAroundAt, old.RisenLandEncounterAt(old.ArrivesAt, h => h == Home));
        var afterTurn = old.TurnAroundAt.AddMinutes(5);
        Assert.Equal(afterTurn, old.RisenLandEncounterAt(afterTurn, Risen));
        Assert.Null(old.RisenLandEncounterAt(early, h => h.Q >= 40));

        var returning = MovementOf(Fleet(Target).Recall(T0.AddHours(1), Home, Before)!);
        Assert.Null(returning.RisenLandEncounterAt(AtHex(returning, new HexCoord(2, 0)), Risen));
    }

    [Fact]
    public void An_outbound_fleet_that_turns_home_because_its_food_does_not_cover_the_detour_gets_a_report_hex()
    {
        var fleet = Fleet(Target, provisions: 19);
        var old = MovementOf(fleet);
        var at = AtHex(old, new HexCoord(2, 0));

        var result = fleet.LeaveRisenLand(at, Home, After, Risen);

        Assert.Equal(new HexCoord(2, 0), result.StuckAt);
        var movement = MovementOf(result.Army);
        Assert.True(movement.IsReturning);
        Assert.Equal(Home, movement.Path[^1]);
    }

    [Fact]
    public void An_outbound_fleet_with_no_way_on_and_no_way_home_is_stranded_where_it_is_with_its_target_dropped()
    {
        var walledIn = new HashSet<HexCoord>(Home.Neighbours());
        Terrain Enclosed(HexCoord c) => walledIn.Contains(c) ? Terrain.Grass : Terrain.Sea;
        var target = new HexCoord(5, 0);
        var fleet = Fleet(target) with { Mission = ArmyMission.Attack, TargetSettlementId = Guid.CreateVersion7() };
        var at = AtHex(MovementOf(fleet), new HexCoord(2, 0));

        var result = fleet.LeaveRisenLand(at, Home, Enclosed, h => h == target);

        Assert.Equal(new HexCoord(2, 0), result.StuckAt);
        Assert.True(MovementOf(result.Army).IsStranded);
        Assert.Equal(ArmyMission.Move, result.Army.Mission);
        Assert.Null(result.Army.TargetSettlementId);
    }
}
