using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public class BuildingCatalogueTests
{
    [Fact]
    public void Every_type_has_a_definition_at_every_level()
    {
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
            {
                var definition = BuildingCatalogue.TryGet(type, level);

                Assert.NotNull(definition);
                Assert.Equal(type, definition.Type);
                Assert.Equal(level, definition.Level);
                Assert.True(definition.Cost.IsNonNegative);
                // The beach camp is set down by a camp builder, not built: it has no build time.
                Assert.True(type == BuildingType.BeachCamp || definition.BuildDuration > TimeSpan.Zero);
            }
        }
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(26)] // Farm tops out at 25
    public void Levels_outside_the_range_have_no_definition(int level)
    {
        Assert.Null(BuildingCatalogue.TryGet(BuildingType.Farm, level));
        Assert.Throws<ArgumentOutOfRangeException>(
            () => BuildingCatalogue.Get(BuildingType.Farm, level));
    }

    /// <summary>
    /// The Longhouse only grows the realm until towers exist: radius 2 at
    /// level 1, 3 from level 2 on, and it stops there. The frontend mirrors
    /// this in <c>shoreline.ts</c>'s <c>claimRadiusForLevel</c> (a mismatch
    /// once let a tile render as "inside the realm" that the backend then
    /// rejected with <c>HexNotInSettlement</c>), so this is the one place
    /// either side's number can drift from the other.
    /// </summary>
    [Theory]
    [InlineData(1, 2)]
    [InlineData(2, 3)]
    [InlineData(3, 3)]
    [InlineData(4, 3)]
    [InlineData(10, 3)]
    [InlineData(30, 3)]
    public void Longhouse_ClaimRadius_is_2_at_level_1_and_3_from_level_2_on(int level, int expectedRadius)
    {
        Assert.Equal(expectedRadius, BuildingCatalogue.Get(BuildingType.Longhouse, level).ClaimRadius);
        Assert.Equal(expectedRadius, Settlement.ClaimRadiusForLonghouseLevel(level));
    }

    [Theory]
    [InlineData(1, 1)]
    [InlineData(2, 2)]
    [InlineData(3, 3)]
    [InlineData(5, 5)]
    public void Tower_ClaimRadius_grows_one_hex_per_level_starting_at_level_1(int level, int expectedRadius)
    {
        Assert.Equal(expectedRadius, BuildingCatalogue.Get(BuildingType.Tower, level).ClaimRadius);
    }

    [Fact]
    public void Only_longhouse_and_tower_contribute_a_claim_radius()
    {
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            if (type is BuildingType.Longhouse or BuildingType.Tower) continue;

            for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
            {
                Assert.Equal(0, BuildingCatalogue.Get(type, level).ClaimRadius);
            }
        }
    }

    /// <summary>
    /// Regression coverage: <see cref="Settlement.ClaimRadiusForLonghouseLevel"/>
    /// and <see cref="Settlement.TowerClaimRadius"/> both moved from a plain
    /// arithmetic formula (which never threw and never silently zeroed out)
    /// to a <see cref="BuildingCatalogue.Get"/> lookup, which throws outside
    /// <c>[1, MaxLevel]</c>/returns <see langword="null"/> outside that
    /// range. A level from a raw DB row (a manual edit, or a future write
    /// path that bypasses <see cref="Settlement.PlanBuild"/>'s own
    /// validation — see <c>SettlementEntity.ToDomain</c>'s matching clamp)
    /// must still be handled defensively rather than crashing the caller or
    /// silently reporting a much smaller radius than the level actually
    /// earned.
    /// </summary>
    [Theory]
    [InlineData(31)] // Longhouse tops out at 30
    [InlineData(int.MaxValue)]
    public void ClaimRadiusForLonghouseLevel_clamps_a_too_high_level_instead_of_throwing(int longhouseLevel)
    {
        Assert.Equal(
            BuildingCatalogue.Get(BuildingType.Longhouse, 30).ClaimRadius,
            Settlement.ClaimRadiusForLonghouseLevel(longhouseLevel));
    }

    [Theory]
    [InlineData(6)] // Tower tops out at 5
    [InlineData(int.MaxValue)]
    public void TowerClaimRadius_clamps_a_too_high_level_instead_of_returning_zero(int towerLevel)
    {
        Assert.Equal(
            BuildingCatalogue.Get(BuildingType.Tower, 5).ClaimRadius,
            Settlement.TowerClaimRadius(towerLevel));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(int.MinValue)]
    public void TowerClaimRadius_is_zero_for_a_non_positive_level(int towerLevel)
    {
        Assert.Equal(0, Settlement.TowerClaimRadius(towerLevel));
    }

    [Theory]
    [InlineData(BuildingType.Lumberjack, Terrain.Forest, true)]
    [InlineData(BuildingType.Lumberjack, Terrain.Grass, false)]
    [InlineData(BuildingType.Quarry, Terrain.Mountain, true)]
    [InlineData(BuildingType.Quarry, Terrain.Forest, false)]
    [InlineData(BuildingType.Farm, Terrain.Grass, true)]
    [InlineData(BuildingType.Farm, Terrain.Mountain, false)]
    [InlineData(BuildingType.PumpkinFarm, Terrain.Grass, true)]
    [InlineData(BuildingType.PumpkinFarm, Terrain.Mountain, false)]
    [InlineData(BuildingType.Tower, Terrain.Sand, true)]
    [InlineData(BuildingType.Tower, Terrain.Grass, true)]
    [InlineData(BuildingType.Tower, Terrain.Forest, true)]
    [InlineData(BuildingType.Tower, Terrain.Mountain, false)]
    [InlineData(BuildingType.Sawmill, Terrain.Grass, true)]
    [InlineData(BuildingType.Sawmill, Terrain.Forest, false)]
    [InlineData(BuildingType.ShrineOfThor, Terrain.Grass, true)]
    [InlineData(BuildingType.ShrineOfThor, Terrain.Sand, false)]
    [InlineData(BuildingType.ShrineOfThor, Terrain.Forest, false)]
    [InlineData(BuildingType.ShrineOfThor, Terrain.Mountain, false)]
    [InlineData(BuildingType.ShrineOfFreyja, Terrain.Grass, true)]
    [InlineData(BuildingType.ShrineOfFreyja, Terrain.Sand, false)]
    [InlineData(BuildingType.ShrineOfUllr, Terrain.Forest, true)]
    [InlineData(BuildingType.ShrineOfUllr, Terrain.Grass, false)]
    [InlineData(BuildingType.ShrineOfUllr, Terrain.Sand, false)]
    public void Producers_are_gated_to_their_terrain(BuildingType type, Terrain terrain, bool allowed)
    {
        // This is the rule the legacy AllowedTiles list encoded by holding a
        // throwaway `new ForestTile()` and comparing reflected type names.
        Assert.Equal(allowed, BuildingCatalogue.Get(type, 1).AllowsTerrain(terrain));
    }

    [Theory]
    [InlineData(BuildingType.StorageHouse)]
    [InlineData(BuildingType.SiegeWorkshop)]
    public void Anchor_and_support_buildings_are_gated_to_grass(BuildingType type)
    {
        var definition = BuildingCatalogue.Get(type, 1);

        Assert.True(definition.AllowsTerrain(Terrain.Grass));
        Assert.False(definition.AllowsTerrain(Terrain.Sand));
        Assert.False(definition.AllowsTerrain(Terrain.Mountain));
        Assert.False(definition.AllowsTerrain(Terrain.Forest));
        Assert.False(definition.AllowsTerrain(Terrain.Sea));
    }

    [Fact]
    public void The_longhouse_stands_on_grass_or_shore_sand_only()
    {
        var definition = BuildingCatalogue.Get(BuildingType.Longhouse, 1);

        Assert.True(definition.AllowsTerrain(Terrain.Grass));
        Assert.True(definition.AllowsTerrain(Terrain.Sand));
        Assert.False(definition.AllowsTerrain(Terrain.Mountain));
        Assert.False(definition.AllowsTerrain(Terrain.Forest));
        Assert.False(definition.AllowsTerrain(Terrain.Sea));
    }

    [Theory]
    [InlineData(BuildingType.ArcheryRange)]
    [InlineData(BuildingType.Barracks)]
    public void The_archery_range_siege_workshop_and_barracks_are_gated_to_grass(BuildingType type)
    {
        var definition = BuildingCatalogue.Get(type, 1);

        Assert.True(definition.AllowsTerrain(Terrain.Grass));
        Assert.False(definition.AllowsTerrain(Terrain.Sand));
        Assert.False(definition.AllowsTerrain(Terrain.Mountain));
        Assert.False(definition.AllowsTerrain(Terrain.Forest));
        Assert.False(definition.AllowsTerrain(Terrain.Sea));
    }

    [Theory]
    [InlineData(BuildingType.FishingHut)]
    [InlineData(BuildingType.Harbour)]
    [InlineData(BuildingType.ShrineOfNjord)]
    public void The_fishing_hut_harbour_and_shrine_of_njord_require_coastal_water_instead_of_a_land_terrain(BuildingType type)
    {
        var definition = BuildingCatalogue.Get(type, 1);

        Assert.True(definition.RequiresCoastalWater);
    }

    [Fact]
    public void The_sawmill_requires_its_own_hex_to_be_a_straight_bend_or_bend60_river_tile()
    {
        var definition = BuildingCatalogue.Get(BuildingType.Sawmill, 1);

        Assert.NotNull(definition.RequiresRiverShape);
        Assert.Equal(
            new HashSet<RiverTileShape> { RiverTileShape.Straight, RiverTileShape.Bend, RiverTileShape.Bend60 },
            definition.RequiresRiverShape);
        Assert.DoesNotContain(RiverTileShape.Spring, definition.RequiresRiverShape);
        Assert.DoesNotContain(RiverTileShape.Confluence, definition.RequiresRiverShape);
        Assert.DoesNotContain(RiverTileShape.Mouth, definition.RequiresRiverShape);
        Assert.NotNull(definition.ExcludedRiverVariants);
        Assert.Equal(new HashSet<RiverVariant> { RiverVariant.Loop }, definition.ExcludedRiverVariants);
    }

    [Theory]
    [InlineData(BuildingType.Barracks)]
    public void Barracks_has_no_river_requirement(BuildingType type)
    {
        Assert.Null(BuildingCatalogue.Get(type, 1).RequiresRiverShape);
    }

    [Fact]
    public void The_great_storehouse_requires_a_level_25_storage_house_alongside_a_level_15_longhouse()
    {
        var definition = BuildingCatalogue.Get(BuildingType.GreatStorehouse, 1);

        Assert.Equal(15, definition.RequiredLonghouseLevel);
        var prerequisite = Assert.Single(definition.Prerequisites);
        Assert.Equal(BuildingType.StorageHouse, prerequisite.Type);
        Assert.Equal(25, prerequisite.Level);
    }

    [Theory]
    [InlineData(BuildingType.Barracks, BuildingType.Tower, 3)]
    [InlineData(BuildingType.Harbour, BuildingType.FishingHut, 3)]
    [InlineData(BuildingType.Shipyard, BuildingType.Harbour, 5)]
    [InlineData(BuildingType.ArcheryRange, BuildingType.Barracks, 5)]
    [InlineData(BuildingType.SiegeWorkshop, BuildingType.ArcheryRange, 3)]
    [InlineData(BuildingType.CartWorkshop, BuildingType.TownSquare, 3)]
    [InlineData(BuildingType.DruidHut, BuildingType.TownSquare, 5)]
    [InlineData(BuildingType.Smithy, BuildingType.Barracks, 10)]
    [InlineData(BuildingType.GreatStorehouse, BuildingType.StorageHouse, 25)]
    [InlineData(BuildingType.Sawmill, BuildingType.Lumberjack, 10)]
    [InlineData(BuildingType.CropMill, BuildingType.Farm, 10)]
    [InlineData(BuildingType.ShrineOfUllr, BuildingType.Sawmill, 5)]
    [InlineData(BuildingType.ShrineOfNjord, BuildingType.Harbour, 10)]
    [InlineData(BuildingType.ShrineOfThor, BuildingType.Smithy, 5)]
    public void The_catalogue_carries_the_agreed_prerequisites(
        BuildingType type, BuildingType required, int requiredLevel)
    {
        Assert.Contains(
            new BuildingPrerequisite(required, requiredLevel),
            BuildingCatalogue.Get(type, 1).Prerequisites);
    }

    [Fact]
    public void The_meadery_and_the_shrine_of_freyja_ask_for_a_different_feeder_per_soil()
    {
        Assert.Equal(
            [new BuildingPrerequisite(BuildingType.Farm, 5, SoilType.Wheat), new BuildingPrerequisite(BuildingType.PumpkinFarm, 5, SoilType.Pumpkin)],
            BuildingCatalogue.Get(BuildingType.Meadery, 1).Prerequisites);
        Assert.Equal(
            [new BuildingPrerequisite(BuildingType.CropMill, 5, SoilType.Wheat), new BuildingPrerequisite(BuildingType.PumpkinFarm, 15, SoilType.Pumpkin)],
            BuildingCatalogue.Get(BuildingType.ShrineOfFreyja, 1).Prerequisites);
    }

    [Theory]
    [InlineData(BuildingType.Farm, SoilType.Wheat)]
    [InlineData(BuildingType.CropMill, SoilType.Wheat)]
    [InlineData(BuildingType.PumpkinFarm, SoilType.Pumpkin)]
    public void A_soil_bound_building_names_its_soil_on_every_level(BuildingType type, SoilType soil)
    {
        for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
        {
            Assert.Equal(soil, BuildingCatalogue.Get(type, level).RequiredSoil);
        }
    }

    [Fact]
    public void Only_the_soil_bound_buildings_name_a_soil()
    {
        var bound = new HashSet<BuildingType> { BuildingType.Farm, BuildingType.CropMill, BuildingType.PumpkinFarm };
        foreach (var type in Enum.GetValues<BuildingType>())
        {
            if (BuildingCatalogue.TryGet(type, 1) is { } definition && !bound.Contains(type))
            {
                Assert.Null(definition.RequiredSoil);
            }
        }
    }

    [Theory]
    [InlineData(BuildingType.Lumberjack)]
    [InlineData(BuildingType.ReindeerHerder)]
    [InlineData(BuildingType.Quarry)]
    [InlineData(BuildingType.FishingHut)]
    [InlineData(BuildingType.Tower)]
    [InlineData(BuildingType.StorageHouse)]
    [InlineData(BuildingType.ClayBrickworks)]
    [InlineData(BuildingType.TownSquare)]
    public void The_tech_trees_roots_have_no_building_prerequisite(BuildingType type)
    {
        Assert.Empty(BuildingCatalogue.Get(type, 1).Prerequisites);
    }

    [Theory]
    [InlineData(BuildingType.Farm)]
    [InlineData(BuildingType.PumpkinFarm)]
    public void Farm_and_pumpkin_farm_need_a_level_3_reindeer_herder_at_longhouse_4(BuildingType type)
    {
        var definition = BuildingCatalogue.Get(type, 1);

        Assert.Equal(4, definition.RequiredLonghouseLevel);
        var prerequisite = Assert.Single(definition.Prerequisites);
        Assert.Equal(new BuildingPrerequisite(BuildingType.ReindeerHerder, 3), prerequisite);
    }

    [Fact]
    public void The_reindeer_herder_is_a_grass_food_producer_with_the_standard_producer_numbers()
    {
        var herder = BuildingCatalogue.Get(BuildingType.ReindeerHerder, 1);

        Assert.Equal(1, herder.RequiredLonghouseLevel);
        Assert.Equal(8, herder.ProductionPerHour.Food);
        Assert.Equal(0, herder.ProductionPerHour.Wood);
        Assert.Equal(new HashSet<Terrain> { Terrain.Grass }, herder.AllowedTerrain.ToHashSet());
        Assert.Equal(25, BuildingCatalogue.MaxLevelFor(BuildingType.ReindeerHerder));
        Assert.Contains(BuildingType.ReindeerHerder, BuildingCatalogue.StorageCappedProducers);
        Assert.Equal("reindeerherder", BuildingType.ReindeerHerder.ToWireName());
        Assert.Equal(28, (int)BuildingType.ReindeerHerder); // persisted ints must not shift
        Assert.Equal(TimeSpan.FromMinutes(1), herder.BuildDuration);
        Assert.True(Bjarnoy.Domain.Settlers.Quests.IsProducer(BuildingType.ReindeerHerder));
    }

    [Fact]
    public void The_quarry_gates_nothing()
    {
        // It needs a Mountain hex and WorldGenerator does not guarantee one
        // near a starting position, so anything behind it would be unreachable
        // rather than merely expensive.
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
            {
                Assert.DoesNotContain(
                    BuildingCatalogue.Get(type, level).Prerequisites,
                    p => p.Type == BuildingType.Quarry);
            }
        }
    }

    [Fact]
    public void Prerequisites_gate_only_the_first_level()
    {
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            for (var level = 2; level <= BuildingCatalogue.MaxLevelFor(type); level++)
            {
                Assert.Empty(BuildingCatalogue.Get(type, level).Prerequisites);
            }
        }
    }

    [Fact]
    public void Every_prerequisite_names_a_real_building_and_a_reachable_level()
    {
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            foreach (var prerequisite in BuildingCatalogue.Get(type, 1).Prerequisites)
            {
                Assert.NotEqual(type, prerequisite.Type);
                Assert.InRange(prerequisite.Level, 1, BuildingCatalogue.MaxLevelFor(prerequisite.Type));
                Assert.NotNull(BuildingCatalogue.TryGet(prerequisite.Type, prerequisite.Level));
            }
        }
    }

    [Fact]
    public void The_prerequisite_graph_has_no_cycles()
    {
        var visiting = new HashSet<BuildingType>();
        var settled = new HashSet<BuildingType>();

        void Walk(BuildingType type)
        {
            if (settled.Contains(type))
            {
                return;
            }

            Assert.True(visiting.Add(type), $"{type} sits on a prerequisite cycle.");
            foreach (var prerequisite in BuildingCatalogue.Get(type, 1).Prerequisites)
            {
                Walk(prerequisite.Type);
            }

            visiting.Remove(type);
            settled.Add(type);
        }

        foreach (var type in BuildingCatalogue.AllTypes)
        {
            Walk(type);
        }
    }

    [Fact]
    public void No_building_may_stand_on_open_sea()
    {
        foreach (var type in BuildingCatalogue.AllTypes)
        {
            Assert.False(BuildingCatalogue.Get(type, 1).AllowsTerrain(Terrain.Sea));
        }
    }

    [Fact]
    public void Cost_grows_with_level()
    {
        for (var level = 2; level <= BuildingCatalogue.MaxLevelFor(BuildingType.Farm); level++)
        {
            var previous = BuildingCatalogue.Get(BuildingType.Farm, level - 1);
            var current = BuildingCatalogue.Get(BuildingType.Farm, level);

            Assert.True(current.Cost.Wood > previous.Cost.Wood);
            Assert.True(current.BuildDuration > previous.BuildDuration);
        }
    }

    [Fact]
    public void Production_grows_geometrically_with_level()
    {
        var one = BuildingCatalogue.Get(BuildingType.Lumberjack, 1);
        var three = BuildingCatalogue.Get(BuildingType.Lumberjack, 3);

        // Increment-geometric: level 3 totals I1 · (1 + 1.2 + 1.2²).
        Assert.Equal(8, one.ProductionPerHour.Wood, 6);
        Assert.Equal(one.ProductionPerHour.Wood * (1 + 1.2 + 1.2 * 1.2), three.ProductionPerHour.Wood, 6);
    }

    [Fact]
    public void Totals_start_at_the_base_capacity_with_nothing_built()
    {
        var (production, capacity) = BuildingCatalogue.Totals([]);

        Assert.True(production.IsZero);
        Assert.Equal(BuildingCatalogue.BaseStorageCapacity, capacity);
    }

    [Fact]
    public void Totals_sum_production_and_capacity_over_what_stands()
    {
        var (production, capacity) = BuildingCatalogue.Totals(
        [
            (BuildingType.Longhouse, 1),
            (BuildingType.Lumberjack, 2),
            (BuildingType.StorageHouse, 1),
        ]);

        var expectedWood =
            BuildingCatalogue.Get(BuildingType.Longhouse, 1).ProductionPerHour.Wood
            + BuildingCatalogue.Get(BuildingType.Lumberjack, 2).ProductionPerHour.Wood;

        Assert.Equal(expectedWood, production.Wood, 6);
        Assert.True(capacity.Wood > BuildingCatalogue.BaseStorageCapacity.Wood);
    }

    private static readonly HexCoord Origin = new(0, 0);

    /// <summary>A terrain lookup returning <paramref name="matching"/> for the first <paramref name="count"/> of Origin's six neighbours, and Grass for the rest and everywhere else.</summary>
    private static Func<HexCoord, Terrain> TerrainWithMatchingNeighbours(Terrain matching, int count)
    {
        var boosted = Origin.Neighbours().Take(count).ToHashSet();
        return coord => boosted.Contains(coord) ? matching : Terrain.Grass;
    }

    [Fact]
    public void BoostMultiplier_is_neutral_when_terrainAt_is_null()
    {
        Assert.Equal(1.0, BuildingCatalogue.BoostMultiplier(BuildingType.Lumberjack, Origin, terrainAt: null));
    }

    [Fact]
    public void BoostMultiplier_is_neutral_for_a_building_with_no_boost_entry()
    {
        var allForest = TerrainWithMatchingNeighbours(Terrain.Forest, 6);

        Assert.Equal(1.0, BuildingCatalogue.BoostMultiplier(BuildingType.Farm, Origin, allForest));
    }

    [Theory]
    [InlineData(0, 1.0)]
    [InlineData(1, 1.10)]
    [InlineData(3, 1.30)]
    [InlineData(5, 1.50)]
    [InlineData(6, 1.50)] // capped at 5 matching neighbours' worth
    public void BoostMultiplier_scales_10_percent_per_matching_neighbour_up_to_the_cap(
        int matchingNeighbours, double expected)
    {
        var terrainAt = TerrainWithMatchingNeighbours(Terrain.Forest, matchingNeighbours);

        Assert.Equal(expected, BuildingCatalogue.BoostMultiplier(BuildingType.Lumberjack, Origin, terrainAt), 6);
    }

    [Theory]
    [InlineData(BuildingType.Lumberjack, Terrain.Forest)]
    [InlineData(BuildingType.Quarry, Terrain.Mountain)]
    [InlineData(BuildingType.FishingHut, Terrain.Sea)]
    public void BoostMultiplier_only_counts_each_buildings_own_matching_terrain(BuildingType type, Terrain matching)
    {
        var terrainAt = TerrainWithMatchingNeighbours(matching, 6);

        Assert.Equal(1.50, BuildingCatalogue.BoostMultiplier(type, Origin, terrainAt), 6);

        // A different terrain than the one this building matches gives no boost at all.
        var wrongTerrain = matching == Terrain.Forest ? Terrain.Mountain : Terrain.Forest;
        var noMatch = TerrainWithMatchingNeighbours(wrongTerrain, 6);
        Assert.Equal(1.0, BuildingCatalogue.BoostMultiplier(type, Origin, noMatch), 6);
    }

    [Fact]
    public void Totals_with_terrain_applies_the_boost_to_the_matching_producer_only()
    {
        var allForest = TerrainWithMatchingNeighbours(Terrain.Forest, 6);
        var lumberjack = new PlacedBuilding(Origin, BuildingType.Lumberjack, 2);
        var farm = new PlacedBuilding(new HexCoord(5, 5), BuildingType.Farm, 2);

        var (production, _) = BuildingCatalogue.Totals([lumberjack, farm], allForest);

        var expectedWood = BuildingCatalogue.Get(BuildingType.Lumberjack, 2).ProductionPerHour.Wood * 1.50;
        var expectedFood = BuildingCatalogue.Get(BuildingType.Farm, 2).ProductionPerHour.Food; // unboosted

        Assert.Equal(expectedWood, production.Wood, 6);
        Assert.Equal(expectedFood, production.Food, 6);
    }

    [Theory]
    [InlineData(BuildingType.Sawmill)]
    [InlineData(BuildingType.CropMill)]
    [InlineData(BuildingType.Hammerschmiede)]
    public void A_radius_boost_producer_has_no_production_of_its_own(BuildingType type)
    {
        for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
        {
            Assert.Equal(ResourceAmounts.Zero, BuildingCatalogue.Get(type, level).ProductionPerHour);
        }
    }

    [Theory]
    [InlineData(1, 5.0)]
    [InlineData(11, 55.0)]
    [InlineData(20, 100.0)]
    public void RadiusBoostPercent_is_linear_from_5_percent_at_level_1_to_100_percent_at_level_20(int level, double expected)
    {
        Assert.Equal(expected, BuildingCatalogue.RadiusBoostPercent(level), 6);
    }

    [Theory]
    [InlineData(1, 1)]
    [InlineData(4, 1)]
    [InlineData(5, 2)]
    [InlineData(8, 2)]
    [InlineData(9, 3)]
    [InlineData(16, 4)]
    [InlineData(17, 5)]
    [InlineData(20, 5)]
    public void RadiusBoostRange_grows_by_one_ring_every_four_levels(int level, int expectedRange)
    {
        Assert.Equal(expectedRange, BuildingCatalogue.RadiusBoostRange(level));
    }

    [Fact]
    public void A_sawmill_boosts_a_lumberjack_within_range_but_not_beyond_it()
    {
        // Level 1 Sawmill: range 1 (RadiusBoostRange), +5% (RadiusBoostPercent).
        var sawmill = new PlacedBuilding(Origin, BuildingType.Sawmill, 1);
        var inRange = new PlacedBuilding(Origin.Neighbours()[0], BuildingType.Lumberjack, 2);
        var beyondRange = new PlacedBuilding(new HexCoord(10, 10), BuildingType.Lumberjack, 2);

        var (production, _) = BuildingCatalogue.Totals([sawmill, inRange, beyondRange], terrainAt: null);

        var baseWood = BuildingCatalogue.Get(BuildingType.Lumberjack, 2).ProductionPerHour.Wood;
        var expectedWood = baseWood * 1.05 + baseWood; // boosted + unboosted
        Assert.Equal(expectedWood, production.Wood, 6);
    }

    [Fact]
    public void A_cropmill_boosts_farm_but_not_pumpkinfarm_within_range()
    {
        // A mill grinds grain — Farm's crop, not PumpkinFarm's (see
        // RadiusBoostTargets' own doc comment).
        var cropMill = new PlacedBuilding(Origin, BuildingType.CropMill, 1);
        var farm = new PlacedBuilding(Origin.Neighbours()[0], BuildingType.Farm, 2);
        var pumpkinFarm = new PlacedBuilding(Origin.Neighbours()[1], BuildingType.PumpkinFarm, 2);

        var (production, _) = BuildingCatalogue.Totals([cropMill, farm, pumpkinFarm], terrainAt: null);

        var expectedFood =
            BuildingCatalogue.Get(BuildingType.Farm, 2).ProductionPerHour.Food * 1.05
            + BuildingCatalogue.Get(BuildingType.PumpkinFarm, 2).ProductionPerHour.Food; // unboosted
        Assert.Equal(expectedFood, production.Food, 6);
    }

    [Fact]
    public void Multiple_radius_boosters_in_range_of_the_same_building_stack_additively()
    {
        // Both sawmills stand within one ring of the same lumberjack (though
        // not necessarily of each other) — their level-1 5% boosts stack.
        var lumberjackCoord = Origin.Neighbours()[0];
        var sawmillA = new PlacedBuilding(Origin, BuildingType.Sawmill, 1);
        var sawmillB = new PlacedBuilding(lumberjackCoord.Neighbours()[1], BuildingType.Sawmill, 1);
        var lumberjack = new PlacedBuilding(lumberjackCoord, BuildingType.Lumberjack, 1);

        var (production, _) = BuildingCatalogue.Totals([sawmillA, sawmillB, lumberjack], terrainAt: null);

        var baseWood = BuildingCatalogue.Get(BuildingType.Lumberjack, 1).ProductionPerHour.Wood;
        Assert.Equal(baseWood * 1.10, production.Wood, 6); // 5% + 5%, both sawmills in range
    }

    [Theory]
    [InlineData(BuildingType.Meadery, BuildingType.Farm, 5)]
    [InlineData(BuildingType.CropMill, BuildingType.Farm, 10)]
    [InlineData(BuildingType.CartWorkshop, BuildingType.TownSquare, 3)]
    [InlineData(BuildingType.Smithy, BuildingType.Barracks, 10)]
    [InlineData(BuildingType.DruidHut, BuildingType.TownSquare, 5)]
    public void A_new_building_carries_its_own_prerequisite(BuildingType type, BuildingType prerequisite, int level)
    {
        Assert.Contains(
            BuildingCatalogue.Get(type, 1).Prerequisites, p => p.Type == prerequisite && p.Level == level);
    }

    [Theory]
    [InlineData(BuildingType.CartWorkshop, 1)]
    [InlineData(BuildingType.Smithy, 1)]
    [InlineData(BuildingType.DruidHut, 1)]
    public void A_new_building_needs_exactly_its_own_prerequisites(BuildingType type, int expectedCount)
    {
        Assert.Equal(expectedCount, BuildingCatalogue.Get(type, 1).Prerequisites.Count);
    }

    [Fact]
    public void Smithy_unlocks_at_longhouse_15_and_needs_a_longhouse_as_high_as_its_own_level_after_that()
    {
        for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(BuildingType.Smithy); level++)
        {
            Assert.Equal(
                Math.Max(15, level), BuildingCatalogue.Get(BuildingType.Smithy, level).RequiredLonghouseLevel);
        }
    }

    [Theory]
    [InlineData(BuildingType.TownSquare)]
    [InlineData(BuildingType.ClayBrickworks)]
    public void A_new_building_with_no_cross_building_prerequisite_has_none(BuildingType type)
    {
        Assert.Empty(BuildingCatalogue.Get(type, 1).Prerequisites);
    }

    [Theory]
    [InlineData(BuildingType.Meadery, Terrain.Grass)]
    [InlineData(BuildingType.TownSquare, Terrain.Grass)]
    [InlineData(BuildingType.CropMill, Terrain.Grass)]
    [InlineData(BuildingType.DruidHut, Terrain.Forest)]
    [InlineData(BuildingType.ShrineOfUllr, Terrain.Forest)]
    [InlineData(BuildingType.CartWorkshop, Terrain.Grass)]
    [InlineData(BuildingType.ClayBrickworks, Terrain.Bog)]
    [InlineData(BuildingType.BogOreWorks, Terrain.Bog)]
    [InlineData(BuildingType.Hammerschmiede, Terrain.Bog)]
    public void A_new_land_building_only_allows_its_own_terrain(BuildingType type, Terrain allowed)
    {
        Assert.True(BuildingCatalogue.Get(type, 1).AllowsTerrain(allowed));
        foreach (var other in Enum.GetValues<Terrain>().Where(t => t != allowed && t.IsLand()))
        {
            Assert.False(BuildingCatalogue.Get(type, 1).AllowsTerrain(other));
        }
    }

    [Fact]
    public void Smithy_allows_grass_only()
    {
        var definition = BuildingCatalogue.Get(BuildingType.Smithy, 1);
        Assert.True(definition.AllowsTerrain(Terrain.Grass));
        Assert.False(definition.AllowsTerrain(Terrain.Sand));
        Assert.False(definition.AllowsTerrain(Terrain.Forest));
        Assert.False(definition.AllowsTerrain(Terrain.Mountain));
    }

    [Theory]
    [InlineData(BuildingType.ClayBrickworks)]
    public void A_new_producer_scales_geometrically_with_level(BuildingType type)
    {
        var one = BuildingCatalogue.Get(type, 1).ProductionPerHour;
        var three = BuildingCatalogue.Get(type, 3).ProductionPerHour;

        Assert.True(one.Wood + one.Stone + one.Food + one.Iron > 0);
        var sum = 1 + 1.2 + 1.2 * 1.2;
        Assert.Equal(one.Wood * sum, three.Wood, 6);
        Assert.Equal(one.Stone * sum, three.Stone, 6);
        Assert.Equal(one.Food * sum, three.Food, 6);
        Assert.Equal(one.Iron * sum, three.Iron, 6);
    }

    [Theory]
    [InlineData(BuildingType.TownSquare)]
    [InlineData(BuildingType.DruidHut)]
    [InlineData(BuildingType.Meadery)]
    [InlineData(BuildingType.Smithy)]
    public void TownSquare_and_DruidHut_produce_and_store_nothing_yet(BuildingType type)
    {
        // All four are placeholder buildings whose real mechanic (a
        // settler-cap boost, a rune/favour slot, a future morale boost, a
        // future troop-upgrade mechanic) doesn't exist yet — they're
        // buildable now purely ahead of that mechanic landing.
        for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(type); level++)
        {
            var definition = BuildingCatalogue.Get(type, level);
            Assert.Equal(ResourceAmounts.Zero, definition.ProductionPerHour);
            Assert.Equal(ResourceAmounts.Zero, definition.StorageCapacity);
        }
    }

    [Fact]
    public void CropMill_stands_on_a_straight_or_bend_river_tile()
    {
        var definition = BuildingCatalogue.Get(BuildingType.CropMill, 1);
        Assert.Equal(new HashSet<RiverTileShape> { RiverTileShape.Straight, RiverTileShape.Bend }, definition.RequiresRiverShape);
    }

    [Fact]
    public void CartWorkshop_is_purely_a_training_gate_with_no_storage_of_its_own()
    {
        for (var level = 1; level <= BuildingCatalogue.MaxLevelFor(BuildingType.CartWorkshop); level++)
        {
            var definition = BuildingCatalogue.Get(BuildingType.CartWorkshop, level);
            Assert.Equal(ResourceAmounts.Zero, definition.StorageCapacity);
            Assert.Equal(ResourceAmounts.Zero, definition.ProductionPerHour);
        }
    }
}

