using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>Setting up a beach camp (docs/design/skirmish/beach-camp.md): dispatch validation, the cost in the loot, the build wait.</summary>
public class ArmyBeachCampTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Home = new(0, 0);
    private static readonly HexCoord Site = new(4, 0);
    private static readonly HexCoord Water = new(5, 0);

    /// <summary>Grass everywhere, with a sand hex at <see cref="Site"/> whose far side is open sea.</summary>
    private static Terrain SandShore(HexCoord hex) =>
        hex == Site ? Terrain.Sand : hex == Water ? Terrain.Sea : Terrain.Grass;

    /// <summary>
    /// Two camp builders: each carries 150, so a pair holds exactly the one camp cost (300 in all) they take along in the loot.
    /// </summary>
    private static readonly UnitStack[] CampParty = [new UnitStack(UnitType.CampBuilder, 2)];

    private static Settlement Camp(
        IReadOnlyList<UnitStack>? garrison = null, ResourceAmounts? stock = null)
    {
        var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 5)]);

        return new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = Home,
            Buildings = [new PlacedBuilding(Home, BuildingType.Longhouse, 5)],
            SpotStacks = [.. (garrison ?? CampParty).Select(s => new SpotStack(Home, s.Type, s.Count))],
            Resources = ResourcePool.Create(
                stock ?? new ResourceAmounts(Wood: 10_000, Stone: 10_000, Food: 10_000, Iron: 10_000),
                production, capacity, T0),
        };
    }

    private static DispatchDecision Dispatch(
        Settlement settlement,
        HexCoord? destination = null,
        double provisions = 60,
        IReadOnlyList<UnitStack>? requested = null,
        Func<HexCoord, Terrain>? terrainAt = null,
        Func<HexCoord, bool>? isOccupied = null,
        IGiantIndex? giants = null,
        double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null) =>
        Army.PlanDispatch(
            settlement,
            settlement.Centre,
            requested ?? CampParty,
            provisions,
            [],
            destination ?? Site,
            T0,
            Guid.CreateVersion7(),
            terrainAt ?? SandShore,
            ArmyMission.SetUpCamp,
            giants: giants,
            isCampSiteOccupied: isOccupied,
            speedFactor: speedFactor,
            isRiver: isRiver);

    private static Army Dispatched(double provisions = 60, double speedFactor = 1.0)
    {
        var decision = Dispatch(Camp(), provisions: provisions, speedFactor: speedFactor);
        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        return decision.Army!;
    }

    [Fact]
    public void A_camp_dispatch_with_two_builders_on_a_free_sand_shore_is_accepted()
    {
        var decision = Dispatch(Camp());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        Assert.Equal(ArmyMission.SetUpCamp, decision.Army!.Mission);
        Assert.Equal(Site, ((ArmyLocation.InTransit)decision.Army.Location).Movement.Path[^1]);
    }

    [Fact]
    public void The_camp_cost_leaves_the_stock_at_dispatch_and_rides_in_the_armys_loot()
    {
        var before = Camp();

        var decision = Dispatch(before, provisions: 60);

        Assert.Equal(BeachCamp.Cost, decision.Army!.Loot);
        Assert.Equal(new ResourceAmounts(Wood: 200, Stone: 100, Food: 0, Iron: 0), BeachCamp.Cost);
        var after = decision.Settlement!.Resources.At(T0);
        var was = before.Resources.At(T0);
        Assert.Equal(was.Wood - 200, after.Wood, 6);
        Assert.Equal(was.Stone - 100, after.Stone, 6);
        Assert.Equal(was.Food - 60, after.Food, 6);
        Assert.Equal(was.Iron, after.Iron, 6);
    }

    [Fact]
    public void Other_missions_carry_no_loot()
    {
        var settlement = Camp(garrison: [new UnitStack(UnitType.Spearman, 5)]);

        var decision = Army.PlanDispatch(
            settlement, settlement.Centre, [new UnitStack(UnitType.Spearman, 5)], 40, [], new HexCoord(3, 0), T0, Guid.CreateVersion7(), SandShore);

        Assert.True(decision.Accepted);
        Assert.True(decision.Army!.Loot.IsZero);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(3)]
    public void A_camp_dispatch_needs_exactly_two_camp_builders(int count)
    {
        var settlement = Camp(garrison: [new UnitStack(UnitType.CampBuilder, count)]);

        var decision = Dispatch(settlement, requested: [new UnitStack(UnitType.CampBuilder, count)]);

        Assert.Equal(DispatchRejection.WrongCampBuilderCount, decision.Rejection);
    }

    [Fact]
    public void Settlers_do_not_count_as_camp_builders()
    {
        var settlement = Camp(garrison: [new UnitStack(UnitType.Settler, 2)]);

        var decision = Dispatch(settlement, requested: [new UnitStack(UnitType.Settler, 2)]);

        Assert.Equal(DispatchRejection.WrongCampBuilderCount, decision.Rejection);
    }

    [Fact]
    public void Troops_may_come_along_with_the_builders()
    {
        var requested = new[] { new UnitStack(UnitType.CampBuilder, 2), new UnitStack(UnitType.Spearman, 15) };
        var settlement = Camp(garrison: requested);

        var decision = Dispatch(settlement, requested: requested, provisions: 200);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_camp_needs_a_sand_hex()
    {
        var decision = Dispatch(Camp(), terrainAt: h => h == Site ? Terrain.Grass : SandShore(h));

        Assert.Equal(DispatchRejection.CampSiteNotSandShore, decision.Rejection);
    }

    [Fact]
    public void A_sand_hex_inland_is_not_a_shore()
    {
        var decision = Dispatch(Camp(), terrainAt: h => h == Site ? Terrain.Sand : Terrain.Grass);

        Assert.Equal(DispatchRejection.CampSiteNotSandShore, decision.Rejection);
    }

    [Fact]
    public void A_camp_is_never_set_up_on_a_river_hex_whatever_the_ground_under_it()
    {
        // The river replaces the sand under it: the sand shore hex is a river hex, so no camp (any width or shape).
        var decision = Dispatch(Camp(), isRiver: hex => hex == Site);

        Assert.Equal(DispatchRejection.CampSiteNotSandShore, decision.Rejection);
    }

    [Fact]
    public void The_site_check_refuses_a_river_hex_and_still_accepts_the_sand_shore_next_to_it()
    {
        Assert.Equal(DispatchRejection.CampSiteNotSandShore, BeachCamp.CheckSite(Site, SandShore, null, null, hex => hex == Site));
        Assert.Equal(DispatchRejection.None, BeachCamp.CheckSite(Site, SandShore, null, null, hex => hex == new HexCoord(3, 0)));
    }

    [Fact]
    public void A_camp_site_with_a_building_a_centre_or_a_wildlife_camp_is_not_free()
    {
        var decision = Dispatch(Camp(), isOccupied: hex => hex == Site);

        Assert.Equal(DispatchRejection.CampSiteNotFree, decision.Rejection);
    }

    [Fact]
    public void A_camp_site_on_a_giant_is_not_free()
    {
        var giants = new GiantIndex([new Giant(Site, "giantmountain", TileOrientation.E)]);

        var decision = Dispatch(Camp(), giants: giants);

        Assert.Equal(DispatchRejection.CampSiteNotFree, decision.Rejection);
    }

    [Fact]
    public void Another_players_realm_is_no_obstacle()
    {
        // No spacing rule: the occupancy callback only knows hexes with something on them.
        var decision = Dispatch(Camp(), isOccupied: hex => hex == new HexCoord(3, 0));

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_camp_dispatch_is_rejected_when_the_stock_cannot_pay_the_cost()
    {
        var settlement = Camp(stock: new ResourceAmounts(Wood: 199, Stone: 1_000, Food: 1_000, Iron: 0));

        var decision = Dispatch(settlement);

        Assert.Equal(DispatchRejection.InsufficientResources, decision.Rejection);
    }

    [Fact]
    public void A_fleet_may_land_on_the_camp_hex()
    {
        var requested = new[] { new UnitStack(UnitType.CampBuilder, 2), new UnitStack(UnitType.Snekkja, 1), new UnitStack(UnitType.Knarr, 1) };
        var settlement = Camp(garrison: requested);

        var decision = Dispatch(settlement, requested: requested, terrainAt: h => h == Site ? Terrain.Sand : Terrain.Sea);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void The_provisions_must_cover_the_way_out_the_build_wait_and_the_way_back()
    {
        var probe = Dispatched(provisions: 80);
        var movement = ((ArmyLocation.InTransit)probe.Location).Movement;
        var upkeep = probe.TotalUpkeepPerHour;
        var wait = BeachCamp.BuildDuration.TotalHours;
        var needed = (movement.CumulativeHours[^1] + wait + movement.ReturnCumulativeHours[^1]) * upkeep;
        var withoutWait = (movement.CumulativeHours[^1] + movement.ReturnCumulativeHours[^1]) * upkeep;
        Assert.True(needed > withoutWait);

        Assert.Equal(
            DispatchRejection.InsufficientProvisionsForRoundTrip,
            Dispatch(Camp(), provisions: needed - 0.01).Rejection);
        Assert.True(Dispatch(Camp(), provisions: needed + 0.01).Accepted);
    }

    [Fact]
    public void A_camp_army_is_not_due_to_turn_around_before_the_camp_is_up()
    {
        var army = Dispatched(provisions: 80);
        var movement = ((ArmyLocation.InTransit)army.Location).Movement;

        Assert.True(movement.TurnAroundAt >= movement.ArrivesAt + BeachCamp.BuildDuration);
    }

    [Fact]
    public void The_build_wait_is_shortened_by_the_world_speed()
    {
        Assert.Equal(TimeSpan.FromMinutes(10), BeachCamp.ScaledBuildDuration(1.0));
        Assert.Equal(TimeSpan.FromMinutes(5), BeachCamp.ScaledBuildDuration(2.0));
    }

    [Fact]
    public void PlanCampBuild_is_not_due_before_arrival_plus_the_build_time()
    {
        var army = Dispatched();
        var arrivesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt;

        var early = Army.PlanCampBuild(army, arrivesAt + BeachCamp.BuildDuration - TimeSpan.FromSeconds(1), 1.0, siteStillFree: true);

        Assert.False(early.Due);
        Assert.False(early.ShouldBuild);
    }

    [Fact]
    public void PlanCampBuild_builds_at_arrival_plus_build_time_without_the_builders_and_with_the_leftover_food()
    {
        var requested = new[] { new UnitStack(UnitType.CampBuilder, 2), new UnitStack(UnitType.Thrall, 5), new UnitStack(UnitType.Spearman, 3) };
        var decision = Dispatch(Camp(garrison: requested), provisions: 100, requested: requested);
        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        var army = decision.Army!;
        var arrivesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt;
        var completesAt = arrivesAt + BeachCamp.BuildDuration;

        var plan = Army.PlanCampBuild(army, completesAt, 1.0, siteStillFree: true);

        Assert.True(plan.Due);
        Assert.True(plan.ShouldBuild);
        Assert.Equal(Site, plan.Site);
        Assert.Equal(completesAt, plan.CompletesAt);
        Assert.DoesNotContain(plan.GarrisonForCamp, s => s.Type == UnitType.CampBuilder);
        Assert.Equal(3, plan.GarrisonForCamp.Single(s => s.Type == UnitType.Spearman).Count);
        Assert.Equal(5, plan.GarrisonForCamp.Single(s => s.Type == UnitType.Thrall).Count);
        Assert.True(plan.MaterialsForCamp.IsZero);
        Assert.Equal(army.ProvisionsAt(completesAt), plan.FoodForCamp, 9);
        Assert.True(plan.FoodForCamp > 0);
    }

    [Fact]
    public void PlanCampBuild_falls_back_when_the_site_was_taken_in_the_meantime()
    {
        var army = Dispatched();
        var completesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt + BeachCamp.BuildDuration;

        var plan = Army.PlanCampBuild(army, completesAt, 1.0, siteStillFree: false);

        Assert.True(plan.Due);
        Assert.False(plan.ShouldBuild);
        Assert.Empty(plan.GarrisonForCamp);
    }

    [Fact]
    public void A_recall_during_the_build_cancels_the_camp_and_the_cost_comes_home_in_the_loot()
    {
        var army = Dispatched();
        var arrivesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt;
        var during = arrivesAt + TimeSpan.FromMinutes(4);

        var recalled = army.Recall(during, Home, SandShore);

        Assert.NotNull(recalled);
        Assert.Equal(BeachCamp.Cost, recalled!.Loot);
        Assert.Equal(2, recalled.Stacks.Single(s => s.Type == UnitType.CampBuilder).Count);
        var plan = Army.PlanCampBuild(recalled, arrivesAt + BeachCamp.BuildDuration + TimeSpan.FromHours(1), 1.0, siteStillFree: true);
        Assert.False(plan.Due);
    }

    // ---- camp materials travel with the builders, on any mission ----

    private static readonly HexCoord Inland = new(3, 0);

    private static DispatchDecision Move(Settlement settlement, IReadOnlyList<UnitStack> requested, double provisions = 100) =>
        Army.PlanDispatch(settlement, settlement.Centre, requested, provisions, [], Inland, T0, Guid.CreateVersion7(), SandShore);

    private static UnitStack[] Party(int builders, int thralls) =>
        thralls == 0 ? [new UnitStack(UnitType.CampBuilder, builders)] : [new UnitStack(UnitType.CampBuilder, builders), new UnitStack(UnitType.Thrall, thralls)];

    [Theory]
    [InlineData(1, 0)]
    [InlineData(2, 1)]
    [InlineData(3, 1)]
    [InlineData(4, 2)]
    public void Any_army_setting_out_with_builders_takes_one_camp_cost_per_full_set_out_of_the_stock(int builders, int costs)
    {
        var party = Party(builders, 10);
        var before = Camp(garrison: party);

        var decision = Move(before, party);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        Assert.Equal(BeachCamp.Cost * costs, decision.Army!.Loot);
        var paid = before.Resources.At(T0) - decision.Settlement!.Resources.At(T0);
        Assert.Equal(200.0 * costs, paid.Wood, 6);
        Assert.Equal(100.0 * costs, paid.Stone, 6);
    }

    [Fact]
    public void An_army_with_builders_cannot_set_out_when_the_realm_cannot_pay_their_materials()
    {
        var party = Party(4, 10);
        var settlement = Camp(garrison: party, stock: new ResourceAmounts(Wood: 399, Stone: 1_000, Food: 1_000, Iron: 0));

        Assert.Equal(DispatchRejection.InsufficientResources, Move(settlement, party).Rejection);
    }

    [Fact]
    public void Builders_alone_carry_their_own_materials()
    {
        var decision = Dispatch(Camp(garrison: [new UnitStack(UnitType.CampBuilder, 2)]), requested: [new UnitStack(UnitType.CampBuilder, 2)]);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        Assert.Equal(BeachCamp.Cost, decision.Army!.Loot);
    }

    [Fact]
    public void On_a_fleet_only_the_ships_storage_carries_the_materials_so_a_cost_beyond_it_is_refused()
    {
        // Two snekkjas carry 160; the builders aboard (300) don't count.
        var requested = new[] { new UnitStack(UnitType.CampBuilder, 2), new UnitStack(UnitType.Thrall, 5), new UnitStack(UnitType.Snekkja, 2) };

        var decision = Dispatch(Camp(garrison: requested), requested: requested, terrainAt: h => h == Site ? Terrain.Sand : Terrain.Sea);

        Assert.Equal(DispatchRejection.InsufficientLootCapacityForCampCost, decision.Rejection);
    }

    // ---- a field order that sets up a camp ----

    /// <summary>A Move army of <paramref name="party"/> standing on <see cref="Inland"/>, one hex from the sand shore, with the materials it took along.</summary>
    private static Army StandingParty(IReadOnlyList<UnitStack> party)
    {
        var decision = Move(Camp(garrison: party), party);
        Assert.True(decision.Accepted, $"setup dispatch refused: {decision.Rejection}");
        var army = decision.Army!;
        return army.SettleTo(((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt.AddMinutes(1)).Army;
    }

    private static DateTimeOffset StandingAt(Army army) => ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt.AddMinutes(2);

    private static FieldOrderResult CampOrder(Army army, IReadOnlyList<UnitStack>? units = null, Func<HexCoord, bool>? isOccupied = null) =>
        Army.PlanFieldOrder(
            army, [], Site, army.Home, StandingAt(army), SandShore, isPremium: false, mission: ArmyMission.SetUpCamp,
            requestedUnits: units, splitArmyId: Guid.CreateVersion7(), isCampSiteOccupied: isOccupied);

    [Fact]
    public void A_standing_army_with_builders_and_a_camp_cost_in_its_loot_sets_up_a_camp_with_the_rest_going_into_the_piles()
    {
        var army = StandingParty(Party(4, 10));
        Assert.Equal(BeachCamp.Cost * 2, army.Loot);

        var result = CampOrder(army);

        Assert.True(result.Accepted, result.Rejection.ToString());
        var ordered = result.Army!;
        Assert.Equal(ArmyMission.SetUpCamp, ordered.Mission);
        Assert.Equal(army.Loot, ordered.Loot);

        var completesAt = ((ArmyLocation.InTransit)ordered.Location).Movement.ArrivesAt + BeachCamp.BuildDuration;
        var plan = Army.PlanCampBuild(ordered, completesAt, 1.0, siteStillFree: true);
        Assert.True(plan.ShouldBuild);
        Assert.Equal(2, plan.GarrisonForCamp.Single(s => s.Type == UnitType.CampBuilder).Count);
        Assert.Equal(10, plan.GarrisonForCamp.Single(s => s.Type == UnitType.Thrall).Count);
        Assert.Equal(BeachCamp.Cost, plan.MaterialsForCamp);
    }

    [Fact]
    public void A_camp_order_without_a_camp_cost_in_the_loot_is_refused()
    {
        var army = StandingParty(Party(2, 5)) with { Loot = new ResourceAmounts(Wood: 200, Stone: 99, Food: 0, Iron: 0) };

        Assert.Equal(FieldOrderRejection.CampCostNotCarried, CampOrder(army).Rejection);
    }

    [Fact]
    public void A_camp_order_needs_at_least_two_builders_among_the_units_that_leave()
    {
        var army = StandingParty(Party(3, 10));

        var result = CampOrder(army, units: [new UnitStack(UnitType.CampBuilder, 1), new UnitStack(UnitType.Thrall, 5)]);

        Assert.Equal(FieldOrderRejection.WrongCampBuilderCount, result.Rejection);
    }

    [Fact]
    public void A_camp_order_checks_the_site_when_it_is_given()
    {
        var army = StandingParty(Party(2, 5));

        Assert.Equal(FieldOrderRejection.CampSiteNotFree, CampOrder(army, isOccupied: hex => hex == Site).Rejection);
    }

    [Fact]
    public void An_army_without_a_home_cannot_set_up_a_camp()
    {
        var army = StandingParty(Party(2, 5)) with { SettlementId = null };

        Assert.Equal(FieldOrderRejection.CampRequiresHome, CampOrder(army).Rejection);
    }

    [Fact]
    public void On_a_split_the_camp_cost_follows_the_builders_and_the_rest_stays()
    {
        var army = StandingParty(Party(4, 10));

        var result = CampOrder(army, units: Party(2, 5));

        Assert.True(result.Accepted, result.Rejection.ToString());
        Assert.Equal(BeachCamp.Cost, result.Army!.Loot);
        Assert.Equal(BeachCamp.Cost, result.Remainder!.Loot);
    }

    [Fact]
    public void A_split_takes_no_more_than_the_loot_holds_and_leaves_what_its_builders_dont_need()
    {
        var army = StandingParty(Party(4, 10)) with { Loot = new ResourceAmounts(Wood: 250, Stone: 50, Food: 30, Iron: 0) };

        // Any mission: a Move of two builders takes what one camp cost needs, as far as the loot holds it.
        var result = Army.PlanFieldOrder(
            army, [], new HexCoord(2, 0), army.Home, StandingAt(army), SandShore, isPremium: false,
            requestedUnits: Party(2, 5), splitArmyId: Guid.CreateVersion7());

        Assert.True(result.Accepted, result.Rejection.ToString());
        Assert.Equal(new ResourceAmounts(Wood: 200, Stone: 50, Food: 0, Iron: 0), result.Army!.Loot);
        Assert.Equal(new ResourceAmounts(Wood: 50, Stone: 0, Food: 30, Iron: 0), result.Remainder!.Loot);
    }

    [Fact]
    public void A_camp_army_whose_loot_was_plundered_below_a_camp_cost_builds_no_camp()
    {
        var army = Dispatched() with { Loot = new ResourceAmounts(Wood: 100, Stone: 100, Food: 0, Iron: 0) };
        var completesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt + BeachCamp.BuildDuration;

        var plan = Army.PlanCampBuild(army, completesAt, 1.0, siteStillFree: true);

        Assert.True(plan.Due);
        Assert.False(plan.ShouldBuild);
    }
}
