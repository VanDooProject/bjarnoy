using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using static Bjarnoy.Domain.Tests.ArmyFieldRetreatTests;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// <see cref="ArmyDue.NextAt"/> against the functions the settle itself asks: one tick before the predicted instant nothing has happened,
/// at it something has. The integration tests then settle through <c>ArmyService</c> at the same instants.
/// </summary>
public sealed class ArmyDueTests
{
    private static readonly ArmyDueInputs None = new();

    private static Bjarnoy.Domain.Movement.Movement MovementOfArmy(Army army) => MovementOf(army);

    [Fact]
    public void An_outbound_move_turns_around_at_its_turn_around_instant_and_not_when_it_arrives()
    {
        var army = Marching(200);
        var movement = MovementOfArmy(army);
        Assert.True(movement.ArrivesAt < movement.TurnAroundAt);

        var next = ArmyDue.NextAt(army, None);

        Assert.Equal(new ArmyDueAt(movement.TurnAroundAt, ArmyDueKinds.Turn), next);
        Assert.False(army.SettleTo(next!.Value.At.AddTicks(-1)).Changed);
        Assert.True(army.SettleTo(next.Value.At).Changed);
    }

    [Fact]
    public void A_returning_army_folds_home_at_the_end_of_its_way_back()
    {
        var turned = Marching(200).SettleTo(MovementOfArmy(Marching(200)).TurnAroundAt).Army;
        Assert.True(MovementOfArmy(turned).IsReturning);

        var next = ArmyDue.NextAt(turned, None);

        Assert.Equal(new ArmyDueAt(MovementOfArmy(turned).ArrivesAt, ArmyDueKinds.Fold), next);
        Assert.False(turned.SettleTo(next!.Value.At.AddTicks(-1)).Changed);
        var home = turned.SettleTo(next.Value.At);
        Assert.True(home.ArrivedHome);
    }

    [Fact]
    public void A_stranded_army_starves_when_its_food_runs_out()
    {
        var army = Marching(200).Strand(T0.AddHours(6), new HexCoord(4, 0));

        var next = ArmyDue.NextAt(army, None);

        Assert.Equal(new ArmyDueAt(army.StarvesAt!.Value, ArmyDueKinds.Starve), next);
        Assert.False(army.SettleTo(next!.Value.At.AddTicks(-1)).Changed);
        Assert.True(army.SettleTo(next.Value.At).Starved);
    }

    [Fact]
    public void An_army_without_a_home_stops_at_the_end_of_its_leg()
    {
        var army = Marching(200) with { SettlementId = null };
        var arrives = MovementOfArmy(army).ArrivesAt;

        var next = ArmyDue.NextAt(army, None);

        Assert.Equal(new ArmyDueAt(arrives, ArmyDueKinds.Arrive), next);
        Assert.False(army.SettleTo(arrives.AddTicks(-1)).Changed);
        Assert.True(army.SettleTo(arrives).Changed);
    }

    [Fact]
    public void An_army_without_a_home_whose_food_ends_on_the_way_starves_there()
    {
        var army = Marching(0.5) with { SettlementId = null };
        var starves = army.StarvesAt!.Value;
        Assert.True(starves < MovementOfArmy(army).ArrivesAt);

        var next = ArmyDue.NextAt(army, None);

        Assert.Equal(new ArmyDueAt(starves, ArmyDueKinds.Starve), next);
        Assert.False(army.SettleTo(starves.AddTicks(-1)).Changed);
        Assert.True(army.SettleTo(starves).Starved);
    }

    [Theory]
    [InlineData(ArmyMission.Attack, ArmyDueKinds.Battle)]
    [InlineData(ArmyMission.Raid, ArmyDueKinds.Battle)]
    [InlineData(ArmyMission.Hunt, ArmyDueKinds.Hunt)]
    [InlineData(ArmyMission.Found, ArmyDueKinds.Found)]
    [InlineData(ArmyMission.Support, ArmyDueKinds.Support)]
    public void A_mission_army_is_due_when_it_arrives(ArmyMission mission, string kind)
    {
        var army = Marching(200) with { Mission = mission };

        Assert.Equal(new ArmyDueAt(MovementOfArmy(army).ArrivesAt, kind), ArmyDue.NextAt(army, None));
    }

