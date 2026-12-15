using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public class ShrineCatalogueTests
{
    [Theory]
    [InlineData(1, 0.10)]
    [InlineData(2, 0.13)]
    [InlineData(5, 0.22)]
    [InlineData(10, 0.22)] // Levels past MaxEffectLevel keep the level-5 favour.
    public void Favour_scales_with_level_and_caps_at_MaxEffectLevel(int level, double expectedBonus)
    {
        var favour = ShrineCatalogue.Favour(GodType.Thor, level);

        Assert.Equal(expectedBonus, favour.LandAttackBonus, 6);
        Assert.Equal(0, favour.ShipAttackBonus, 6);
        Assert.True(favour.ProductionBonus == ResourceAmounts.Zero);
        Assert.Equal(0, favour.StorageBonus, 6);
    }

    [Theory]
    [InlineData(1, 0.02, 2)]
    [InlineData(3, 0.06, 6)]
    [InlineData(5, 0.10, 10)]
    [InlineData(9, 0.10, 10)] // Levels past MaxEffectLevel keep the level-5 favour.
    public void Odin_grants_wisdom_and_ravens_per_level_and_nothing_else(int level, double wisdom, int ravens)
    {
        var favour = ShrineCatalogue.Favour(GodType.Odin, level);

        Assert.Equal(wisdom, favour.BuildTimeReduction, 6);
        Assert.Equal(ravens, favour.VisionBonusRings);
        Assert.True(favour.ProductionBonus == ResourceAmounts.Zero);
        Assert.Equal(0, favour.StorageBonus, 6);
        Assert.Equal(0, favour.LandAttackBonus, 6);
        Assert.Equal(0, favour.ShipAttackBonus, 6);
    }

    [Fact]
    public void Only_odin_grants_wisdom_or_ravens()
    {
        foreach (var god in new[] { GodType.Thor, GodType.Freyja, GodType.Ullr, GodType.Njord })
        {
            var favour = ShrineCatalogue.Favour(god, 5);
            Assert.Equal(0, favour.BuildTimeReduction, 6);
            Assert.Equal(0, favour.VisionBonusRings);
        }
    }

    [Fact]
    public void The_stacking_cap_leaves_wisdom_and_ravens_alone()
    {
        var capped = ShrineCatalogue.Favour(GodType.Odin, 5).Capped(0.5, 0.5, 0.5);

        Assert.Equal(0.10, capped.BuildTimeReduction, 6);
        Assert.Equal(10, capped.VisionBonusRings);
    }

    [Fact]
    public void Thor_boosts_land_attack_only()
    {
        var favour = ShrineCatalogue.Favour(GodType.Thor, 1);

        Assert.Equal(0.10, favour.LandAttackBonus, 6);
        Assert.Equal(0, favour.ShipAttackBonus, 6);
        Assert.True(favour.ProductionBonus == ResourceAmounts.Zero);
        Assert.Equal(0, favour.StorageBonus, 6);
    }

    [Fact]
    public void Freyja_boosts_food_only()
    {
        var favour = ShrineCatalogue.Favour(GodType.Freyja, 1);

        Assert.Equal(0.10, favour.ProductionBonus.Food, 6);
        Assert.Equal(0, favour.ProductionBonus.Wood, 6);
        Assert.Equal(0, favour.ProductionBonus.Stone, 6);
    }

    [Fact]
    public void Ullr_boosts_wood_only()
    {
        var favour = ShrineCatalogue.Favour(GodType.Ullr, 1);

        Assert.Equal(0.10, favour.ProductionBonus.Wood, 6);
        Assert.Equal(0, favour.ProductionBonus.Stone, 6);
        Assert.Equal(0, favour.ProductionBonus.Food, 6);
        Assert.Equal(0, favour.StorageBonus, 6);
    }

    [Fact]
    public void Njord_boosts_ship_attack_only()
    {
        var favour = ShrineCatalogue.Favour(GodType.Njord, 1);

        Assert.Equal(0.10, favour.ShipAttackBonus, 6);
        Assert.Equal(0, favour.LandAttackBonus, 6);
        Assert.True(favour.ProductionBonus == ResourceAmounts.Zero);
        Assert.Equal(0, favour.StorageBonus, 6);
    }
}

