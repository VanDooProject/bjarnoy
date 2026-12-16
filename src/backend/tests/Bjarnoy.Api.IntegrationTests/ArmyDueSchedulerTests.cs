using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The army due scheduler (<c>docs/plans/push-channel-phase2.md</c>, 1b): everything that becomes due to an army in the field is settled
/// and published without anybody reading it. Each test plants a world straight into the database (one hex an hour along r = 0), moves
/// the clock to the instant the army is due, runs <see cref="ArmyDueService.ProcessWorldAsync"/> with no player read in between and looks
/// at the database and at what was published; one second before the instant nothing happens, and afterwards the predictor finds nothing
/// that is due and a second pass publishes nothing.
/// </summary>
public sealed class ArmyDueSchedulerTests : ArmyScenarioBase
{
    // ------------------------------------------------------------- arrival at another player's settlement

    [Fact]
    public async Task An_attack_on_another_player_is_fought_and_published_to_both_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var attackerHome = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var target = NewSettlement(plant, Defender, new HexCoord(0, 0));
        target.Garrison.Add(new UnitStackEntity { SettlementId = target.Id, SpotQ = 0, SpotR = 0, UnitType = UnitType.Spearman, Count = 3 });
        var army = NewArmy(attackerHome, Line(-10, 0), [(UnitType.Axeman, 15)], ArmyMission.Attack);
        army.TargetSettlementId = target.Id;
        await PlantAsync([attackerHome, target], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.Equal(1, await WithDbAsync(db => db.BattleReports.CountAsync(r => r.DefenderSettlementId == target.Id, Ct)));
        AssertPublished(plant.WorldId, Defender, PushKind.Reports, PushKind.Settlement);
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_raid_is_fought_and_published_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var attackerHome = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var target = NewSettlement(plant, Defender, new HexCoord(0, 0));
        var army = NewArmy(attackerHome, Line(-10, 0), [(UnitType.Axeman, 15)], ArmyMission.Raid);
        army.TargetSettlementId = target.Id;
        await PlantAsync([attackerHome, target], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.Equal(1, await WithDbAsync(db => db.BattleReports.CountAsync(r => r.DefenderSettlementId == target.Id, Ct)));
        AssertPublished(plant.WorldId, Defender, PushKind.Reports);
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_settlement_destroyed_by_an_attack_is_announced_to_the_world_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var attackerHome = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var target = NewSettlement(plant, Defender, new HexCoord(0, 0));
        var army = NewArmy(attackerHome, Line(-10, 0), [(UnitType.Axeman, 10), (UnitType.Catapult, 10)], ArmyMission.Attack);
        army.TargetSettlementId = target.Id;
        army.TargetBuildingQ = 0;
        army.TargetBuildingR = 0;
        await PlantAsync([attackerHome, target], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.False(await WithDbAsync(db => db.Settlements.AnyAsync(s => s.Id == target.Id, Ct)));
        Assert.Contains(PushKind.WorldSettlements, Factory.Events.BroadcastsIn(plant.WorldId));
        AssertPublished(plant.WorldId, Defender, PushKind.Reports);
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- missions

    [Fact]
    public async Task A_hunt_is_fought_and_published_without_a_read()
    {
        var camp = new CampRecord(0, 0, CampFamilies.Harewarren, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Axeman, 10)], ArmyMission.Hunt, provisions: 400);
        army.TargetCampQ = 0;
        army.TargetCampR = 0;
        await PlantAsync([home], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
        Assert.Equal(1, await WithDbAsync(db => db.CampStates.CountAsync(s => s.WorldId == plant.WorldId && s.Q == 0 && s.R == 0, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_strong_camp_ambushes_a_marching_army_and_tells_its_owner_without_a_read()
    {
        var camp = new CampRecord(0, 2, CampFamilies.Wolfden, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 10), [(UnitType.Spearman, 5)]);
        await PlantAsync([home], army);

        // The wolf den guards three hexes: the army enters its range at q = -1, nine hours out.
        await ReachAsync(plant.WorldId, army.DepartedAt + TimeSpan.FromHours(9));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        // Whatever the fight came to, the report is what reaches the owner.
        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task An_ambush_the_army_wins_with_only_stack_losses_still_tells_its_owner_about_its_armies()
    {
        var camp = new CampRecord(0, 2, CampFamilies.Wolfden, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 10), [(UnitType.Axeman, 12)]);
        await PlantAsync([home], army);

        await ReachAsync(plant.WorldId, army.DepartedAt + TimeSpan.FromHours(9));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        // The army won and carries on with fewer men: its row is as it was, only its stacks changed.
        var survivors = await WithDbAsync(db => db.ArmyUnitStacks.AsNoTracking().Where(s => s.ArmyId == army.Id).SumAsync(s => s.Count, Ct));
        Assert.InRange(survivors, 1, 11);
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_founding_convoy_founds_its_settlement_on_arrival_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Defender, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 10), [(UnitType.Settler, 5)], ArmyMission.Found);
        await PlantAsync([home], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.True(await WithDbAsync(db => db.Settlements.AnyAsync(s => s.WorldId == plant.WorldId && s.CentreQ == 10 && s.CentreR == 0, Ct)));
        Assert.False(await WithDbAsync(db => db.Armies.AnyAsync(a => a.Id == army.Id, Ct)));
        AssertPublished(plant.WorldId, Defender, PushKind.Armies);
        Assert.Contains(PushKind.WorldSettlements, Factory.Events.BroadcastsIn(plant.WorldId));
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task Camp_builders_are_settled_when_the_build_time_is_over_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.CampBuilder, 2)], ArmyMission.SetUpCamp);
        army.LootWood = 200;
        army.LootStone = 100;
        await PlantAsync([home], army);

        // Arrival alone is nothing: the camp is up ten minutes later. (The site is no shore, so the builders are sent home instead.)
        await ReachAsync(plant.WorldId, ArrivesAt(army) + BeachCamp.ScaledBuildDuration(1.0));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.True(await WithDbAsync(async db => (await db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct)).IsReturning));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_support_army_becomes_a_guest_on_arrival_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Defender, new HexCoord(-10, 0));
        var host = NewSettlement(plant, Marcher, new HexCoord(0, 0)); // another player's: an own settlement is folded into, see below
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Spearman, 5)], ArmyMission.Support);
        army.TargetSettlementId = host.Id;
        army.TargetBuildingQ = 0;
        army.TargetBuildingR = 0;
        await PlantAsync([home, host], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.True(await WithDbAsync(async db => (await db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct)).IsSupporting));
        AssertPublished(plant.WorldId, Defender, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_move_onto_a_garrison_spot_of_an_own_settlement_folds_in_on_arrival_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var own = NewSettlement(plant, Marcher, new HexCoord(0, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Spearman, 5)]);
        await PlantAsync([home, own], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.False(await WithDbAsync(db => db.Armies.AnyAsync(a => a.Id == army.Id, Ct)));
        Assert.Equal(5, await WithDbAsync(db => db.UnitStacks.Where(s => s.SettlementId == own.Id && s.UnitType == UnitType.Spearman).SumAsync(s => s.Count, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies, PushKind.Settlement);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- turn-around, return, starvation

    [Fact]
    public async Task An_army_turns_around_and_later_folds_home_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Spearman, 5)], standHours: 5);
        await PlantAsync([home], army);

        // Arrived, it stands for five hours; arriving alone changes nothing.
        await ReachAsync(plant.WorldId, ArrivesAt(army) + TimeSpan.FromHours(5));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);
        Assert.True(await WithDbAsync(async db => (await db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct)).IsReturning));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);

        // Ten hours back, it folds into the garrison.
        await ReachAsync(plant.WorldId, ArrivesAt(army) + TimeSpan.FromHours(15));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);
        Assert.False(await WithDbAsync(db => db.Armies.AnyAsync(a => a.Id == army.Id, Ct)));
        Assert.Equal(5, await WithDbAsync(db => db.UnitStacks.Where(s => s.SettlementId == home.Id && s.UnitType == UnitType.Spearman).SumAsync(s => s.Count, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies, PushKind.Settlement);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- a fleet that reaches a dock that is not its to take

    /// <summary>A fleet standing five hours at the end of its leg: its arrival must not be indexed as due when the settle does nothing, and it turns round on time.</summary>
    private async Task AssertFleetArrivalChangesNothingAndTurnsRoundAsync(Plant plant, SettlementEntity home, SettlementEntity other, HexCoord arrival)
    {
        var army = NewArmy(home, Line(-10, arrival.Q), [(UnitType.Karve, 3)], standHours: 5);
        await PlantAsync([home, other], army);

        await ReachAsync(plant.WorldId, ArrivesAt(army));
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        await AssertSettledForGoodAsync(plant.WorldId);
        Assert.False(await WithDbAsync(async db => (await db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct)).IsReturning));
        Assert.Equal(0, await WithDbAsync(db => db.BattleReports.CountAsync(r => r.DefenderSettlementId == other.Id, Ct)));

        await ReachAsync(plant.WorldId, ArrivesAt(army) + TimeSpan.FromHours(5));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);
        Assert.True(await WithDbAsync(async db => (await db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct)).IsReturning));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    private async Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var world = await scope.ServiceProvider.GetRequiredService<WorldDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
        return await scope.ServiceProvider.GetRequiredService<ArmyDueSource>()
            .ScanAsync(worldId, ownerId, world.ToClock().ToGameTime(Factory.Time.GetUtcNow()), Ct);
    }

    private static string[] Signature(IEnumerable<DueItem> items, string? ownerId) =>
        [.. items.Where(i => ownerId is null || i.OwnerId == ownerId).Select(i => $"{i.Kind}|{i.Key}|{i.DueAt:O}").Order()];

    [Fact]
    public async Task An_owner_scan_finds_the_ambush_of_a_camp_near_its_armys_route_as_the_world_scan_does()
    {
        var camp = new CampRecord(0, 2, CampFamilies.Wolfden, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 10), [(UnitType.Spearman, 5)]);
        await PlantAsync([home], army);

        var world = await ScanAsync(plant.WorldId, null);
        var owner = await ScanAsync(plant.WorldId, Marcher);

        Assert.Contains(owner, i => i.Kind == ArmyDueKinds.Ambush && i.Key == army.Id.ToString());
        Assert.Equal(Signature(world, Marcher), Signature(owner, Marcher));
    }

    [Fact]
    public async Task An_owner_scan_finds_a_fleets_arrival_at_a_foreign_harbour_as_the_world_scan_does()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var own = NewSettlement(plant, Marcher, new HexCoord(0, 0));
        own.Buildings.Add(new PlacedBuildingEntity { SettlementId = own.Id, Q = 0, R = 1, Type = BuildingType.Harbour, Level = 1 });
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Karve, 3)], standHours: 5);
        await PlantAsync([home, own], army);

        var world = await ScanAsync(plant.WorldId, null);
        var owner = await ScanAsync(plant.WorldId, Marcher);

        Assert.Equal(Signature(world, Marcher), Signature(owner, Marcher));
        Assert.Contains(owner, i => i.Key == army.Id.ToString());
    }

    [Fact]
    public async Task A_fleet_that_reaches_the_centre_of_a_guildmates_harbour_settlement_is_not_indexed_as_due_and_turns_round_on_time()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var mate = NewSettlement(plant, Defender, new HexCoord(0, 0));
        mate.Buildings.Add(new PlacedBuildingEntity { SettlementId = mate.Id, Q = 0, R = 1, Type = BuildingType.Harbour, Level = 1 });
        await SaveAsync(db => db.Guilds.Add(new GuildEntity
        {
            WorldId = plant.WorldId, Name = "Mates", Tag = "MATE",
            Memberships = [new GuildMembershipEntity { UserId = SystemUserIds.Abandoned }, new GuildMembershipEntity { UserId = plant.OtherUser }],
        }));

        await AssertFleetArrivalChangesNothingAndTurnsRoundAsync(plant, home, mate, new HexCoord(0, 0));
    }

    [Fact]
    public async Task A_fleet_that_reaches_a_foreign_dock_that_is_not_the_centre_is_not_indexed_as_due_and_turns_round_on_time()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var foreign = NewSettlement(plant, Defender, new HexCoord(0, 5));
        foreign.Buildings.Add(new PlacedBuildingEntity { SettlementId = foreign.Id, Q = 0, R = 0, Type = BuildingType.Harbour, Level = 1 });

        await AssertFleetArrivalChangesNothingAndTurnsRoundAsync(plant, home, foreign, new HexCoord(0, 0));
    }

    [Fact]
    public async Task A_stranded_army_starves_when_its_food_ends_and_its_owner_is_told_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));

        // Ten spearmen eat 2.5 an hour: 25 food last ten hours.
        var army = NewArmy(home, [(5, 0)], [(UnitType.Spearman, 10)], provisions: 25);
        army.IsStranded = true;
        army.ReturnPath = [];
        army.ReturnCumulativeHours = [];
        army.ReturnEdgeHours = [];
        army.TurnAroundAt = army.DepartedAt + TimeSpan.FromHours(10);
        await PlantAsync([home], army);

        await ReachAsync(plant.WorldId, army.DepartedAt + TimeSpan.FromHours(10));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.False(await WithDbAsync(db => db.Armies.AnyAsync(a => a.Id == army.Id, Ct)));
        Assert.Equal(1, await WithDbAsync(db => db.ArmyReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies, PushKind.Reports);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- gatherings

    [Fact]
    public async Task A_gathering_departs_and_merges_its_groups_at_its_departure_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-20, 0));
        var departAt = Factory.Time.GetUtcNow() + TimeSpan.FromHours(4);
        var gathering = new GatheringEntity
        {
            SettlementId = home.Id,
            HexQ = 0,
            HexR = 0,
            DepartAt = departAt,
            Mission = (int)ArmyMission.Move,
            Stops = [new HexPoint(0, 5)],
            HomeSpotQ = home.CentreQ,
            HomeSpotR = home.CentreR,
        };
        var a = NewArmy(home, Line(-3, 0), [(UnitType.Spearman, 3)], standHours: 4);
        var b = NewArmy(home, [(0, 0)], [(UnitType.Spearman, 2)], standHours: 4);
        foreach (var group in new[] { a, b })
        {
            group.GatheringId = gathering.Id;
            group.GatherDepartAt = departAt;
            group.TurnAroundAt = departAt;
            group.ReturnPath = [new HexPoint(0, 0), new HexPoint(-1, 0)];
            group.ReturnCumulativeHours = group.ReturnEdgeHours = [0, 1];
        }

        await SaveAsync(db =>
        {
            db.Settlements.Add(home);
            db.Gatherings.Add(gathering);
            db.AddArmyRows(a, b);
        });

        await ReachAsync(plant.WorldId, departAt);
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.Equal(0, await WithDbAsync(db => db.Gatherings.CountAsync(g => g.Id == gathering.Id, Ct)));
        var left = await WithDbAsync(db => db.Armies.AsNoTracking().Include(x => x.Stacks).Where(x => x.WorldId == plant.WorldId).ToListAsync(Ct));
        var merged = Assert.Single(left);
        Assert.Null(merged.GatheringId);
        Assert.Equal(5, merged.Stacks.Sum(s => s.Count));
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- armies meeting each other, walls

    [Fact]
    public async Task Two_hostile_armies_meeting_on_the_road_fight_and_both_players_are_told_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var westHome = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var eastHome = NewSettlement(plant, Defender, new HexCoord(10, 0));
        var west = NewArmy(westHome, Line(-10, 10), [(UnitType.Spearman, 10)]);
        var east = NewArmy(eastHome, Line(10, -10), [(UnitType.Spearman, 5)]);
        await PlantAsync([westHome, eastHome], west, east);

        // They step onto (0, 0) together ten hours out.
        await ReachAsync(plant.WorldId, west.DepartedAt + TimeSpan.FromHours(10));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        Assert.Equal(1, await WithDbAsync(db => db.FieldBattleReports.CountAsync(r => r.WorldId == plant.WorldId, Ct)));
        AssertPublished(plant.WorldId, Marcher, PushKind.Reports, PushKind.Armies);
        AssertPublished(plant.WorldId, Defender, PushKind.Reports, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    [Fact]
    public async Task A_wall_that_goes_up_in_an_armys_way_re_routes_it_when_it_stands_without_a_read()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-6, 0), longhouse: false);
        var wallOwner = NewSettlement(plant, Defender, new HexCoord(20, 20));
        var standsAt = plant.Start + TimeSpan.FromHours(2);
        foreach (var r in Enumerable.Range(-2, 5))
        {
            wallOwner.Buildings.Add(new PlacedBuildingEntity
            {
                SettlementId = wallOwner.Id, Q = 0, R = r, Type = BuildingType.Palisade, Level = 1, StandingSince = standsAt,
            });
        }

        var army = NewArmy(home, Line(-6, 6), [(UnitType.Spearman, 5)]);
        await PlantAsync([home, wallOwner], army);

        // The line stands from two hours in; the army reaches it at six: it looks again as soon as the wall is up.
        Factory.Time.Advance(TimeSpan.FromHours(3));
        Factory.Events.Clear();
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        var rerouted = await WithDbAsync(db => db.Armies.AsNoTracking().SingleAsync(a => a.Id == army.Id, Ct));
        Assert.Equal(standsAt, rerouted.DepartedAt);
        Assert.DoesNotContain(rerouted.Path, p => p.Q == 0 && p.R == 0);
        AssertPublished(plant.WorldId, Marcher, PushKind.Armies);
        await AssertSettledForGoodAsync(plant.WorldId);
    }

    // ------------------------------------------------------------- races

    /// <summary>Settles <paramref name="armyId"/> the way the scheduler does (its own scope, context and unit of work), the way two writers would.</summary>
    private async Task<int> SettleOnceAsync(Guid worldId, Guid armyId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var executor = scope.ServiceProvider.GetRequiredService<ConcurrentWriteExecutor>();
        var armies = scope.ServiceProvider.GetRequiredService<ArmyService>();
        var now = Factory.Time.GetUtcNow();
        return await executor.ExecuteAsync(ct => armies.SettleDueAsync(worldId, [armyId], now, ct), Ct);
    }

    [Fact]
    public async Task A_write_to_an_army_that_another_writer_settled_in_between_is_refused_not_applied_twice()
    {
        var camp = new CampRecord(0, 0, CampFamilies.Harewarren, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Axeman, 10)], ArmyMission.Hunt, provisions: 400);
        army.TargetCampQ = 0;
        army.TargetCampR = 0;
        await PlantAsync([home], army);
        Factory.Time.Advance(ArrivesAt(army) - Factory.Time.GetUtcNow() + TimeSpan.FromMinutes(1));

        // One writer has read the army as it stood on arrival; another one settles the hunt and commits first.
        await using var staleScope = Factory.Services.CreateAsyncScope();
        var stale = staleScope.ServiceProvider.GetRequiredService<WorldDbContext>();
        var staleArmy = await stale.Armies.SingleAsync(a => a.Id == army.Id, Ct);
        Assert.Equal(1, await SettleOnceAsync(plant.WorldId, army.Id));

        staleArmy.Provisions += 1;
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => stale.SaveChangesAsync(Ct));
        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
    }

    [Fact]
    public async Task Two_settles_of_the_same_hunt_at_once_leave_one_report_and_one_clearing()
    {
        var camp = new CampRecord(0, 0, CampFamilies.Harewarren, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 0), [(UnitType.Axeman, 10)], ArmyMission.Hunt, provisions: 400);
        army.TargetCampQ = 0;
        army.TargetCampR = 0;
        await PlantAsync([home], army);
        Factory.Time.Advance(ArrivesAt(army) - Factory.Time.GetUtcNow() + TimeSpan.FromMinutes(1));

        await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => SettleOnceAsync(plant.WorldId, army.Id), Ct)));

        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
        Assert.Equal(1, (await WithDbAsync(db => db.CampStates.AsNoTracking().SingleAsync(s => s.WorldId == plant.WorldId && s.Q == 0 && s.R == 0, Ct))).Clears);
    }

    [Fact]
    public async Task Two_settles_of_the_same_ambush_at_once_leave_one_report()
    {
        var camp = new CampRecord(0, 2, CampFamilies.Wolfden, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var army = NewArmy(home, Line(-10, 10), [(UnitType.Spearman, 5)]);
        await PlantAsync([home], army);
        Factory.Time.Advance(TimeSpan.FromHours(9.5));

        await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => SettleOnceAsync(plant.WorldId, army.Id), Ct)));

        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == army.Id, Ct)));
    }

    private async Task<(Plant Plant, ArmyEntity First, ArmyEntity Second)> PlantTwoHuntsAtOneCampAsync()
    {
        var camp = new CampRecord(0, 0, CampFamilies.Harewarren, 1, 0);
        var plant = await PlantWorldAsync(camp);
        var home = NewSettlement(plant, Marcher, new HexCoord(-10, 0));
        var armies = Enumerable.Range(0, 2).Select(_ =>
        {
            var hunt = NewArmy(home, Line(-10, 0), [(UnitType.Axeman, 10)], ArmyMission.Hunt, provisions: 400);
            hunt.TargetCampQ = 0;
            hunt.TargetCampR = 0;
            return hunt;
        }).ToArray();
        await PlantAsync([home], armies);
        Factory.Time.Advance(ArrivesAt(armies[0]) - Factory.Time.GetUtcNow() + TimeSpan.FromMinutes(1));
        return (plant, armies[0], armies[1]);
    }

    [Fact]
    public async Task A_fight_that_read_a_camps_state_before_another_fight_there_committed_is_refused_not_applied_over_it()
    {
        var (plant, first, second) = await PlantTwoHuntsAtOneCampAsync();
        var now = Factory.Time.GetUtcNow();
        Assert.Equal(1, await SettleOnceAsync(plant.WorldId, first.Id));

        // One fight has read the camp's state the way the fights do (before computing the outcome); another fight there commits first.
        await using var staleScope = Factory.Services.CreateAsyncScope();
        var staleCamps = staleScope.ServiceProvider.GetRequiredService<CampService>();
        var stale = await staleCamps.FindCampAsync(plant.WorldId, new HexCoord(0, 0), now, Ct, trackStates: true);
        var before = await WithDbAsync(db => db.CampStates.AsNoTracking().SingleAsync(s => s.WorldId == plant.WorldId && s.Q == 0 && s.R == 0, Ct));
        Assert.Equal(1, await SettleOnceAsync(plant.WorldId, second.Id));

        await staleCamps.UpsertStateAsync(plant.WorldId, new HexCoord(0, 0), stale!.State.AfterFight(stale.Camp, now, new CampGarrison(0, 0, 0)), Ct);
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => staleScope.ServiceProvider.GetRequiredService<WorldDbContext>().SaveChangesAsync(Ct));
        var after = await WithDbAsync(db => db.CampStates.AsNoTracking().SingleAsync(s => s.WorldId == plant.WorldId && s.Q == 0 && s.R == 0, Ct));
        Assert.NotEqual(before.Version, after.Version);
    }

    [Fact]
    public async Task Two_armies_hunting_the_same_camp_at_once_both_leave_their_report()
    {
        var (plant, first, second) = await PlantTwoHuntsAtOneCampAsync();

        await Task.WhenAll(SettleOnceAsync(plant.WorldId, first.Id), SettleOnceAsync(plant.WorldId, second.Id));

        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == first.Id, Ct)));
        Assert.Equal(1, await WithDbAsync(db => db.CampReports.CountAsync(r => r.ArmyId == second.Id, Ct)));
    }
}
