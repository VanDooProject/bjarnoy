using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>Settlement expansion via settlers (issue #55): dispatch validation, arrival, and retargeting.</summary>
public class ArmyFoundingTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Home = new(0, 0);

    private static Func<HexCoord, Terrain> AllGrass() => _ => Terrain.Grass;

    /// <summary>Open sea with one sand hex: where a sea convoy lands (a fleet founds on sand only).</summary>
    private static Func<HexCoord, Terrain> SeaWithSandAt(HexCoord sand) => hex => hex == sand ? Terrain.Sand : Terrain.Sea;

    private static Settlement Found(IReadOnlyList<UnitStack>? garrison = null, int longhouseLevel = 5)
    {
        var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, longhouseLevel)]);

        return new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = Home,
            Buildings = [new PlacedBuilding(Home, BuildingType.Longhouse, longhouseLevel)],
            Resources = ResourcePool.Create(
                new ResourceAmounts(Wood: 1_000_000, Stone: 1_000_000, Food: 1_000_000, Iron: 1_000_000),
                production, capacity, T0),
        }.WithGarrison(garrison ?? [new UnitStack(UnitType.Settler, 5)]);
    }

    private static DispatchDecision DispatchFound(
        Settlement settlement,
        HexCoord destination,
        // 5 Settlers alone can carry only 5 * 40 = 200 food
        // (UnitDefinition.FoodCarryCapacity) — a default above that rejects
        // every "should succeed" dispatch test with
        // ProvisionsExceedCarryCapacity before it ever reaches Found-specific
        // validation.
        double provisions = 100,
        IReadOnlyList<UnitStack>? requested = null,
        Func<HexCoord, Terrain>? terrainAt = null,
        Func<HexCoord, bool>? isHexFoundable = null,
        bool renownAndSlotAllowed = true) =>
        TestArmy.PlanDispatch(
            settlement,
            requested ?? [new UnitStack(UnitType.Settler, 5)],
            provisions,
            [],
            destination,
            T0,
            Guid.CreateVersion7(),
            terrainAt ?? AllGrass(),
            ArmyMission.Found,
            isHexFoundable: isHexFoundable,
            renownAndSlotAllowed: renownAndSlotAllowed);

    [Fact]
    public void Overland_founding_dispatch_succeeds_with_exactly_five_settlers()
    {
        var settlement = Found();

        var decision = DispatchFound(settlement, new HexCoord(5, 0));

        Assert.True(decision.Accepted);
        Assert.Equal(ArmyMission.Found, decision.Army!.Mission);
        Assert.Null(decision.Army.TargetSettlementId);
    }

    [Theory]
    [InlineData(4)]
    [InlineData(6)]
    public void Founding_dispatch_is_rejected_when_settler_count_is_not_exactly_five(int count)
    {
        var settlement = Found(garrison: [new UnitStack(UnitType.Settler, count)]);

        var decision = DispatchFound(
            settlement, new HexCoord(5, 0), requested: [new UnitStack(UnitType.Settler, count)]);

        Assert.Equal(DispatchRejection.WrongSettlerCount, decision.Rejection);
    }

    [Fact]
    public void Founding_dispatch_is_rejected_when_renown_or_slot_requirement_is_not_met()
    {
        var settlement = Found();

        var decision = DispatchFound(settlement, new HexCoord(5, 0), renownAndSlotAllowed: false);

        Assert.Equal(DispatchRejection.RenownOrSettlementSlotRequirementNotMet, decision.Rejection);
    }

    [Fact]
    public void Founding_dispatch_is_rejected_when_the_target_hex_is_not_foundable()
    {
        var settlement = Found();

        var decision = DispatchFound(settlement, new HexCoord(5, 0), isHexFoundable: _ => false);

        Assert.Equal(DispatchRejection.TargetHexNotFoundable, decision.Rejection);
    }

    [Theory]
    [InlineData(Terrain.Grass, true)]
    [InlineData(Terrain.Sand, true)]
    [InlineData(Terrain.Forest, false)]
    [InlineData(Terrain.Mountain, false)]
    [InlineData(Terrain.Bog, false)]
    public void Overland_founding_dispatch_is_accepted_only_on_grass_or_sand(Terrain ground, bool accepted)
    {
        var target = new HexCoord(5, 0);

        var decision = DispatchFound(Found(), target, terrainAt: hex => hex == target ? ground : Terrain.Grass);

        Assert.Equal(accepted, decision.Accepted);
        if (!accepted)
        {
            Assert.Equal(DispatchRejection.TargetGroundNotFoundable, decision.Rejection);
        }
    }

    [Fact]
    public void Sea_founding_dispatch_is_refused_on_grass_and_accepted_on_sand()
    {
        var garrison = new[] { new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Snekkja, 1) };
        var target = new HexCoord(5, 0);

        var onGrass = DispatchFound(
            Found(garrison: garrison), target, requested: garrison,
            terrainAt: hex => hex == target ? Terrain.Grass : Terrain.Sea);
        var onSand = DispatchFound(Found(garrison: garrison), target, requested: garrison, terrainAt: SeaWithSandAt(target));

        Assert.Equal(DispatchRejection.TargetGroundNotFoundable, onGrass.Rejection);
        Assert.True(onSand.Accepted, $"expected accept, got {onSand.Rejection}");
    }

    [Fact]
    public void Sea_founding_convoy_allows_ships_carrying_settlers()
    {
        var settlement = Found(garrison:
        [
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Snekkja, 1),
        ]);

        var decision = DispatchFound(
            settlement, new HexCoord(5, 0),
            requested: [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Snekkja, 1)],
            // A sea convoy is a fleet — needs a route over open water, same
            // as any other fleet dispatch test (see ArmyTests's
            // Fleet_dispatch_accepted_over_open_sea); the destination's own
            // terrain is exempt from the land/sea check for Found, same as
            // Attack, via the beaching exemption.
            terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Overland_founding_dispatch_is_accepted_with_exactly_five_settlers_and_rejected_with_four_or_six()
    {
        foreach (var count in new[] { 4, 5, 6 })
        {
            var settlement = Found(garrison: [new UnitStack(UnitType.Settler, count)]);
            var decision = DispatchFound(
                settlement, new HexCoord(5, 0), requested: [new UnitStack(UnitType.Settler, count)]);

            Assert.Equal(count == 5, decision.Accepted);
            if (count != 5)
            {
                Assert.Equal(DispatchRejection.WrongSettlerCount, decision.Rejection);
            }
        }
    }

    [Fact]
    public void Sea_founding_convoy_is_accepted_with_five_settlers_on_one_karve()
    {
        var settlement = Found(garrison:
        [
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Karve, 1),
        ]);

        var decision = DispatchFound(
            settlement, new HexCoord(5, 0),
            requested: [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Karve, 1)],
            terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Sea_founding_convoy_is_accepted_with_five_settlers_on_one_longship()
    {
        var settlement = Found(garrison:
        [
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Snekkja, 1),
        ]);

        var decision = DispatchFound(
            settlement, new HexCoord(5, 0),
            requested: [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Snekkja, 1)],
            terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Sea_founding_convoy_carries_escort_units_as_passengers()
    {
        var requested = new[]
        {
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Karve, 3),
            new UnitStack(UnitType.Spearman, 5),
        };
        var settlement = Found(garrison: requested);

        var decision = DispatchFound(settlement, new HexCoord(5, 0), requested: requested, terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Sea_founding_convoy_is_rejected_when_the_passengers_need_more_slots_than_the_ships_offer()
    {
        // 5 settlers (5 slots) + 3 berserkers (12 slots) = 17 slots on one Karve (10).
        var requested = new[]
        {
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Berserker, 3),
            new UnitStack(UnitType.Karve, 1),
        };
        var settlement = Found(garrison: requested);

        var decision = DispatchFound(settlement, new HexCoord(5, 0), requested: requested, terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.Equal(DispatchRejection.InsufficientShipCapacity, decision.Rejection);
    }

    [Fact]
    public void Sea_founding_convoy_needs_exactly_five_settlers_even_with_free_slots()
    {
        var requested = new[] { new UnitStack(UnitType.Settler, 4), new UnitStack(UnitType.Snekkja, 1) };
        var settlement = Found(garrison: requested);

        var decision = DispatchFound(settlement, new HexCoord(5, 0), requested: requested, terrainAt: SeaWithSandAt(new HexCoord(5, 0)));

        Assert.Equal(DispatchRejection.WrongSettlerCount, decision.Rejection);
    }

    [Fact]
    public void PlanFoundingArrival_founds_when_the_target_is_still_foundable()
    {
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(4, 0));
        var arrivesAt = ((ArmyLocation.InTransit)decision.Army!.Location).Movement.ArrivesAt;

        var arrival = Army.PlanFoundingArrival(decision.Army, arrivesAt, targetStillFoundable: true);

        Assert.True(arrival.Arrived);
        Assert.True(arrival.ShouldFound);
        Assert.Null(arrival.Army);
        Assert.Equal(new HexCoord(4, 0), arrival.FoundedAt);
        Assert.Empty(arrival.GarrisonForNewSettlement);
    }

    [Fact]
    public void PlanFoundingArrival_leaves_escort_units_for_the_new_settlements_garrison()
    {
        var settlement = Found(garrison:
        [
            new UnitStack(UnitType.Settler, 5),
            new UnitStack(UnitType.Spearman, 4),
        ]);

        var decision = DispatchFound(
            settlement, new HexCoord(4, 0),
            requested: [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Spearman, 4)]);
        var arrivesAt = ((ArmyLocation.InTransit)decision.Army!.Location).Movement.ArrivesAt;

        var arrival = Army.PlanFoundingArrival(decision.Army, arrivesAt, targetStillFoundable: true);

        Assert.True(arrival.ShouldFound);
        var escort = Assert.Single(arrival.GarrisonForNewSettlement);
        Assert.Equal(UnitType.Spearman, escort.Type);
        Assert.Equal(4, escort.Count);
    }

    [Fact]
    public void PlanFoundingArrival_does_not_found_when_the_target_was_claimed_mid_transit()
    {
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(4, 0));
        var arrivesAt = ((ArmyLocation.InTransit)decision.Army!.Location).Movement.ArrivesAt;

        var arrival = Army.PlanFoundingArrival(decision.Army, arrivesAt, targetStillFoundable: false);

        Assert.True(arrival.Arrived);
        Assert.False(arrival.ShouldFound);
        Assert.NotNull(arrival.Army);
    }

    [Fact]
    public void PlanFoundingArrival_is_a_no_op_before_arrival()
    {
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(4, 0));

        var arrival = Army.PlanFoundingArrival(decision.Army!, T0, targetStillFoundable: true);

        Assert.False(arrival.Arrived);
        Assert.False(arrival.ShouldFound);
    }

    [Fact]
    public void A_not_yet_founded_convoy_falls_back_to_ordinary_standing_and_can_be_recalled()
    {
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(4, 0));
        var army = decision.Army!;
        var movement = ((ArmyLocation.InTransit)army.Location).Movement;

        // Stands at the target past arrival, exactly like an ordinary Move
        // mission, since SettleTo has no special case for Found at all.
        var standing = army.SettleTo(movement.ArrivesAt);
        Assert.False(standing.Changed);

        var recalled = army.Recall(movement.ArrivesAt, Home, AllGrass());
        Assert.NotNull(recalled);
        Assert.True(((ArmyLocation.InTransit)recalled!.Location).Movement.IsReturning);
    }

    [Fact]
    public void RetargetFounding_redirects_an_in_transit_convoy_to_a_new_hex()
    {
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(10, 0));
        var army = decision.Army!;

        var result = Army.RetargetFounding(army, new HexCoord(3, 3), T0.AddMinutes(30), Home, AllGrass());

        Assert.True(result.Accepted);
        var movement = ((ArmyLocation.InTransit)result.Army!.Location).Movement;
        Assert.Equal(new HexCoord(3, 3), movement.Path[^1]);
        Assert.False(movement.IsReturning);
    }

    [Fact]
    public void RetargetFounding_is_rejected_for_a_non_founding_mission()
    {
        var settlement = Found(garrison: [new UnitStack(UnitType.Spearman, 5)]);
        // 5 Spearmen carry at most 5 * 10 = 50 food (FoodCarryCapacity) —
        // must stay at or under that or the dispatch itself is rejected
        // before RetargetFounding is even reached.
        var decision = TestArmy.PlanDispatch(
            settlement, [new UnitStack(UnitType.Spearman, 5)], 40, [], new HexCoord(10, 0),
            T0, Guid.CreateVersion7(), AllGrass());

        var result = Army.RetargetFounding(decision.Army!, new HexCoord(3, 3), T0.AddMinutes(30), Home, AllGrass());

        Assert.Equal(RetargetFoundingRejection.NotAFoundingMission, result.Rejection);
    }

    [Fact]
    public void RetargetFounding_is_rejected_when_provisions_no_longer_cover_the_new_round_trip()
    {
        var settlement = Found();

        // Load barely enough for the original short trip; retargeting much
        // further away should now fail the round-trip food check.
        var decision = DispatchFound(settlement, new HexCoord(2, 0), provisions: 5);
        var army = decision.Army!;

        var result = Army.RetargetFounding(army, new HexCoord(50, 0), T0.AddMinutes(10), Home, AllGrass());

        Assert.Equal(RetargetFoundingRejection.InsufficientProvisionsForRoundTrip, result.Rejection);
    }

    [Fact]
    public void RetargetFounding_prices_a_river_crossing_like_every_other_movement()
    {
        // Issue #159 part A threaded river-crossing cost through every other
        // HexPathfinder call site in Army.cs, but RetargetFounding was added
        // separately (issue #55 §6) and missed it: a convoy could redirect
        // straight across a river as if it were dry grass. Barely enough
        // provisions for the grass round trip should now be rejected once the
        // route the retarget actually plans crosses a river.
        var settlement = Found();
        var decision = DispatchFound(settlement, new HexCoord(2, 0));
        var army = decision.Army!;
        // Retarget once the convoy has actually arrived at (2, 0) and is
        // standing there — PositionAt at an earlier "now" would still be
        // mid-flight, part-way between home and (2, 0).
        var arrivesAt = ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt;
        var newTarget = new HexCoord(4, 0);
        // A single river tile is cheaper to detour around than to cross
        // (issue #159 part A), so a one-hex river would just get routed
        // around and prove nothing here. A wall spanning the whole search
        // box (mirrors HexPathfinderTests' own "no detour exists" case)
        // forces every route — outbound and return alike — straight through it.
        var riverWall = new HashSet<HexCoord>();
        for (var r = -15; r <= 15; r++)
        {
            riverWall.Add(new HexCoord(3, r));
        }

        bool IsRiver(HexCoord c) => riverWall.Contains(c);

        // The exact round-trip cost RetargetFounding itself computes, from
        // wherever the convoy is actually standing (HexCoord(2, 0), per
        // DispatchFound above) — mirroring Army.RetargetFounding's own
        // HexPathfinder calls rather than hand-deriving hex counts.
        var speed = army.TotalSpeed;
        var upkeepPerHour = army.TotalUpkeepPerHour;
        double RoundTripFood(Func<HexCoord, bool>? isRiver)
        {
            var outPath = HexPathfinder.FindPath(new HexCoord(2, 0), newTarget, AllGrass(), isLandUnit: true, isRiver)!;
            var backPath = HexPathfinder.FindPath(newTarget, Home, AllGrass(), isLandUnit: true, isRiver)!;
            var outHours = HexPathfinder.CumulativeHours(outPath, AllGrass(), speed, isRiver: isRiver);
            var backHours = HexPathfinder.CumulativeHours(backPath, AllGrass(), speed, isRiver: isRiver);
            return (outHours[^1] + backHours[^1]) * upkeepPerHour;
        }

        var neededWithoutRiver = RoundTripFood(null);
        var neededWithRiver = RoundTripFood(IsRiver);
        Assert.True(neededWithRiver > neededWithoutRiver, "expected the river wall to actually raise the round-trip cost");

        // ProvisionsAt(arrivesAt) burns upkeep for the outbound leg already
        // flown to (2, 0), so the loaded Provisions has to cover that burn on
        // top of the round trip we are actually gating on.
        var outboundHours = (arrivesAt - ((ArmyLocation.InTransit)army.Location).Movement.DepartedAt).TotalHours;
        var toppedUp = army with { Provisions = neededWithoutRiver + (upkeepPerHour * outboundHours) };

        var withoutRiver = Army.RetargetFounding(toppedUp, newTarget, arrivesAt, Home, AllGrass());
        Assert.True(withoutRiver.Accepted, $"expected accept, got {withoutRiver.Rejection}");

        var withRiver = Army.RetargetFounding(toppedUp, newTarget, arrivesAt, Home, AllGrass(), isRiver: IsRiver);
        Assert.Equal(RetargetFoundingRejection.InsufficientProvisionsForRoundTrip, withRiver.Rejection);
    }

    [Fact]
    public void RetargetFounding_is_rejected_for_a_hex_that_is_not_foundable()
    {
        var army = DispatchFound(Found(), new HexCoord(10, 0)).Army!;
        var newTarget = new HexCoord(3, 3);

        var result = Army.RetargetFounding(army, newTarget, T0.AddMinutes(30), Home, AllGrass(), isHexFoundable: hex => hex != newTarget);

        Assert.Equal(RetargetFoundingRejection.TargetHexNotFoundable, result.Rejection);
    }

    [Theory]
    [InlineData(Terrain.Grass, true)]
    [InlineData(Terrain.Sand, true)]
    [InlineData(Terrain.Forest, false)]
    [InlineData(Terrain.Bog, false)]
    public void RetargetFounding_by_land_is_accepted_only_on_grass_or_sand(Terrain ground, bool accepted)
    {
        var army = DispatchFound(Found(), new HexCoord(10, 0)).Army!;
        var newTarget = new HexCoord(3, 3);

        var result = Army.RetargetFounding(
            army, newTarget, T0.AddMinutes(30), Home, hex => hex == newTarget ? ground : Terrain.Grass, isHexFoundable: _ => true);

        Assert.Equal(accepted, result.Accepted);
        if (!accepted)
        {
            Assert.Equal(RetargetFoundingRejection.TargetGroundNotFoundable, result.Rejection);
        }
    }

    // ---- a field order that founds ----

    /// <summary>A Move army carrying <paramref name="stacks"/>, out from home and standing on its destination (the spot a field order starts from).</summary>
    private static Army StandingWith(params UnitStack[] stacks)
    {
        var settlement = Found(garrison: stacks);
        var decision = TestArmy.PlanDispatch(settlement, stacks, 100, [], new HexCoord(4, 0), T0, Guid.CreateVersion7(), AllGrass());
        Assert.True(decision.Accepted, $"setup dispatch refused: {decision.Rejection}");
        var army = decision.Army!;
        return army.SettleTo(((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt.AddMinutes(1)).Army;
    }

    private static DateTimeOffset Later(Army army) => ((ArmyLocation.InTransit)army.Location).Movement.ArrivesAt.AddMinutes(5);

    private static FieldOrderResult FoundOrder(
        Army army, HexCoord? target = null, IReadOnlyList<UnitStack>? units = null,
        Func<HexCoord, bool>? isHexFoundable = null, bool renownAndSlotAllowed = true) =>
        Army.PlanFieldOrder(
            army, [], target ?? new HexCoord(8, 0), army.Home, Later(army), AllGrass(), isPremium: false,
            mission: ArmyMission.Found, requestedUnits: units, splitArmyId: Guid.CreateVersion7(),
            isHexFoundable: isHexFoundable, renownAndSlotAllowed: renownAndSlotAllowed);

    [Fact]
    public void A_standing_army_with_five_settlers_takes_a_found_order_for_the_whole_army()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5));

        var result = FoundOrder(army);

        Assert.True(result.Accepted, result.Rejection.ToString());
        Assert.Equal(ArmyMission.Found, result.Army!.Mission);
        Assert.Equal(army.Id, result.Army.Id);
        Assert.Null(result.Remainder);
        Assert.Equal(new HexCoord(8, 0), ((ArmyLocation.InTransit)result.Army.Location).Movement.Path[^1]);
    }

    [Fact]
    public void A_split_with_six_settlers_founds_with_five_and_the_sixth_garrisons_the_new_settlement()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 6), new UnitStack(UnitType.Spearman, 4));

        var result = FoundOrder(army, units: [new UnitStack(UnitType.Settler, 6), new UnitStack(UnitType.Spearman, 1)]);

        Assert.True(result.Accepted, result.Rejection.ToString());
        Assert.NotEqual(army.Id, result.Army!.Id);
        Assert.Equal(army.Id, result.Remainder!.Id);
        Assert.Equal(3, result.Remainder.Stacks.Single(s => s.Type == UnitType.Spearman).Count);

        var arrival = Army.PlanFoundingArrival(result.Army, Later(result.Army), targetStillFoundable: true);
        Assert.True(arrival.ShouldFound);
        Assert.Equal(1, arrival.GarrisonForNewSettlement.Single(s => s.Type == UnitType.Settler).Count);
        Assert.Equal(1, arrival.GarrisonForNewSettlement.Single(s => s.Type == UnitType.Spearman).Count);
    }

    [Fact]
    public void Exactly_five_settlers_are_used_up_at_arrival_and_none_are_left_over()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Spearman, 2));
        var ordered = FoundOrder(army).Army!;

        var arrival = Army.PlanFoundingArrival(ordered, Later(ordered), targetStillFoundable: true);

        Assert.True(arrival.ShouldFound);
        Assert.DoesNotContain(arrival.GarrisonForNewSettlement, s => s.Type == UnitType.Settler);
        Assert.Equal(2, arrival.GarrisonForNewSettlement.Single(s => s.Type == UnitType.Spearman).Count);
    }

    [Fact]
    public void A_convoy_that_lost_settlers_on_the_way_does_not_found()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5));
        var ordered = FoundOrder(army).Army!;
        var depleted = ordered with { Stacks = [new UnitStack(UnitType.Settler, 4)] };

        var arrival = Army.PlanFoundingArrival(depleted, Later(ordered), targetStillFoundable: true);

        Assert.True(arrival.Arrived);
        Assert.False(arrival.ShouldFound);
    }

    [Fact]
    public void A_found_order_with_fewer_than_five_settlers_leaving_is_refused()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 6), new UnitStack(UnitType.Spearman, 4));

        var result = FoundOrder(army, units: [new UnitStack(UnitType.Settler, 4), new UnitStack(UnitType.Spearman, 4)]);

        Assert.Equal(FieldOrderRejection.WrongSettlerCount, result.Rejection);
    }

    [Fact]
    public void A_found_order_without_the_renown_or_a_free_slot_is_refused()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5));

        Assert.Equal(
            FieldOrderRejection.RenownOrSettlementSlotRequirementNotMet,
            FoundOrder(army, renownAndSlotAllowed: false).Rejection);
    }

    [Fact]
    public void A_found_order_at_a_hex_that_is_not_foundable_is_refused()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5));
        var target = new HexCoord(8, 0);

        var result = FoundOrder(army, target, isHexFoundable: hex => hex != target);

        Assert.Equal(FieldOrderRejection.TargetHexNotFoundable, result.Rejection);
    }

    [Theory]
    [InlineData(Terrain.Grass, true)]
    [InlineData(Terrain.Sand, true)]
    [InlineData(Terrain.Forest, false)]
    [InlineData(Terrain.Mountain, false)]
    [InlineData(Terrain.Bog, false)]
    public void A_found_order_by_land_is_accepted_only_on_grass_or_sand(Terrain ground, bool accepted)
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5));
        var target = new HexCoord(8, 0);

        var result = Army.PlanFieldOrder(
            army, [], target, army.Home, Later(army), hex => hex == target ? ground : Terrain.Grass, isPremium: false,
            mission: ArmyMission.Found, requestedUnits: null, splitArmyId: Guid.CreateVersion7(),
            isHexFoundable: _ => true, renownAndSlotAllowed: true);

        Assert.Equal(accepted, result.Accepted);
        if (!accepted)
        {
            Assert.Equal(FieldOrderRejection.TargetGroundNotFoundable, result.Rejection);
        }
    }

    [Fact]
    public void A_standing_fleet_with_settlers_ordered_to_grass_is_refused_for_the_ground()
    {
        var land = StandingWith(new UnitStack(UnitType.Settler, 5));
        var fleet = land with { Stacks = [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Karve, 1)] };
        var target = new HexCoord(8, 0);

        var result = Army.PlanFieldOrder(
            fleet, [], target, fleet.Home, Later(fleet), hex => hex == target ? Terrain.Grass : Terrain.Sea, isPremium: false,
            mission: ArmyMission.Found, requestedUnits: null, splitArmyId: Guid.CreateVersion7(),
            isHexFoundable: _ => true, renownAndSlotAllowed: true);

        Assert.Equal(FieldOrderRejection.TargetGroundNotFoundable, result.Rejection);
    }

    [Fact]
    public void A_fleet_split_that_takes_the_ships_along_is_still_a_fleet_and_refused_on_grass()
    {
        var land = StandingWith(new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Spearman, 1));
        var fleet = land with { Stacks = [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Karve, 2), new UnitStack(UnitType.Spearman, 1)] };
        var target = new HexCoord(8, 0);

        var result = Army.PlanFieldOrder(
            fleet, [], target, fleet.Home, Later(fleet), hex => hex == target ? Terrain.Grass : Terrain.Sea, isPremium: false,
            mission: ArmyMission.Found, requestedUnits: [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Karve, 1)],
            splitArmyId: Guid.CreateVersion7(), isHexFoundable: _ => true, renownAndSlotAllowed: true);

        Assert.Equal(FieldOrderRejection.TargetGroundNotFoundable, result.Rejection);
    }

    [Fact]
    public void Settlers_cannot_leave_a_fleet_without_ships_since_they_would_have_no_slots()
    {
        var land = StandingWith(new UnitStack(UnitType.Settler, 5));
        var fleet = land with { Stacks = [new UnitStack(UnitType.Settler, 5), new UnitStack(UnitType.Karve, 1)] };

        var result = FoundOrder(fleet, units: [new UnitStack(UnitType.Settler, 5)]);

        Assert.Equal(FieldOrderRejection.InsufficientShipCapacity, result.Rejection);
    }

    [Fact]
    public void An_army_without_a_home_cannot_found()
    {
        var army = StandingWith(new UnitStack(UnitType.Settler, 5)) with { SettlementId = null };

        var result = FoundOrder(army);

        Assert.Equal(FieldOrderRejection.FoundingRequiresHome, result.Rejection);
    }
}