    [Fact]
    public void A_support_army_becomes_a_guest_at_its_due_instant_and_not_a_tick_before()
    {
        var host = Guid.CreateVersion7();
        var army = Marching(200) with
        {
            Mission = ArmyMission.Support,
            TargetSettlementId = host,
            TargetBuildingCoord = Far,
        };
        var at = ArmyDue.NextAt(army, None)!.Value.At;

        Assert.IsType<ArmyLocation.InTransit>(army.Location);
        Assert.IsType<ArmyLocation.Supporting>(Army.SettleSupportArrival(army, at).Army.Location);
        Assert.True(MovementOfArmy(army).ArrivesAt - at == TimeSpan.Zero);
        Assert.True(at.AddTicks(-1) < MovementOfArmy(army).ArrivesAt);
    }

    [Fact]
    public void The_camp_builders_are_due_when_the_camp_is_built()
    {
        var army = Marching(2000) with { Mission = ArmyMission.SetUpCamp };
        var movement = MovementOfArmy(army);
        var built = movement.ArrivesAt + BeachCamp.ScaledBuildDuration(2.0);
        Assert.True(built < movement.TurnAroundAt);

        Assert.Equal(new ArmyDueAt(built, ArmyDueKinds.Camp), ArmyDue.NextAt(army, new ArmyDueInputs { SpeedFactor = 2.0 }));
    }

    [Fact]
    public void A_group_of_a_gathering_has_nothing_due_of_its_own()
    {
        var army = Marching(200) with { GatheringId = Guid.CreateVersion7(), GatherDepartAt = T0.AddHours(30) };

        Assert.Null(ArmyDue.OwnAt(army, 1.0));
    }

    [Fact]
    public void An_army_at_home_has_nothing_due()
    {
        Assert.Null(ArmyDue.NextAt(Marching(200) with { Location = new ArmyLocation.AtHome() }, None));
    }

