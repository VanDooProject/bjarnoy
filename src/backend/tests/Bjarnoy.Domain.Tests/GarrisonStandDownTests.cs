using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>The units in the tower and dock spots of a settlement that ends with its Longhouse stand on those buildings' hexes as armies.</summary>
public sealed class GarrisonStandDownTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Centre = new(0, 0);
    private static readonly HexCoord TowerA = new(2, 0);
    private static readonly HexCoord TowerB = new(-2, 1);

    private static Settlement Ended(double food, params SpotStack[] stacks)
    {
        var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 1)]);
        return new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Ended",
            Centre = Centre,
            Buildings = [new PlacedBuilding(Centre, BuildingType.Longhouse, 1), new PlacedBuilding(TowerA, BuildingType.Tower, 1)],
            SpotStacks = stacks,
            Resources = ResourcePool.Create(new ResourceAmounts(Wood: 0, Stone: 0, Food: food, Iron: 0), production, capacity, T0),
        };
    }

    [Fact]
    public void Each_tower_spot_becomes_one_army_standing_on_its_hex_and_the_centre_is_left_alone()
    {
        var state = Ended(
            100,
            new SpotStack(Centre, UnitType.Spearman, 4),
            new SpotStack(TowerB, UnitType.Bowman, 2),
            new SpotStack(TowerA, UnitType.Spearman, 3),
            new SpotStack(TowerA, UnitType.Bowman, 1));
        var settlementId = state.Id;

        var armies = GarrisonStandDown.Armies(settlementId, state, Centre, T0);

        Assert.Equal([TowerB, TowerA], armies.Select(a => a.HomeSpot).OrderBy(h => h.Q).ToArray());
        var atA = armies.Single(a => a.HomeSpot == TowerA);
        Assert.Equal(4, atA.Stacks.Sum(s => s.Count));
        Assert.Equal(settlementId, atA.SettlementId);
        var location = Assert.IsType<ArmyLocation.InTransit>(atA.Location);
        Assert.True(location.Movement.IsStranded);
        Assert.Equal(TowerA, location.Movement.PositionAt(T0));
        Assert.DoesNotContain(armies, a => a.Stacks.Any(s => s.Type == UnitType.Spearman && s.Count == 4));
    }

    [Fact]
    public void Nothing_stands_down_when_only_the_centre_holds_units()
    {
        var state = Ended(100, new SpotStack(Centre, UnitType.Spearman, 4));

        Assert.Empty(GarrisonStandDown.Armies(state.Id, state, Centre, T0));
    }

    [Fact]
    public void The_armies_share_the_settlements_food_up_to_what_they_carry()
    {
        var state = Ended(0, new SpotStack(TowerA, UnitType.Spearman, 3));
        Assert.Equal(0, Assert.Single(GarrisonStandDown.Armies(state.Id, state, Centre, T0)).Provisions);

        var fed = Ended(1_000_000, new SpotStack(TowerA, UnitType.Spearman, 3));
        var army = Assert.Single(GarrisonStandDown.Armies(fed.Id, fed, Centre, T0));
        Assert.Equal(army.TotalFoodCarryCapacity, army.Provisions);
    }
}