public class SettlementTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord Centre = new(0, 0);

    /// <summary>Regression: a settlement founded on sand (from the sea) had a Longhouse that every upgrade refused with TerrainNotAllowed.</summary>
    [Fact]
    public void A_longhouse_standing_on_sand_can_be_upgraded()
    {
        var settlement = Found(stock: 100_000);

        var decision = settlement.PlanBuild(BuildingType.Longhouse, Centre, Terrain.Sand, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, decision.Rejection.ToString());
        Assert.Equal(2, decision.Order!.TargetLevel);
    }

    /// <summary>
    /// A just-founded settlement: one longhouse, and a stock and capacity that
    /// are consistent with it. Capacity has to come from the catalogue rather
    /// than be invented, or the first completed building would recompute it
    /// downward and clamp the stock.
    /// </summary>
    private static Settlement Found(double stock = 400)
    {
        var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 1)]);

        return new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = Centre,
            Buildings = [new PlacedBuilding(Centre, BuildingType.Longhouse, 1)],
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(stock), production, capacity, T0),
        };
    }

    private static BuildOrder Plan(
        Settlement settlement, BuildingType type, HexCoord coord, Terrain terrain, DateTimeOffset now)
    {
        var decision = settlement.PlanBuild(type, coord, terrain, now, Guid.CreateVersion7());
        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        return decision.Order!;
    }

    [Fact]
    public void A_new_settlement_claims_a_radius_around_its_longhouse()
    {
        var settlement = Found();

        Assert.True(settlement.Claims(Centre));
        Assert.True(settlement.Claims(new HexCoord(1, 0)));
        Assert.False(settlement.Claims(new HexCoord(9, 0)));
    }

    [Fact]
    public void Settlement_ClaimRadius_reads_the_catalogues_ClaimRadius_for_its_longhouse_level()
    {
        var settlement = Found();

        Assert.Equal(BuildingCatalogue.Get(BuildingType.Longhouse, 1).ClaimRadius, settlement.ClaimRadius);
    }

    [Fact]
    public void The_claim_radius_grows_with_the_longhouse()
    {
        var small = Found();
        var large = small with
        {
            Buildings = [new PlacedBuilding(Centre, BuildingType.Longhouse, 6)],
        };

        Assert.True(large.ClaimRadius > small.ClaimRadius);
    }

    [Fact]
    public void A_tower_extends_the_claim_with_its_own_satellite_disc()
    {
        // Far enough from the centre that the centre disc alone (radius 1 at
        // longhouse level 1) never reaches it, but a level-4 tower sitting
        // just inside the centre disc's edge (TowerClaimRadius(4) == 4) does.
        var towerCoord = new HexCoord(1, 0);
        var farHex = new HexCoord(3, 0);
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 1),
                new PlacedBuilding(towerCoord, BuildingType.Tower, 4),
            ],
        };

        Assert.False(settlement.ClaimRadius >= Centre.DistanceTo(farHex));
        Assert.True(settlement.Claims(farHex));
    }

    [Fact]
    public void A_hex_beyond_every_disc_is_not_claimed()
    {
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 1),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.Tower, 4),
            ],
        };

        Assert.False(settlement.Claims(new HexCoord(50, 0)));
    }

    [Fact]
    public void A_tower_can_be_built_inside_another_towers_satellite_disc_chaining_is_allowed()
    {
        // Settlement.Claims is the settlement's one claim predicate — it
        // gates new building placement exactly the same as it answers
        // territory-facing reads elsewhere. A hex reachable only via an
        // existing tower's own satellite disc (not the centre disc) is still
        // claimed ground, so a second tower may legitimately go there —
        // chaining several towers this way, each one's disc opening up
        // ground for the next, is the actual intended mechanism behind
        // "a settlement with enough towers reads as an extended realm", not
        // a loophole. See Settlement.Claims's remarks.
        var firstTower = new HexCoord(1, 0);
        var settlement = Found() with
        {
            // Longhouse level 7, not 1: a new Tower needs a level-3 Longhouse,
            // and a second tower (one stands already) needs MaxTowers(LH) >= 2
            // — this test is about the claim check, not those two gates.
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 7), // ClaimRadius == 3
                new PlacedBuilding(firstTower, BuildingType.Tower, 10), // TowerClaimRadius(10) == 10
            ],
        };

        // Reachable only through the first tower's own satellite disc
        // (distance 5 from firstTower, distance 6 from Centre — outside the
        // centre disc's radius of 1), not through the centre disc itself.
        var farHex = new HexCoord(6, 0);
        Assert.True(Centre.DistanceTo(farHex) > settlement.ClaimRadius, "sanity: the centre disc alone should not reach this hex");
        Assert.True(settlement.Claims(farHex), "sanity: the union claim should already reach this hex via the first tower");

        var decision = settlement.PlanBuild(
            BuildingType.Tower, farHex, Terrain.Sand, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_level_zero_tower_stub_adds_no_extra_reach()
    {
        // Enqueue leaves a level-0 foundation stub in Buildings until the
        // build order completes (Settlement.Enqueue's own remarks) — that
        // stub must not itself widen the claim before the tower is finished.
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 1),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.Tower, 0),
            ],
        };

        Assert.Equal(0, Settlement.TowerClaimRadius(0));
        Assert.False(settlement.Claims(new HexCoord(3, 0)));
    }

    [Fact]
    public void Building_outside_the_claim_is_refused()
    {
        var settlement = Found();

        var decision = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(20, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.HexNotInSettlement, decision.Rejection);
    }

    [Fact]
    public void Building_on_a_giant_hex_is_refused_even_when_fully_claimed()
    {
        // The giant's whole 7-hex footprint sits well inside the settlement's
        // own claim (ClaimRadius at longhouse level 1 already reaches the
        // giant's anchor and every neighbour), so this is purely the
        // giant-occupied check, not a claim failure.
        var giantAnchor = new HexCoord(1, 0);
        var giants = new GiantIndex([new Giant(giantAnchor, "giantmountain", TileOrientation.E)]);
        var settlement = Found();

        Assert.True(settlement.Claims(giantAnchor), "sanity: the plain claim already reaches the giant hex");

        var decision = settlement.PlanBuild(
            BuildingType.ReindeerHerder, giantAnchor, Terrain.Grass, T0, Guid.CreateVersion7(),
            giants: giants);

        Assert.Equal(BuildRejection.HexOccupiedByGiant, decision.Rejection);
    }

    [Fact]
    public void A_settlement_only_claims_a_giant_hex_once_every_footprint_hex_is_covered()
    {
        // ClaimRadius at longhouse level 2 is 3 (see the ClaimRadius table
        // test above). The giant's anchor sits exactly on that disc's edge
        // (distance 3) and 4 of its 7 footprint hexes fall within it, but 3
        // of its neighbours (distance 4) fall just outside — so per the
        // territory rule none of its 7 hexes, anchor included, are claimed.
        var giantAnchor = new HexCoord(3, 0);
        var giants = new GiantIndex([new Giant(giantAnchor, "giantmountain", TileOrientation.E)]);
        var settlement = Found() with
        {
            Buildings = [new PlacedBuilding(Centre, BuildingType.Longhouse, 2)],
        };

        Assert.False(settlement.Claims(giantAnchor, giants));

        var decision = settlement.PlanBuild(
            BuildingType.ReindeerHerder, giantAnchor, Terrain.Grass, T0, Guid.CreateVersion7(),
            giants: giants);

        // PlanBuild refuses a giant hex unconditionally (HexOccupiedByGiant,
        // checked before the claim) — this settlement's partial coverage
        // (Claims(giantAnchor, giants) is false, asserted above) would have
        // produced HexNotInSettlement anyway, but the unconditional check is
        // what actually fires here.
        Assert.Equal(BuildRejection.HexOccupiedByGiant, decision.Rejection);
    }

    [Fact]
    public void A_towers_satellite_disc_can_complete_a_giant_enclosure_but_the_hex_stays_unbuildable()
    {
        // Longhouse at level 1 (ClaimRadius 2, centred on (0,0)) covers only
        // (2,0) and (2,-1)... of the giant-at-(3,0)'s 7 footprint hexes, not
        // (4,0) or (4,-1). A level-3 Tower at (1,1) - inside the longhouse's
        // reach, so connected - has radius 3 and covers every footprint hex,
        // completing the enclosure. Territory.Claims should read the giant as
        // claimed once both discs are unioned, but PlanBuild still refuses to
        // build directly on the giant hex itself: HexOccupiedByGiant is
        // unconditional, not claim-dependent.
        var giantAnchor = new HexCoord(3, 0);
        var giants = new GiantIndex([new Giant(giantAnchor, "giantmountain", TileOrientation.E)]);
        var towerCoord = new HexCoord(1, 1);
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 1),
                new PlacedBuilding(towerCoord, BuildingType.Tower, 3),
            ],
        };

        // Sanity: the longhouse disc alone does not fully cover the giant's
        // footprint (only the tower's disc adds the missing hexes).
        var longhouseOnlyDiscs = new[] { (Centre, Settlement.ClaimRadiusForLonghouseLevel(1)) };
        Assert.False(Territory.IsFullyCovered(longhouseOnlyDiscs, giants.TryGetGiant(giantAnchor, out var g) ? g : default));

        Assert.True(settlement.Claims(giantAnchor, giants), "the union of discs should fully cover the giant");

        var decision = settlement.PlanBuild(
            BuildingType.ReindeerHerder, giantAnchor, Terrain.Grass, T0, Guid.CreateVersion7(),
            giants: giants);

        Assert.Equal(BuildRejection.HexOccupiedByGiant, decision.Rejection);
    }

    [Fact]
    public void Building_on_an_endgame_site_hex_is_refused_even_when_claimed()
    {
        var wallHex = new HexCoord(1, 0);
        var towerHex = new HexCoord(0, 1);
        var sites = new EndgameSiteIndex([wallHex, towerHex]);
        var settlement = Found();

        Assert.True(settlement.Claims(wallHex) && settlement.Claims(towerHex), "sanity: the claim reaches both site hexes");

        foreach (var hex in new[] { wallHex, towerHex })
        {
            var refused = settlement.PlanBuild(
                BuildingType.ReindeerHerder, hex, Terrain.Grass, T0, Guid.CreateVersion7(), endgameSites: sites);
            Assert.Equal(BuildRejection.HexOccupiedByEndgameSite, refused.Rejection);
        }

        var elsewhere = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(-1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), endgameSites: sites);
        Assert.NotEqual(BuildRejection.HexOccupiedByEndgameSite, elsewhere.Rejection);

        var noIndex = settlement.PlanBuild(
            BuildingType.ReindeerHerder, wallHex, Terrain.Grass, T0, Guid.CreateVersion7());
        Assert.NotEqual(BuildRejection.HexOccupiedByEndgameSite, noIndex.Rejection);
    }

    [Fact]
    public void Building_on_a_camp_hex_is_refused_even_when_claimed()
    {
        var campHex = new HexCoord(1, 0);
        var camps = new CampIndex([new Camp(campHex, CampFamilies.Sealhaulout, 1, TileOrientation.E)]);
        var settlement = Found();

        Assert.True(settlement.Claims(campHex), "sanity: the claim reaches the camp hex");

        var refused = settlement.PlanBuild(
            BuildingType.ReindeerHerder, campHex, Terrain.Grass, T0, Guid.CreateVersion7(), camps: camps);
        Assert.Equal(BuildRejection.HexOccupiedByCamp, refused.Rejection);

        // A weak camp in the index counts too (the index lists blocking camps), and only its own hex is refused.
        var elsewhere = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(0, 1), Terrain.Grass, T0, Guid.CreateVersion7(), camps: camps);
        Assert.NotEqual(BuildRejection.HexOccupiedByCamp, elsewhere.Rejection);

        // No camp index on hand: the same hex is not refused for a camp.
        var noIndex = settlement.PlanBuild(
            BuildingType.ReindeerHerder, campHex, Terrain.Grass, T0, Guid.CreateVersion7());
        Assert.NotEqual(BuildRejection.HexOccupiedByCamp, noIndex.Rejection);
    }

    [Fact]
    public void Building_on_the_wrong_terrain_is_refused()
    {
        var settlement = Found();

        var decision = settlement.PlanBuild(
            BuildingType.Lumberjack, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_fishing_hut_is_refused_on_land_even_when_affordable()
    {
        var settlement = Found();

        var decision = settlement.PlanBuild(
            BuildingType.FishingHut, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_fishing_hut_is_refused_on_open_sea_that_is_not_coastal()
    {
        var settlement = Found();

        // Terrain.Sea alone can't distinguish coastal water from open
        // sea — isCoastalWater is what actually gates a fishing hut.
        var decision = settlement.PlanBuild(
            BuildingType.FishingHut, new HexCoord(1, 0), Terrain.Sea, T0, Guid.CreateVersion7(),
            speedFactor: 1.0, isCoastalWater: false);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_fishing_hut_may_be_built_on_coastal_water()
    {
        // Fishing Hut unlocks at longhouse level 2.
        var settlement = FoundAtLonghouseLevel(2);

        var decision = settlement.PlanBuild(
            BuildingType.FishingHut, new HexCoord(1, 0), Terrain.Sea, T0, Guid.CreateVersion7(),
            speedFactor: 1.0, isCoastalWater: true);

        Assert.True(decision.Accepted);
    }

    [Fact]
    public void Building_that_cannot_be_afforded_is_refused()
    {
        var poor = Found(stock: 0);

        var decision = poor.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.NotEnoughResources, decision.Rejection);
    }

    [Fact]
    public void Being_rich_in_one_resource_does_not_pay_for_another()
    {
        var settlement = Found() with
        {
            Resources = ResourcePool.Create(
                new ResourceAmounts(Wood: 100_000, Stone: 0, Food: 0, Iron: 0),
                ResourceAmounts.Zero,
                ResourceAmounts.Uniform(100_000),
                T0),
        };

        // The farm needs stone as well as wood. The legacy affordability check
        // would have let this through.
        var decision = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.NotEnoughResources, decision.Rejection);
    }

    [Fact]
    public void Enqueueing_charges_for_the_build_immediately()
    {
        var settlement = Found();
        var before = settlement.Resources.At(T0);
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);

        var queued = settlement.Enqueue(order, T0);

        var cost = BuildingCatalogue.Get(BuildingType.ReindeerHerder, 1).Cost;
        Assert.Equal(before.Wood - cost.Wood, queued.Resources.At(T0).Wood, 6);
        Assert.Single(queued.Queue);
    }

    [Fact]
    public void Enqueueing_a_new_building_stakes_a_level_zero_foundation_immediately()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);

        var queued = settlement.Enqueue(order, T0);

        var stub = Assert.Single(queued.Buildings, b => b.Coord == coord);
        Assert.Equal(BuildingType.ReindeerHerder, stub.Type);
        Assert.Equal(0, stub.Level);
    }

    [Fact]
    public void Enqueueing_an_upgrade_adds_no_second_entry_for_the_hex()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.Longhouse, Centre, Terrain.Grass, T0);

        var queued = settlement.Enqueue(order, T0);

        // The longhouse already stands there at level 1 — an upgrade order
        // must not stake a level-0 stub alongside it.
        var atCentre = queued.Buildings.Where(b => b.Coord == Centre).ToList();
        var only = Assert.Single(atCentre);
        Assert.Equal(1, only.Level);
    }

    [Fact]
    public void A_queued_build_does_not_produce_until_it_completes()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var justBefore = queued.SettleTo(order.CompletesAt!.Value.AddSeconds(-1));

        Assert.False(justBefore.Changed);
        Assert.Empty(justBefore.Settlement.Completed());
        Assert.Single(justBefore.Settlement.Queue);
    }

    [Fact]
    public void A_build_completes_by_clock_with_nothing_having_ticked()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var result = queued.SettleTo(order.CompletesAt!.Value);

        Assert.True(result.Changed);
        Assert.Empty(result.Settlement.Queue);
        Assert.Contains(result.Settlement.Buildings, b => b.Type == BuildingType.ReindeerHerder && b.Level == 1);
        Assert.Equal(order.Id, Assert.Single(result.Completed).Id);
    }

    [Fact]
    public void Settling_before_anything_is_due_reports_no_change_so_nothing_is_written()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var result = queued.SettleTo(T0.AddSeconds(30));

        // The stock is only written when it changes: an idle read must leave
        // the pool's timestamp exactly where it was.
        Assert.False(result.Changed);
        Assert.Equal(queued.Resources, result.Settlement.Resources);
        Assert.Equal(queued, result.Settlement);
    }

    [Fact]
    public void A_completed_building_produces_from_its_completion_time_not_from_the_read()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var readLate = order.CompletesAt!.Value.AddHours(5);
        var settled = queued.SettleTo(readLate).Settlement;

        var foodAtCompletion = settled.Resources.Stock.Food;
        var rate = settled.Resources.RatePerHour.Food;

        // Five hours of output at the post-completion rate must be there even
        // though nobody looked during them, and the farm has to be part of that
        // rate rather than the longhouse alone.
        Assert.Equal(
            foodAtCompletion + (rate * 5), settled.Resources.At(readLate).Food, 6);
        Assert.True(rate > BuildingCatalogue.Get(BuildingType.Longhouse, 1).ProductionPerHour.Food);
        Assert.True(settled.Resources.At(readLate).Food < settled.Resources.Capacity.Food);
    }

    [Fact]
    public void SettleTo_applies_a_lumberjacks_forest_adjacency_boost_when_a_terrain_lookup_is_given()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.Lumberjack, coord, Terrain.Forest, T0);
        var queued = settlement.Enqueue(order, T0);

        // Every neighbour of the lumberjack's hex is Forest, so the boost caps at +50%.
        Func<HexCoord, Terrain> allForest = _ => Terrain.Forest;

        var boosted = queued.SettleTo(order.CompletesAt!.Value, terrainAt: allForest).Settlement;
        var unboosted = queued.SettleTo(order.CompletesAt!.Value).Settlement;

        // Only the lumberjack's own share of the wood rate is boosted; the
        // longhouse's flat contribution is unaffected — so the two rates
        // don't simply differ by a flat 1.5x.
        var longhouseWood = BuildingCatalogue.Get(BuildingType.Longhouse, 1).ProductionPerHour.Wood;
        var lumberjackWood = BuildingCatalogue.Get(BuildingType.Lumberjack, 1).ProductionPerHour.Wood;

        Assert.Equal(longhouseWood + lumberjackWood, unboosted.Resources.RatePerHour.Wood, 6);
        Assert.Equal(longhouseWood + (lumberjackWood * 1.50), boosted.Resources.RatePerHour.Wood, 6);
    }

    [Fact]
    public void SetBuildingLevel_applies_the_same_terrain_boost_as_SettleTo()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.Lumberjack, coord, Terrain.Forest, T0);
        var built = settlement.Enqueue(order, T0).SettleTo(order.CompletesAt!.Value).Settlement;

        Func<HexCoord, Terrain> allForest = _ => Terrain.Forest;
        var result = built.SetBuildingLevel(coord, level: 2, order.CompletesAt!.Value, terrainAt: allForest);

        Assert.True(result.Accepted);
        var expectedWood = BuildingCatalogue.Get(BuildingType.Lumberjack, 2).ProductionPerHour.Wood * 1.50
            + BuildingCatalogue.Get(BuildingType.Longhouse, 1).ProductionPerHour.Wood;
        Assert.Equal(expectedWood, result.Settlement!.Resources.RatePerHour.Wood, 6);
    }

    [Fact]
    public void Several_orders_complete_in_time_order_in_one_settle()
    {
        var settlement = Found();
        var first = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var withFirst = settlement.Enqueue(first, T0);
        var second = Plan(withFirst, BuildingType.Lumberjack, new HexCoord(0, 1), Terrain.Forest, T0);
        var queued = withFirst.Enqueue(second, T0);

        var result = queued.SettleTo(T0.AddDays(1));

        Assert.True(result.Changed);
        Assert.Equal(2, result.Completed.Count);
        Assert.Empty(result.Settlement.Queue);
        Assert.Equal(3, result.Settlement.Buildings.Count);
    }

    [Fact]
    public void The_queue_is_capped_by_free_slots_for_a_non_premium_settlement()
    {
        // Only 2 construction slots at longhouse level 1 (issue #158). With
        // maxWaitingOrders defaulting to 0 (non-premium/anonymous play), a
        // third simultaneous build has nowhere to go once both slots are busy.
        var settlement = Found();
        var coords = new[] { new HexCoord(1, 0), new HexCoord(0, 1) };

        foreach (var coord in coords)
        {
            var order = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);
            settlement = settlement.Enqueue(order, T0);
        }

        Assert.Equal(2, settlement.Queue.Count(o => !o.IsWaiting));
        Assert.Equal(0, settlement.FreeSlots);

        var overflow = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(-1, 1), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.NoFreeSlot, overflow.Rejection);
    }

    [Fact]
    public void Two_orders_cannot_target_the_same_hex()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var again = queued.PlanBuild(
            BuildingType.ReindeerHerder, coord, Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.AlreadyQueuedOnHex, again.Rejection);
    }

    [Fact]
    public void A_different_building_cannot_replace_one_already_on_a_hex()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);
        var built = settlement.Enqueue(order, T0).SettleTo(order.CompletesAt!.Value).Settlement;

        var decision = built.PlanBuild(
            BuildingType.StorageHouse, coord, Terrain.Grass, order.CompletesAt!.Value, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.HexOccupied, decision.Rejection);
    }

    [Fact]
    public void Building_the_same_type_on_an_occupied_hex_upgrades_it()
    {
        // Longhouse level 2: the level-2 upgrade needs a level-2 Longhouse.
        var settlement = FoundAtLonghouseLevel(2);
        var coord = new HexCoord(1, 0);
        var first = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);
        var built = settlement.Enqueue(first, T0).SettleTo(first.CompletesAt!.Value).Settlement;

        var upgrade = built.PlanBuild(
            BuildingType.ReindeerHerder, coord, Terrain.Grass, first.CompletesAt!.Value, Guid.CreateVersion7());

        Assert.True(upgrade.Accepted);
        Assert.Equal(2, upgrade.Order!.TargetLevel);
    }

    [Fact]
    public void A_building_beyond_the_longhouses_level_is_refused()
    {
        var settlement = Found();

        // Tower level 1 needs a level-3 longhouse; a new settlement has 1.
        var decision = settlement.PlanBuild(
            BuildingType.Tower, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.LonghouseTooLow, decision.Rejection);
    }

    [Fact]
    public void A_great_storehouse_is_refused_below_storage_house_level_15()
    {
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 15),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.StorageHouse, 14),
            ],
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(1_000_000),
                BuildingCatalogue.Totals([(BuildingType.Longhouse, 15), (BuildingType.StorageHouse, 14)]).ProductionPerHour,
                BuildingCatalogue.Totals([(BuildingType.Longhouse, 15), (BuildingType.StorageHouse, 14)]).Capacity,
                T0),
        };

        var decision = settlement.PlanBuild(
            BuildingType.GreatStorehouse, new HexCoord(2, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, decision.Rejection);
    }

    [Fact]
    public void A_great_storehouse_is_accepted_once_the_storage_house_reaches_level_25()
    {
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 15),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.StorageHouse, 25),
            ],
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(1_000_000),
                BuildingCatalogue.Totals([(BuildingType.Longhouse, 15), (BuildingType.StorageHouse, 25)]).ProductionPerHour,
                BuildingCatalogue.Totals([(BuildingType.Longhouse, 15), (BuildingType.StorageHouse, 25)]).Capacity,
                T0),
        };

        var decision = settlement.PlanBuild(
            BuildingType.GreatStorehouse, new HexCoord(2, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_prerequisite_is_judged_by_the_settlements_highest_building_of_that_type()
    {
        // Two storage houses: an unfinished level-0 stub on the lower coord and
        // the real level-15 one behind it. The check must find the level 15,
        // not whichever building happens to come first.
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 15),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.StorageHouse, 0),
                new PlacedBuilding(new HexCoord(2, 0), BuildingType.StorageHouse, 25),
            ],
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(1_000_000),
                ResourceAmounts.Zero,
                ResourceAmounts.Uniform(1_000_000),
                T0),
        };

        var decision = settlement.PlanBuild(
            BuildingType.GreatStorehouse, new HexCoord(3, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_level_zero_foundation_does_not_satisfy_a_prerequisite()
    {
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 15),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.StorageHouse, 0),
            ],
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(1_000_000),
                ResourceAmounts.Zero,
                ResourceAmounts.Uniform(1_000_000),
                T0),
        };

        var decision = settlement.PlanBuild(
            BuildingType.GreatStorehouse, new HexCoord(2, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, decision.Rejection);
        Assert.Equal(BuildingType.StorageHouse, decision.MissingPrerequisite?.Type);
        Assert.Equal(25, decision.MissingPrerequisite?.Level);
    }

    /// <summary>
    /// A settlement with the given longhouse level and a lot of stock, so
    /// affordability is never the thing under test. <paramref name="standing"/>
    /// places any prerequisite buildings a test needs met, laid out along a
    /// row away from the centre.
    /// </summary>
    private static Settlement FoundAtLonghouseLevel(
        int level, params (BuildingType Type, int Level)[] standing)
    {
        var buildings = new List<PlacedBuilding>
        {
            new(Centre, BuildingType.Longhouse, level),
        };
        buildings.AddRange(standing.Select(
            (b, i) => new PlacedBuilding(new HexCoord(-2 - i, 0), b.Type, b.Level)));

        return Found() with
        {
            Buildings = buildings,
            Resources = ResourcePool.Create(
                ResourceAmounts.Uniform(100_000_000),
                BuildingCatalogue.Totals([(BuildingType.Longhouse, level)]).ProductionPerHour,
                // Room for the stock whatever the building costs: the test funds the settlement, storage is not what it is about.
                BuildingCatalogue.Totals([(BuildingType.Longhouse, level)]).Capacity + ResourceAmounts.Uniform(100_000_000),
                T0),
        };
    }

    [Fact]
    public void A_building_is_refused_while_its_prerequisite_is_missing_or_too_low()
    {
        // Shrine of Thor (LH 25) wants a level-5 Weaponsmith (Smithy).
        var withoutSmithy = FoundAtLonghouseLevel(25);
        var withLowSmithy = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 4));

        var missing = withoutSmithy.PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        var low = withLowSmithy.PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, missing.Rejection);
        Assert.Equal(new BuildingPrerequisite(BuildingType.Smithy, 5), missing.MissingPrerequisite);
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, low.Rejection);
        Assert.Equal(BuildingType.Smithy, low.MissingPrerequisite?.Type);
    }

    [Fact]
    public void A_building_is_accepted_once_its_prerequisite_stands()
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_shrine_is_refused_below_longhouse_25_even_with_its_feeder_standing()
    {
        var settlement = FoundAtLonghouseLevel(24, (BuildingType.Smithy, 5));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.LonghouseTooLow, decision.Rejection);
    }

    [Fact]
    public void Shrine_of_freyja_is_accepted_once_a_level_5_crop_mill_stands()
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.CropMill, 5));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            islandSoil: SoilType.Wheat);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Shrine_of_freyja_is_refused_while_the_crop_mill_is_missing()
    {
        // The Meadery and Pumpkin Farm are no longer part of the Freyja line.
        var settlement = FoundAtLonghouseLevel(
            25, (BuildingType.Farm, 25), (BuildingType.PumpkinFarm, 25), (BuildingType.Meadery, 20));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            islandSoil: SoilType.Wheat);

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, decision.Rejection);
        Assert.Equal(BuildingType.CropMill, decision.MissingPrerequisite?.Type);
    }

    [Fact]
    public void An_existing_gated_building_still_upgrades_without_its_prerequisite()
    {
        // Prerequisites gate placement, not the ladder: an archery range that
        // already stands keeps levelling even with no barracks behind it.
        var settlement = FoundAtLonghouseLevel(10) with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 10),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.ArcheryRange, 1),
            ],
        };

        var decision = settlement.PlanBuild(
            BuildingType.ArcheryRange, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
        Assert.Equal(2, decision.Order!.TargetLevel);
    }

    [Fact]
    public void Barracks_is_buildable_once_its_longhouse_gate_and_tower_prerequisite_are_met()
    {
        var settlement = FoundAtLonghouseLevel(5, (BuildingType.Tower, 3));

        var decision = settlement.PlanBuild(BuildingType.Barracks, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Barracks_is_refused_without_a_level_3_tower()
    {
        var withoutTower = FoundAtLonghouseLevel(5);
        var withLowTower = FoundAtLonghouseLevel(5, (BuildingType.Tower, 2));

        var missingTower = withoutTower.PlanBuild(
            BuildingType.Barracks, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        var lowTower = withLowTower.PlanBuild(
            BuildingType.Barracks, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, missingTower.Rejection);
        Assert.Equal(BuildingType.Tower, missingTower.MissingPrerequisite?.Type);
        Assert.Equal(3, missingTower.MissingPrerequisite?.Level);
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, lowTower.Rejection);
        Assert.Equal(BuildingType.Tower, lowTower.MissingPrerequisite?.Type);
    }

    [Fact]
    public void A_shrine_is_buildable_on_grass_once_its_longhouse_gate_and_prerequisites_are_met()
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5));

        var decision = settlement.PlanBuild(BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Theory]
    [InlineData(Terrain.Sand)]
    [InlineData(Terrain.Forest)]
    [InlineData(Terrain.Mountain)]
    public void A_shrine_is_refused_off_grass(Terrain terrain)
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5));

        var decision = settlement.PlanBuild(BuildingType.ShrineOfThor, new HexCoord(1, 0), terrain, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_shrine_is_refused_when_its_god_already_has_a_shrine_elsewhere_on_the_island()
    {
        // The caller (SettlementService.QueueBuildAsync) computes this set
        // from every settlement on the island, not just this one — see
        // Settlement.PlanBuild's shrineGodsElsewhereOnIsland doc comment.
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            shrineGodsElsewhereOnIsland: new HashSet<GodType> { GodType.Thor });

        Assert.Equal(BuildRejection.ShrineGodAlreadyOnIsland, decision.Rejection);
    }

    [Fact]
    public void A_shrine_to_a_different_god_is_still_buildable_while_another_gods_shrine_stands_on_the_island()
    {
        // The island limit is per god: a different god's shrine elsewhere on
        // the island does not block this settlement's first shrine.
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.CropMill, 5));

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            shrineGodsElsewhereOnIsland: new HashSet<GodType> { GodType.Thor });

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Theory]
    [InlineData(BuildingType.ShrineOfFreyja)]
    [InlineData(BuildingType.ShrineOfThor)]
    public void A_settlement_that_already_holds_a_shrine_refuses_a_second_one_on_another_hex(BuildingType second)
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5), (BuildingType.ShrineOfThor, 1));

        var decision = settlement.PlanBuild(second, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.SettlementAlreadyHasShrine, decision.Rejection);
    }

    [Fact]
    public void A_queued_new_shrine_already_blocks_a_second_one()
    {
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.CropMill, 5));
        var first = settlement.PlanBuild(BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        Assert.True(first.Accepted, $"expected accept, got {first.Rejection}");
        var queued = settlement.Enqueue(first.Order!, T0);

        var second = queued.PlanBuild(BuildingType.ShrineOfFreyja, new HexCoord(1, 1), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.SettlementAlreadyHasShrine, second.Rejection);
    }

    [Fact]
    public void Leveling_up_this_settlements_own_shrine_is_not_refused_by_the_island_limit()
    {
        // The caller excludes the target coord from the set it builds, so a
        // settlement can always level up the shrine already standing there —
        // the island limit only ever blocks a *new* shrine to a claimed god.
        var settlement = FoundAtLonghouseLevel(25, (BuildingType.Smithy, 5), (BuildingType.ShrineOfThor, 1));
        var shrineCoord = new HexCoord(-3, 0); // FoundAtLonghouseLevel's second `standing` entry

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfThor, shrineCoord, Terrain.Grass, T0, Guid.CreateVersion7(),
            shrineGodsElsewhereOnIsland: new HashSet<GodType>());

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_new_pumpkinfarm_is_refused_on_a_wheat_soil_island()
    {
        var settlement = FoundAtLonghouseLevel(5, (BuildingType.ReindeerHerder, 5));

        var decision = settlement.PlanBuild(
            BuildingType.PumpkinFarm, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            islandSoil: SoilType.Wheat);

        Assert.Equal(BuildRejection.WrongCropForIslandSoil, decision.Rejection);
    }

    [Fact]
    public void A_new_pumpkinfarm_is_accepted_on_a_pumpkin_soil_island()
    {
        var settlement = FoundAtLonghouseLevel(5, (BuildingType.ReindeerHerder, 5));

        var decision = settlement.PlanBuild(
            BuildingType.PumpkinFarm, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            islandSoil: SoilType.Pumpkin);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_new_farm_is_accepted_on_a_wheat_soil_island()
    {
        var settlement = FoundAtLonghouseLevel(4, (BuildingType.ReindeerHerder, 3));

        var decision = settlement.PlanBuild(
            BuildingType.Farm, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Wheat);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_new_farm_is_refused_on_a_pumpkin_soil_island()
    {
        // Each island grows one crop: a Pumpkin-soil island gets PumpkinFarm instead of Farm.
        var settlement = FoundAtLonghouseLevel(4, (BuildingType.ReindeerHerder, 3));

        var decision = settlement.PlanBuild(
            BuildingType.Farm, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);

        Assert.Equal(BuildRejection.WrongCropForIslandSoil, decision.Rejection);
    }

    [Fact]
    public void Leveling_up_an_existing_farm_is_not_refused_even_on_pumpkin_soil()
    {
        var settlement = FoundAtLonghouseLevel(4, (BuildingType.Farm, 1));
        var farmCoord = new HexCoord(-2, 0); // FoundAtLonghouseLevel's first `standing` entry

        var decision = settlement.PlanBuild(
            BuildingType.Farm, farmCoord, Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void Leveling_up_an_existing_pumpkinfarm_is_not_refused_even_on_wheat_soil()
    {
        // A settlement from before this rule existed may already have a
        // PumpkinFarm standing on what is now Wheat soil — leveling it up
        // must still work; the soil gate only ever blocks placing a *new* one.
        var settlement = FoundAtLonghouseLevel(4, (BuildingType.PumpkinFarm, 1));
        var farmCoord = new HexCoord(-2, 0); // FoundAtLonghouseLevel's first `standing` entry

        var decision = settlement.PlanBuild(
            BuildingType.PumpkinFarm, farmCoord, Terrain.Grass, T0, Guid.CreateVersion7(),
            islandSoil: SoilType.Wheat);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_null_islandSoil_skips_the_pumpkinfarm_soil_check()
    {
        // A caller with no island to resolve (islandSoil: null, the
        // default) never refuses PumpkinFarm over soil.
        var settlement = FoundAtLonghouseLevel(5, (BuildingType.ReindeerHerder, 5));

        var pumpkin = settlement.PlanBuild(BuildingType.PumpkinFarm, new HexCoord(2, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(pumpkin.Accepted, $"expected accept, got {pumpkin.Rejection}");
    }

    [Fact]
    public void A_new_crop_mill_is_refused_on_a_pumpkin_soil_island_even_with_a_level_10_farm()
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Farm, 10));

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Straight, islandSoil: SoilType.Pumpkin);

        Assert.Equal(BuildRejection.WrongCropForIslandSoil, decision.Rejection);
    }

    [Fact]
    public void A_new_crop_mill_is_accepted_on_a_wheat_soil_island_and_still_needs_a_level_10_farm()
    {
        var withFarm = FoundAtLonghouseLevel(20, (BuildingType.Farm, 10)).PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Straight, islandSoil: SoilType.Wheat);
        var withoutFarm = FoundAtLonghouseLevel(20).PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Straight, islandSoil: SoilType.Wheat);

        Assert.True(withFarm.Accepted, $"expected accept, got {withFarm.Rejection}");
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, withoutFarm.Rejection);
        Assert.Equal(BuildingType.Farm, withoutFarm.MissingPrerequisite?.Type);
    }

    [Fact]
    public void Leveling_up_a_crop_mill_already_standing_is_not_refused_on_pumpkin_soil()
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.CropMill, 1));
        var mill = new HexCoord(-2, 0); // FoundAtLonghouseLevel's first `standing` entry

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, mill, Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Straight, islandSoil: SoilType.Pumpkin);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void The_meadery_on_a_pumpkin_soil_island_needs_a_level_5_pumpkin_farm_not_a_farm()
    {
        var withPumpkinFarm = FoundAtLonghouseLevel(11, (BuildingType.PumpkinFarm, 5)).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);
        var tooLow = FoundAtLonghouseLevel(11, (BuildingType.PumpkinFarm, 4)).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);
        var onlyFarm = FoundAtLonghouseLevel(11, (BuildingType.Farm, 5)).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);

        Assert.True(withPumpkinFarm.Accepted, $"expected accept, got {withPumpkinFarm.Rejection}");
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, tooLow.Rejection);
        Assert.Equal(new BuildingPrerequisite(BuildingType.PumpkinFarm, 5, SoilType.Pumpkin), tooLow.MissingPrerequisite);
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, onlyFarm.Rejection);
    }

    [Fact]
    public void The_meadery_on_a_wheat_soil_island_needs_a_level_5_farm_not_a_pumpkin_farm()
    {
        var withFarm = FoundAtLonghouseLevel(11, (BuildingType.Farm, 5)).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Wheat);
        var onlyPumpkinFarm = FoundAtLonghouseLevel(11, (BuildingType.PumpkinFarm, 5)).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Wheat);

        Assert.True(withFarm.Accepted, $"expected accept, got {withFarm.Rejection}");
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, onlyPumpkinFarm.Rejection);
        Assert.Equal(BuildingType.Farm, onlyPumpkinFarm.MissingPrerequisite?.Type);
    }

    [Fact]
    public void The_shrine_of_freyja_on_a_pumpkin_soil_island_needs_a_level_15_pumpkin_farm()
    {
        var withPumpkinFarm = FoundAtLonghouseLevel(25, (BuildingType.PumpkinFarm, 15)).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);
        var tooLow = FoundAtLonghouseLevel(25, (BuildingType.PumpkinFarm, 14)).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);
        // A Crop Mill cannot stand on pumpkin soil, so one in a linked wheat member does not stand in for the Pumpkin Farm.
        var linkedCropMill = (FoundAtLonghouseLevel(25) with
        {
            Linked = new LinkedQueueContext(0, [], 25, 0, 0, [new PlacedBuilding(new HexCoord(5, 0), BuildingType.CropMill, 5)]),
        }).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Pumpkin);

        Assert.True(withPumpkinFarm.Accepted, $"expected accept, got {withPumpkinFarm.Rejection}");
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, tooLow.Rejection);
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, linkedCropMill.Rejection);
        Assert.Equal(BuildingType.PumpkinFarm, linkedCropMill.MissingPrerequisite?.Type);
    }

    [Fact]
    public void The_shrine_of_freyja_on_a_wheat_soil_island_needs_a_level_5_crop_mill_not_a_pumpkin_farm()
    {
        var onlyPumpkinFarm = FoundAtLonghouseLevel(25, (BuildingType.PumpkinFarm, 25)).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Wheat);
        var linkedCropMill = (FoundAtLonghouseLevel(25) with
        {
            Linked = new LinkedQueueContext(0, [], 25, 0, 0, [new PlacedBuilding(new HexCoord(5, 0), BuildingType.CropMill, 5)]),
        }).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), islandSoil: SoilType.Wheat);

        Assert.Equal(BuildRejection.RequiredBuildingTooLow, onlyPumpkinFarm.Rejection);
        Assert.Equal(BuildingType.CropMill, onlyPumpkinFarm.MissingPrerequisite?.Type);
        Assert.True(linkedCropMill.Accepted, $"expected accept, got {linkedCropMill.Rejection}");
    }

    [Fact]
    public void An_unknown_island_soil_applies_only_the_untagged_prerequisites()
    {
        // No island to resolve (islandSoil: null): neither soil's feeder is asked for, nothing is refused over soil.
        var meadery = FoundAtLonghouseLevel(11).PlanBuild(
            BuildingType.Meadery, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        var freyja = FoundAtLonghouseLevel(25).PlanBuild(
            BuildingType.ShrineOfFreyja, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        // Untagged prerequisites still apply: the Shrine of Thor needs its Weaponsmith whatever the soil.
        var thor = FoundAtLonghouseLevel(25).PlanBuild(
            BuildingType.ShrineOfThor, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(meadery.Accepted, $"expected accept, got {meadery.Rejection}");
        Assert.True(freyja.Accepted, $"expected accept, got {freyja.Rejection}");
        Assert.Equal(BuildRejection.RequiredBuildingTooLow, thor.Rejection);
    }

    [Fact]
    public void A_shrine_of_njord_is_refused_on_land_even_when_affordable()
    {
        // Its art is a shrine on a rock in the shallows — same rule as
        // FishingHut/Harbour, it is built on coastal water only.
        var settlement = FoundAtLonghouseLevel(10);

        var decision = settlement.PlanBuild(BuildingType.ShrineOfNjord, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_shrine_of_njord_is_refused_on_open_sea_that_is_not_coastal()
    {
        var settlement = FoundAtLonghouseLevel(10);

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfNjord, new HexCoord(1, 0), Terrain.Sea, T0, Guid.CreateVersion7(),
            speedFactor: 1.0, isCoastalWater: false);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_shrine_of_njord_passes_the_terrain_check_on_coastal_water()
    {
        var settlement = FoundAtLonghouseLevel(10);

        var decision = settlement.PlanBuild(
            BuildingType.ShrineOfNjord, new HexCoord(1, 0), Terrain.Sea, T0, Guid.CreateVersion7(),
            speedFactor: 1.0, isCoastalWater: true);

        // May still be refused for its capstone prerequisites, but never for terrain.
        Assert.NotEqual(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_sawmill_is_refused_on_plain_grass_with_no_river_at_all()
    {
        var settlement = FoundAtLonghouseLevel(5);

        var decision = settlement.PlanBuild(BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Theory]
    [InlineData(BuildingType.StorageHouse)]
    [InlineData(BuildingType.Tower)]
    public void An_ordinary_building_is_refused_on_any_river_tile(BuildingType type)
    {
        // A river hex (a stream or a widening, which have no building art, included) takes only the river buildings and the bridge.
        var settlement = FoundAtLonghouseLevel(20);

        var onRiver = settlement.PlanBuild(type, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), onRiverTile: true);
        var dry = settlement.PlanBuild(type, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.TerrainNotAllowed, onRiver.Rejection);
        Assert.True(dry.Accepted, $"expected accept off the river, got {dry.Rejection}");
    }

    [Fact]
    public void A_sawmill_is_refused_on_a_stream_hex_that_is_a_river_tile_without_river_width()
    {
        // The service hands PlanBuild no shape for a stream or widening tile (only a river-width one has the art), but flags the river.
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Lumberjack, 10));

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: null, onRiverTile: true);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Theory]
    [InlineData(RiverTileShape.Spring)]
    [InlineData(RiverTileShape.Confluence)]
    [InlineData(RiverTileShape.Mouth)]
    public void A_sawmill_is_refused_on_a_river_tile_whose_shape_has_no_sawmill_art(RiverTileShape shape)
    {
        // Only Straight/Bend/Bend60 river tiles have a matching sawmill+
        // river art composite — a Spring/Confluence/Mouth hex doesn't
        // qualify even though it is a river tile.
        var settlement = FoundAtLonghouseLevel(5);

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: shape);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Theory]
    [InlineData(RiverTileShape.Straight)]
    [InlineData(RiverTileShape.Bend)]
    [InlineData(RiverTileShape.Bend60)]
    public void A_sawmill_may_be_built_on_a_straight_bend_or_bend60_river_tile(RiverTileShape shape)
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Lumberjack, 10));

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: shape);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_crop_mill_is_refused_on_a_bend60_river_tile_unlike_the_sawmill()
    {
        // Unlike the Sawmill (which also has a Bend60 composite — see
        // A_sawmill_may_be_built_on_a_straight_bend_or_bend60_river_tile
        // above), the Crop Mill's art covers only the full-width Straight and
        // the gentler Bend: its waterwheel stands directly in the current.
        var settlement = FoundAtLonghouseLevel(20);

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Bend60);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Theory]
    [InlineData(RiverTileShape.Straight, RiverVariant.Plain)]
    [InlineData(RiverTileShape.Straight, RiverVariant.Meander)]
    [InlineData(RiverTileShape.Straight, RiverVariant.Island)]
    [InlineData(RiverTileShape.Bend, RiverVariant.Plain)]
    [InlineData(RiverTileShape.Bend, RiverVariant.Meander)]
    [InlineData(RiverTileShape.Bend, RiverVariant.Island)]
    public void A_crop_mill_may_be_built_on_a_straight_or_bend_river_tile_in_any_variant(RiverTileShape shape, RiverVariant variant)
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Farm, 10));

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: shape, riverVariantAt: variant);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Fact]
    public void A_sawmill_is_refused_on_a_bend60_river_tile_showing_the_loop_variant()
    {
        // The Sawmill's Bend60 composite reads from the bank of the plain
        // hairpin channel — it has no matching art for the full-half-circle
        // Loop variant, so that one variant is refused even though Bend60
        // itself is otherwise a valid Sawmill shape (see
        // BuildingCatalogue.SawmillExcludedRiverVariants).
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Lumberjack, 10));

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Bend60, riverVariantAt: RiverVariant.Loop);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_sawmill_may_be_built_on_a_plain_bend60_river_tile()
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Lumberjack, 10));

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Bend60, riverVariantAt: RiverVariant.Plain);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Theory]
    [InlineData(RiverTileShape.Straight, RiverVariant.Meander)]
    [InlineData(RiverTileShape.Straight, RiverVariant.Island)]
    [InlineData(RiverTileShape.Bend, RiverVariant.Meander)]
    [InlineData(RiverTileShape.Bend, RiverVariant.Island)]
    public void A_sawmill_may_be_built_on_a_straight_or_bend_river_tile_showing_a_meander_or_island_variant(
        RiverTileShape shape, RiverVariant variant)
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Lumberjack, 10));

        var decision = settlement.PlanBuild(
            BuildingType.Sawmill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: shape, riverVariantAt: variant);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Theory]
    [InlineData(RiverVariant.Plain)]
    [InlineData(RiverVariant.Meander)]
    [InlineData(RiverVariant.Island)]
    public void A_crop_mill_may_be_built_on_every_straight_river_variant(RiverVariant variant)
    {
        var settlement = FoundAtLonghouseLevel(20, (BuildingType.Farm, 10));

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: RiverTileShape.Straight, riverVariantAt: variant);

        Assert.True(decision.Accepted, $"expected accept, got {decision.Rejection}");
    }

    [Theory]
    [InlineData(RiverTileShape.Bend, RiverVariant.Meander)]
    [InlineData(RiverTileShape.Bend60, RiverVariant.Plain)]
    public void A_crop_mill_stays_refused_on_a_bend_or_bend60_river_tile_regardless_of_variant(
        RiverTileShape shape, RiverVariant variant)
    {
        var settlement = FoundAtLonghouseLevel(20);

        var decision = settlement.PlanBuild(
            BuildingType.CropMill, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(),
            riverShapeAt: shape, riverVariantAt: variant);

        Assert.Equal(BuildRejection.TerrainNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_second_longhouse_cannot_be_queued_through_the_build_menu()
    {
        // Founding (SettlementService.FoundAsync) is the only place a
        // longhouse comes from today; the build queue must refuse one on an
        // empty hex even though it is otherwise a perfectly buildable plot.
        var settlement = Found();

        var decision = settlement.PlanBuild(
            BuildingType.Longhouse, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.LonghousePlacementNotAllowed, decision.Rejection);
    }

    [Fact]
    public void A_second_longhouse_cannot_be_queued_on_an_empty_sand_hex_either()
    {
        var decision = Found().PlanBuild(
            BuildingType.Longhouse, new HexCoord(1, 0), Terrain.Sand, T0, Guid.CreateVersion7());

        Assert.Equal(BuildRejection.LonghousePlacementNotAllowed, decision.Rejection);
    }

    [Fact]
    public void The_existing_longhouse_can_still_be_levelled_up_through_the_build_menu()
    {
        var settlement = Found();

        var decision = settlement.PlanBuild(
            BuildingType.Longhouse, Centre, Terrain.Grass, T0, Guid.CreateVersion7());

        Assert.True(decision.Accepted);
        Assert.Equal(2, decision.Order!.TargetLevel);
    }

    [Fact]
    public void Enqueueing_an_unaffordable_order_throws_rather_than_going_into_debt()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var broke = settlement with
        {
            Resources = ResourcePool.Create(
                ResourceAmounts.Zero, ResourceAmounts.Zero, ResourceAmounts.Uniform(1000), T0),
        };

        Assert.Throws<InvalidOperationException>(() => broke.Enqueue(order, T0));
    }

    [Fact]
    public void Cancelling_a_new_buildings_order_refunds_the_cost_and_removes_the_foundation()
    {
        var settlement = Found();
        var coord = new HexCoord(1, 0);
        var order = Plan(settlement, BuildingType.ReindeerHerder, coord, Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var result = queued.CancelBuild(order.Id, T0);

        Assert.True(result.Accepted);
        Assert.Empty(result.Settlement!.Queue);
        Assert.DoesNotContain(result.Settlement.Buildings, b => b.Coord == coord);
        Assert.Equal(settlement.Resources.At(T0).Wood, result.Settlement.Resources.At(T0).Wood, 6);
    }

    [Fact]
    public void Cancelling_an_upgrade_order_refunds_the_cost_but_leaves_the_building_standing()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.Longhouse, Centre, Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var result = queued.CancelBuild(order.Id, T0);

        Assert.True(result.Accepted);
        Assert.Empty(result.Settlement!.Queue);
        var longhouse = Assert.Single(result.Settlement.Buildings, b => b.Coord == Centre);
        Assert.Equal(1, longhouse.Level);
    }

    [Fact]
    public void Cancelling_an_unknown_order_is_refused()
    {
        var settlement = Found();

        var result = settlement.CancelBuild(Guid.CreateVersion7(), T0);

        Assert.False(result.Accepted);
        Assert.Equal(CancelBuildRejection.OrderNotFound, result.Rejection);
    }

    [Fact]
    public void Cancelling_an_already_completed_order_is_refused()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var built = settlement.Enqueue(order, T0).SettleTo(order.CompletesAt!.Value).Settlement;

        var result = built.CancelBuild(order.Id, order.CompletesAt!.Value);

        Assert.Equal(CancelBuildRejection.OrderNotFound, result.Rejection);
    }

    [Fact]
    public void Admin_setting_a_buildings_level_recomputes_rates_like_a_normal_completion()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var built = settlement.Enqueue(order, T0).SettleTo(order.CompletesAt!.Value).Settlement;

        var result = built.SetBuildingLevel(new HexCoord(1, 0), level: 3, order.CompletesAt!.Value);

        Assert.True(result.Accepted);
        var farm = result.Settlement!.Buildings.Single(b => b.Type == BuildingType.ReindeerHerder);
        Assert.Equal(3, farm.Level);

        var (expectedProduction, expectedCapacity) = BuildingCatalogue.Totals(
            result.Settlement.Buildings.Select(b => (b.Type, b.Level)));
        Assert.Equal(expectedProduction.Food, result.Settlement.Resources.RatePerHour.Food, 6);
        Assert.Equal(expectedCapacity.Wood, result.Settlement.Resources.Capacity.Wood, 6);
    }

    [Fact]
    public void Admin_setting_a_buildings_level_settles_first_so_no_production_is_lost()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var built = settlement.Enqueue(order, T0).SettleTo(order.CompletesAt!.Value).Settlement;

        // Two hours of accrued production at the level-1 rate must survive the
        // level-set, exactly like a normal SettleTo would preserve it.
        var now = order.CompletesAt!.Value.AddHours(2);
        var stockJustBefore = built.Resources.At(now);

        var result = built.SetBuildingLevel(new HexCoord(1, 0), level: 2, now);

        Assert.True(result.Accepted);
        Assert.Equal(stockJustBefore.Food, result.Settlement!.Resources.At(now).Food, 6);
        Assert.Equal(now, result.Settlement.Resources.SettledAt);
    }

    [Fact]
    public void Setting_the_level_of_a_hex_with_no_building_is_refused()
    {
        var settlement = Found();

        var result = settlement.SetBuildingLevel(new HexCoord(5, 5), level: 1, T0);

        Assert.Equal(SetBuildingLevelRejection.BuildingNotFound, result.Rejection);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(BuildingCatalogue.HighestMaxLevel + 1)] // Centre holds the Longhouse
    public void Setting_a_level_outside_the_catalogues_range_is_refused(int level)
    {
        var settlement = Found();

        var result = settlement.SetBuildingLevel(Centre, level, T0);

        Assert.Equal(SetBuildingLevelRejection.InvalidLevel, result.Rejection);
    }

    [Fact]
    public void A_speed_factor_of_two_halves_the_build_duration()
    {
        var settlement = Found();

        var normal = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7());
        var doubled = settlement.PlanBuild(
            BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0, Guid.CreateVersion7(), speedFactor: 2.0);

        var baseDuration = normal.Order!.CompletesAt!.Value - T0;
        var doubledDuration = doubled.Order!.CompletesAt!.Value - T0;

        Assert.Equal((double)(baseDuration.Ticks / 2), doubledDuration.Ticks, 1);
    }

    [Fact]
    public void A_speed_factor_of_two_doubles_the_production_rate_a_completed_building_adds()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        var normal = queued.SettleTo(order.CompletesAt!.Value).Settlement;
        var doubled = queued.SettleTo(order.CompletesAt!.Value, speedFactor: 2.0).Settlement;

        Assert.Equal(normal.Resources.RatePerHour.Food * 2, doubled.Resources.RatePerHour.Food, 6);
    }

    [Fact]
    public void An_empty_settlement_scores_zero()
    {
        var settlement = Found() with { Buildings = [] };

        Assert.Equal(0, settlement.Score);
    }

    [Theory]
    [InlineData(1, 1)]
    [InlineData(2, 3)]
    [InlineData(5, 15)]
    [InlineData(10, 55)]
    public void A_single_buildings_score_is_the_triangular_number_of_its_level(int level, int expected)
    {
        var settlement = Found() with
        {
            Buildings = [new PlacedBuilding(Centre, BuildingType.Longhouse, level)],
        };

        Assert.Equal(expected, settlement.Score);
    }

    [Fact]
    public void Several_buildings_score_the_sum_of_their_triangular_numbers()
    {
        var settlement = Found() with
        {
            Buildings =
            [
                new PlacedBuilding(Centre, BuildingType.Longhouse, 5),
                new PlacedBuilding(new HexCoord(1, 0), BuildingType.ReindeerHerder, 2),
                new PlacedBuilding(new HexCoord(0, 1), BuildingType.Lumberjack, 10),
            ],
        };

        // 15 + 3 + 55
        Assert.Equal(73, settlement.Score);
    }

    [Fact]
    public void A_speed_change_never_rescales_output_already_accrued()
    {
        var settlement = Found();
        var order = Plan(settlement, BuildingType.ReindeerHerder, new HexCoord(1, 0), Terrain.Grass, T0);
        var queued = settlement.Enqueue(order, T0);

        // Two hours pass at 1x, the farm produces normally, then the admin
        // doubles the speed and the settlement is re-rated from "now" (this is
        // what SettlementService.RetuneSpeedAsync does): the stock already
        // earned at 1x must be untouched, only the rate going forward changes.
        var now = order.CompletesAt!.Value.AddHours(2);
        var settledAtOldSpeed = queued.SettleTo(now, speedFactor: 1.0).Settlement;
        var stockBeforeRetune = settledAtOldSpeed.Resources.At(now);

        var (production, capacity) = settledAtOldSpeed.CurrentTotals(speedFactor: 2.0);
        var retuned = settledAtOldSpeed with
        {
            Resources = settledAtOldSpeed.Resources.WithRate(production, capacity, now),
        };

        Assert.Equal(stockBeforeRetune.Food, retuned.Resources.At(now).Food, 6);
        Assert.Equal(settledAtOldSpeed.Resources.RatePerHour.Food * 2, retuned.Resources.RatePerHour.Food, 6);
    }
}

internal static class SettlementTestExtensions
{
    /// <summary>
    /// Buildings other than the founding longhouse that have actually
    /// completed (level ≥ 1) — a queued-but-unfinished order's level-0
    /// foundation (see <see cref="Settlement.Enqueue"/>) does not count.
    /// </summary>
    public static IReadOnlyList<PlacedBuilding> Completed(this Settlement settlement) =>
        [.. settlement.Buildings.Where(b => b.Type != BuildingType.Longhouse && b.Level >= 1)];
}