    [Fact]
    public void Two_armies_of_one_owner_standing_on_one_destination_are_due_when_the_second_arrives()
    {
        var first = Marching(2000);
        var second = Marching(2000);
        var movement = MovementOfArmy(first);

        var next = ArmyDue.NextAt(first, new ArmyDueInputs { Siblings = [second] });

        Assert.Equal(new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Join), next);
        Assert.Equal(next!.Value.At, Army.JoinInstant(first, second));
    }

    [Fact]
    public void A_fleet_reaching_a_dock_is_due_on_arrival_and_one_reaching_open_sea_is_not()
    {
        var fleet = Marching(200) with { Stacks = [new UnitStack(UnitType.Karve, 5)] };
        var arrives = MovementOfArmy(fleet).ArrivesAt;

        Assert.Equal(new ArmyDueAt(arrives, ArmyDueKinds.Arrive), ArmyDue.NextAt(fleet, new ArmyDueInputs { IsDock = hex => hex == Far }));
        Assert.Equal(ArmyDueKinds.Turn, ArmyDue.NextAt(fleet, new ArmyDueInputs { IsDock = _ => false })!.Value.Kind);
    }

    [Fact]
    public void A_land_army_with_a_home_reaching_an_own_garrison_spot_is_due_on_arrival_and_one_reaching_other_ground_is_not()
    {
        var army = Marching(200);
        Assert.True(army.HasHome);
        var arrives = MovementOfArmy(army).ArrivesAt;

        Assert.Equal(new ArmyDueAt(arrives, ArmyDueKinds.Arrive), ArmyDue.NextAt(army, new ArmyDueInputs { IsOwnSpot = hex => hex == Far }));
        Assert.Equal(ArmyDueKinds.Turn, ArmyDue.NextAt(army, new ArmyDueInputs { IsOwnSpot = _ => false })!.Value.Kind);
        Assert.Equal(ArmyDueKinds.Turn, ArmyDue.NextAt(army, None)!.Value.Kind);
    }

    [Fact]
    public void An_instant_the_settle_already_changed_nothing_at_is_skipped_and_the_next_later_one_comes_back()
    {
        var fleet = Marching(200) with { Stacks = [new UnitStack(UnitType.Karve, 5)] };
        var movement = MovementOfArmy(fleet);
        var inputs = new ArmyDueInputs { IsDock = _ => true };
        Assert.Equal(ArmyDueKinds.Arrive, ArmyDue.NextAt(fleet, inputs)!.Value.Kind);

        var next = ArmyDue.NextAt(fleet, inputs with { NotBefore = movement.ArrivesAt });

        Assert.Equal(new ArmyDueAt(movement.TurnAroundAt, ArmyDueKinds.Turn), next);
        Assert.Null(ArmyDue.NextAt(fleet, inputs with { NotBefore = movement.TurnAroundAt }));
    }

    private static FleetDockSite Site(Guid id, string owner, HexCoord centre, bool working = true, params HexCoord[] docks) =>
        new(id, owner, Guid.NewGuid(), centre, working, docks);

    [Fact]
    public void A_fleet_folds_into_an_own_settlement_by_its_centre_or_a_dock_hex_but_never_into_its_home()
    {
        var home = Site(Guid.NewGuid(), "me", new HexCoord(0, 0), true, new HexCoord(0, 1));
        var own = Site(Guid.NewGuid(), "me", new HexCoord(10, 0), true, new HexCoord(10, 1));

        Assert.Equal(FleetDockOutcome.Fold, FleetDocking.Resolve([home, own], home.SettlementId, new HexCoord(10, 0), "me", _ => true).Outcome);
        var byDock = FleetDocking.Resolve([home, own], home.SettlementId, new HexCoord(10, 1), "me", _ => true);
        Assert.Equal((FleetDockOutcome.Fold, false), (byDock.Outcome, byDock.ByCentre));
        Assert.Equal(FleetDockOutcome.None, FleetDocking.Resolve([home, own], home.SettlementId, new HexCoord(0, 0), "me", _ => true).Outcome);
        Assert.Equal(FleetDockOutcome.None, FleetDocking.Resolve([home, own], home.SettlementId, new HexCoord(10, 5), "me", _ => true).Outcome);
    }

    [Fact]
    public void A_fleet_attacks_only_the_centre_of_a_hostile_settlement_with_a_working_dock()
    {
        var foreign = Site(Guid.NewGuid(), "them", new HexCoord(10, 0), true, new HexCoord(10, 1));
        var noDock = Site(Guid.NewGuid(), "them", new HexCoord(20, 0), false);

        Assert.Equal(FleetDockOutcome.Attack, FleetDocking.Resolve([foreign], null, new HexCoord(10, 0), "me", _ => true).Outcome);
        Assert.Equal(FleetDockOutcome.None, FleetDocking.Resolve([foreign], null, new HexCoord(10, 0), "me", _ => false).Outcome);
        Assert.Equal(FleetDockOutcome.None, FleetDocking.Resolve([foreign], null, new HexCoord(10, 1), "me", _ => true).Outcome);
        Assert.Equal(FleetDockOutcome.None, FleetDocking.Resolve([noDock], null, new HexCoord(20, 0), "me", _ => true).Outcome);
    }

    private static Army Walking(double provisions, HexCoord from, HexCoord to, Guid? owner = null)
    {
        var path = HexPathfinder.FindPath(from, to, Strip, isLandUnit: true)!;
        var speed = UnitCatalogue.Get(UnitType.Spearman).Speed;
        var hours = HexPathfinder.CumulativeHours(path, Strip, speed, isLandUnit: true);
        var edge = HexPathfinder.EdgeHours(path, Strip, speed, isLandUnit: true);
        var upkeep = UnitCatalogue.Get(UnitType.Spearman).UpkeepPerHour * 10;
        var movement = Bjarnoy.Domain.Movement.Movement.Create(T0, path, hours, edge, path.Reverse().ToList(), hours, edge, provisions, upkeep);
        return new Army
        {
            Id = Guid.CreateVersion7(),
            SettlementId = owner ?? Guid.CreateVersion7(),
            HomeSpot = from,
            Stacks = [new UnitStack(UnitType.Spearman, 10)],
            Location = new ArmyLocation.InTransit(movement),
            Provisions = provisions,
            Mission = ArmyMission.Move,
        };
    }

    [Fact]
    public void Two_hostile_armies_walking_towards_each_other_are_due_when_they_meet_on_a_hex()
    {
        var a = Walking(2000, new HexCoord(0, 0), new HexCoord(8, 0));
        var b = Walking(2000, new HexCoord(8, 0), new HexCoord(0, 0));

        var at = ArmyDue.FieldBattleAt(a, b);

        Assert.NotNull(at);
        Assert.Equal(new ArmyDueAt(at.Value, ArmyDueKinds.FieldBattle), ArmyDue.NextAt(a, new ArmyDueInputs { Hostile = [b] }));
        Assert.NotEqual(a.PositionAt(a.HomeSpot, at.Value.AddTicks(-1)), b.PositionAt(b.HomeSpot, at.Value.AddTicks(-1)));
        Assert.Equal(a.PositionAt(a.HomeSpot, at.Value), b.PositionAt(b.HomeSpot, at.Value));
        Assert.Equal(at, ArmyDue.FieldBattleAt(b, a));
    }

    [Fact]
    public void A_meeting_after_one_side_has_starved_is_no_meeting()
    {
        var a = Walking(2000, new HexCoord(0, 0), new HexCoord(8, 0));
        var b = Walking(2000, new HexCoord(8, 0), new HexCoord(0, 0)).Strand(T0.AddHours(1), new HexCoord(7, 0));
        var starvedBefore = b with { Provisions = 0.01 };
        Assert.NotNull(ArmyDue.FieldBattleAt(a, b));

        Assert.Null(ArmyDue.FieldBattleAt(a, starvedBefore.Strand(T0.AddHours(1), new HexCoord(7, 0))));
    }

    [Fact]
    public void A_strong_camp_beside_the_route_ambushes_when_the_army_enters_its_guard_range()
    {
        var army = Walking(2000, new HexCoord(0, 0), new HexCoord(8, 0));
        var camp = new Camp(new HexCoord(6, 0), CampFamilies.Wolfden, 1, TileOrientation.E);
        var candidates = new[] { (camp, CampState.Pristine(camp, T0.AddDays(-10))) };

        var at = ArmyDue.AmbushAt(army, candidates, _ => false);

        Assert.NotNull(at);
        Assert.Equal(new ArmyDueAt(at.Value, ArmyDueKinds.Ambush), ArmyDue.NextAt(army, new ArmyDueInputs { Camps = candidates, InsideRealm = _ => false }));
        Assert.True(army.PositionAt(army.HomeSpot, at.Value.AddTicks(-1)).DistanceTo(camp.Coord) > camp.GuardRange);
        Assert.True(army.PositionAt(army.HomeSpot, at.Value).DistanceTo(camp.Coord) <= camp.GuardRange);
    }

    [Fact]
    public void A_hunt_is_not_ambushed_by_the_camp_it_hunts()
    {
        var camp = new Camp(new HexCoord(6, 0), CampFamilies.Wolfden, 1, TileOrientation.E);
        var army = Walking(2000, new HexCoord(0, 0), new HexCoord(8, 0)) with { Mission = ArmyMission.Hunt, TargetCampCoord = camp.Coord };

        Assert.Null(ArmyDue.AmbushAt(army, [(camp, CampState.Pristine(camp, T0.AddDays(-10)))], _ => false));
    }

    [Fact]
    public void The_wall_encounter_and_the_risen_land_are_candidates_like_every_other_instant()
    {
        var army = Marching(200);
        var wall = T0.AddHours(2);

        Assert.Equal(new ArmyDueAt(wall, ArmyDueKinds.Wall), ArmyDue.NextAt(army, new ArmyDueInputs { WallEncounterAt = wall }));

        var fleet = army with { Stacks = [new UnitStack(UnitType.Karve, 5)] };
        var reveal = T0.AddHours(1);
        var movement = MovementOfArmy(fleet);
        var expected = movement.RisenLandEncounterAt(reveal, hex => hex.Q is >= 3 and <= 4);
        Assert.NotNull(expected);
        Assert.Equal(new ArmyDueAt(expected.Value, ArmyDueKinds.Risen), ArmyDue.NextAt(fleet, new ArmyDueInputs { Risen = (reveal, hex => hex.Q is >= 3 and <= 4) }));
        Assert.Null(ArmyDue.RisenLandAt(army, reveal, hex => hex.Q is >= 3 and <= 4));
    }
}