public class SettlementShrineTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Centre = new(0, 0);
    private static readonly HexCoord ShrineHex = new(1, 0);

    /// <summary>A settlement with a Longhouse (Lv 3, so a shrine may stand) and a placed shrine.</summary>
    private static Settlement FoundWithShrine(BuildingType shrineType, int shrineLevel, double stock = 100_000)
    {
        var placed = new[] { (BuildingType.Longhouse, 3), (shrineType, shrineLevel) };
        var (production, capacity) = BuildingCatalogue.Totals(placed);

        return new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = Centre,
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 3),
                new PlacedBuilding(ShrineHex, shrineType, shrineLevel),
            ],
            Resources = ResourcePool.Create(ResourceAmounts.Uniform(stock), production, capacity, T0),
        };
    }

    [Fact]
    public void A_shrines_own_favour_boosts_totals()
    {
        var settlement = FoundWithShrine(BuildingType.ShrineOfUllr, 1);
        var (baseProduction, _) = BuildingCatalogue.Totals(
        [
            (BuildingType.Longhouse, 3),
            (BuildingType.ShrineOfUllr, 1),
        ]);
        var favour = ShrineCatalogue.Favour(GodType.Ullr, 1);

        var (production, _) = settlement.CurrentTotals();

        Assert.Equal(baseProduction.Wood * (1 + favour.ProductionBonus.Wood), production.Wood, 6);
        // Stone and Food are not in Ullr's domain — untouched by the shrine.
        Assert.Equal(baseProduction.Stone, production.Stone, 6);
        Assert.Equal(baseProduction.Food, production.Food, 6);
    }

    [Fact]
    public void An_unbuilt_shrines_foundation_stub_grants_no_favour()
    {
        var withStub = FoundWithShrine(BuildingType.ShrineOfThor, 0);
        var withoutShrine = FoundWithShrine(BuildingType.ShrineOfThor, 0) with
        {
            Buildings = [.. withStub.Buildings.Where(b => b.Coord != ShrineHex)],
        };

        var (stubProduction, _) = withStub.CurrentTotals();
        var (noShrineProduction, _) = withoutShrine.CurrentTotals();

        Assert.Equal(noShrineProduction.Wood, stubProduction.Wood, 6);
    }

    [Fact]
    public void SettleTo_carries_shrine_favour_into_the_persisted_rate()
    {
        var settlement = FoundWithShrine(BuildingType.ShrineOfUllr, 1);
        var order = settlement.PlanBuild(BuildingType.Lumberjack, new HexCoord(2, 0), Terrain.Forest, T0, Guid.CreateVersion7());
        Assert.True(order.Accepted);
        var queued = settlement.Enqueue(order.Order!, T0);

        var settled = queued.SettleTo(order.Order!.CompletesAt!.Value).Settlement;

        var (expectedProduction, _) = settled.CurrentTotals();
        Assert.Equal(expectedProduction.Wood, settled.Resources.RatePerHour.Wood, 6);
    }

    [Fact]
    public void A_Thor_shrine_boosts_land_attack_bonus_percent_only()
    {
        var settlement = FoundWithShrine(BuildingType.ShrineOfThor, 1);

        Assert.Equal(10, settlement.AttackBonusPercent(UnitClass.Infantry), 6);
        Assert.Equal(0, settlement.AttackBonusPercent(UnitClass.Ship), 6);

        // Thor no longer touches production or storage — that domain moved
        // entirely to attack.
        var (production, capacity) = settlement.CurrentTotals();
        var (baseProduction, baseCapacity) = BuildingCatalogue.Totals(
        [
            (BuildingType.Longhouse, 3),
            (BuildingType.ShrineOfThor, 1),
        ]);
        Assert.Equal(baseProduction.Wood, production.Wood, 6);
        Assert.Equal(baseCapacity.Wood, capacity.Wood, 6);
    }

    [Fact]
    public void A_Njord_shrine_boosts_ship_attack_bonus_percent_only()
    {
        var settlement = FoundWithShrine(BuildingType.ShrineOfNjord, 1);

        Assert.Equal(10, settlement.AttackBonusPercent(UnitClass.Ship), 6);
        Assert.Equal(0, settlement.AttackBonusPercent(UnitClass.Infantry), 6);

        // Njörd no longer touches storage or production — that domain moved
        // entirely to ship attack.
        var (production, capacity) = settlement.CurrentTotals();
        var (baseProduction, baseCapacity) = BuildingCatalogue.Totals(
        [
            (BuildingType.Longhouse, 3),
            (BuildingType.ShrineOfNjord, 1),
        ]);
        Assert.Equal(baseProduction.Wood, production.Wood, 6);
        Assert.Equal(baseCapacity.Wood, capacity.Wood, 6);
    }

    [Fact]
    public void A_level_5_Thor_shrine_gives_the_full_land_attack_bonus()
    {
        var settlement = FoundWithShrine(BuildingType.ShrineOfThor, 5);

        Assert.Equal(22, settlement.AttackBonusPercent(UnitClass.Infantry), 6);
    }
}
