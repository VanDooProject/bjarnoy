using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;

namespace Bjarnoy.Domain.Units;

/// <summary>
/// The unit roster, as data (issue #40 phase 1). Mirrors
/// <see cref="Bjarnoy.Domain.Buildings.BuildingCatalogue"/>: a static table
/// rather than one class per unit, so balancing this is a data edit.
/// </summary>
/// <remarks>
/// Numbers are a placeholder roster from the design doc, not a finished
/// economy — see the issue #40 table this was seeded from.
/// </remarks>
/// <remarks>
/// Iron and the unlock ladder (<c>docs/design/economy.md</c> section 8): every unit except the
/// <see cref="UnitType.Thrall"/> costs iron, so raising troops is gated by iron income. Each unit's
/// Longhouse gate follows the building that trains it: Spearman, Axeman and Shieldman with the Barracks (LH 5; the Thrall has no gate of
/// its own, its Barracks is the gate; the Axeman's own gate is the Barracks one, its Barracks level 6 orders it after the
/// Spearman, and the Shieldman's gate is the Barracks one too, at Barracks level 8), Bowman and Skirmisher with the Archery Range (LH 9), Provisioner and Settler with the Cart Workshop (LH 10),
/// and the elite units (Berserker, Skeid) at LH 20, where the Hammerschmiede boosts the bog-ore works. The siege engines and
/// the ships have no Longhouse gate of their own: the level of their Siege Workshop, Harbour or Shipyard orders them. No unit
/// needs another unit (<see cref="UnitDefinition.RequiredUnitType"/> stays unset); the building levels order the roster.
/// </remarks>
/// <remarks>
/// <see cref="BuildingType.Barracks"/> and <see cref="BuildingType.ArcheryRange"/>
/// split the land-army roster with no overlap by <see cref="UnitDefinition.RequiredBuildingType"/>:
/// Barracks trains the core line (Thrall, Spearman, Axeman, Shieldman, Berserker),
/// ArcheryRange trains the ranged units (Bowman, Skirmisher), and the
/// <see cref="BuildingType.SiegeWorkshop"/> the siege engines (Catapult, Ram) — no
/// unit is ever trainable from two of them.
/// </remarks>
public static class UnitCatalogue
{
    public static IReadOnlyList<UnitType> AllTypes { get; } = Enum.GetValues<UnitType>();

    private static readonly Dictionary<UnitType, UnitDefinition> Definitions = new()
    {
        [UnitType.Thrall] = new UnitDefinition
        {
            Type = UnitType.Thrall,
            VisionRadius = 3,
            Class = UnitClass.Civilian,
            Attack = 0,
            Defense = 2,
            Speed = 5,
            CarryCapacity = 60,
            FoodCarryCapacity = 20,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            TrainingCost = new ResourceAmounts(Wood: 60, Stone: 30, Food: 25, Iron: 0),
            TrainingDuration = TimeSpan.FromMinutes(10),
            RequiredLonghouseLevel = 1,
            RequiredBuildingType = BuildingType.Barracks,
        },
        [UnitType.Spearman] = new UnitDefinition
        {
            Type = UnitType.Spearman,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 15,
            Defense = 35,
            Speed = 4,
            CarryCapacity = 20,
            FoodCarryCapacity = 24,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            TrainingCost = new ResourceAmounts(Wood: 80, Stone: 40, Food: 20, Iron: 40),
            TrainingDuration = TimeSpan.FromMinutes(15),
            RequiredLonghouseLevel = 5,
            RequiredBuildingLevel = 3,
            RequiredBuildingType = BuildingType.Barracks,
        },
        [UnitType.Shieldman] = new UnitDefinition
        {
            Type = UnitType.Shieldman,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 10,
            Defense = 33,
            Speed = 4,
            CarryCapacity = 15,
            FoodCarryCapacity = 24,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            VolleyLossFactor = 0.5,
            TrainingCost = new ResourceAmounts(Wood: 100, Stone: 40, Food: 20, Iron: 35),
            TrainingDuration = TimeSpan.FromMinutes(18),
            RequiredLonghouseLevel = 5,
            RequiredBuildingLevel = 8,
            RequiredBuildingType = BuildingType.Barracks,
        },
        [UnitType.Axeman] = new UnitDefinition
        {
            Type = UnitType.Axeman,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 40,
            Defense = 15,
            Speed = 4,
            CarryCapacity = 40,
            FoodCarryCapacity = 40,
            CargoSlots = 2,
            UpkeepPerHour = 0.5,
            TrainingCost = new ResourceAmounts(Wood: 100, Stone: 30, Food: 20, Iron: 60),
            TrainingDuration = TimeSpan.FromMinutes(20),
            RequiredLonghouseLevel = 5,
            RequiredBuildingLevel = 6,
            RequiredBuildingType = BuildingType.Barracks,
        },
        [UnitType.Bowman] = new UnitDefinition
        {
            Type = UnitType.Bowman,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 20,
            Defense = 12,
            Speed = 4,
            CarryCapacity = 2,
            FoodCarryCapacity = 40,
            CargoSlots = 2,
            UpkeepPerHour = 0.5,
            Ranged = true,
            TrainingCost = new ResourceAmounts(Wood: 80, Stone: 50, Food: 20, Iron: 35),
            TrainingDuration = TimeSpan.FromMinutes(15),
            RequiredLonghouseLevel = 9,
            RequiredBuildingType = BuildingType.ArcheryRange,
        },
        [UnitType.Skirmisher] = new UnitDefinition
        {
            Type = UnitType.Skirmisher,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 10,
            Defense = 3,
            Speed = 6,
            CarryCapacity = 2,
            FoodCarryCapacity = 30,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            Ranged = true,
            TrainingCost = new ResourceAmounts(Wood: 60, Stone: 25, Food: 20, Iron: 15),
            TrainingDuration = TimeSpan.FromMinutes(8),
            RequiredLonghouseLevel = 9,
            RequiredBuildingType = BuildingType.ArcheryRange,
        },
        [UnitType.Berserker] = new UnitDefinition
        {
            Type = UnitType.Berserker,
            VisionRadius = 2,
            Class = UnitClass.Infantry,
            Attack = 70,
            Defense = 20,
            Speed = 5,
            CarryCapacity = 15,
            FoodCarryCapacity = 64,
            CargoSlots = 3,
            UpkeepPerHour = 1,
            TrainingCost = new ResourceAmounts(Wood: 140, Stone: 60, Food: 30, Iron: 90),
            TrainingDuration = TimeSpan.FromMinutes(30),
            RequiredLonghouseLevel = 20,
            RequiredBuildingLevel = 10,
            RequiredBuildingType = BuildingType.Barracks,
        },
        [UnitType.Provisioner] = new UnitDefinition
        {
            Type = UnitType.Provisioner,
            VisionRadius = 2,
            Class = UnitClass.Civilian,
            Attack = 0,
            Defense = 5,
            Speed = 4,
            CarryCapacity = 20,
            FoodCarryCapacity = 150,
            CargoSlots = 2,
            UpkeepPerHour = 0.25,
            TrainingCost = new ResourceAmounts(Wood: 90, Stone: 40, Food: 30, Iron: 20),
            TrainingDuration = TimeSpan.FromMinutes(20),
            RequiredLonghouseLevel = 10,
            RequiredBuildingType = BuildingType.CartWorkshop,
        },
        [UnitType.Settler] = new UnitDefinition
        {
            Type = UnitType.Settler,
            VisionRadius = 2,
            Class = UnitClass.Civilian,
            Attack = 0,
            Defense = 3,
            // Ordinary land-army pace so it neither bottlenecks nor outruns
            // an escort of infantry (issue #55) — the same figure the
            // Spearman/Axeman/Bowman/Provisioner line already uses. Speed 4
            // paces overland marches; sea movement is a separate follow-up.
            Speed = 4,
            CarryCapacity = 0,
            FoodCarryCapacity = 40,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            // Flat price, the same for every settlement a player holds (only the
            // renown asked for the next settlement escalates) — deliberately
            // steep, mirroring Travian's settlers being one of the most
            // expensive units in the game.
            TrainingCost = new ResourceAmounts(Wood: 120, Stone: 90, Food: 60, Iron: 60),
            TrainingDuration = TimeSpan.FromMinutes(24),
            RequiredLonghouseLevel = 10,
            RequiredBuildingLevel = 5,
            RequiredBuildingType = BuildingType.CartWorkshop,
        },
        [UnitType.CampBuilder] = new UnitDefinition
        {
            Type = UnitType.CampBuilder,
            VisionRadius = 2,
            Class = UnitClass.Civilian,
            Attack = 0,
            Defense = 3,
            Speed = 4,
            CarryCapacity = 150,
            FoodCarryCapacity = 40,
            CargoSlots = 1,
            UpkeepPerHour = 0.25,
            // Flat price like the Settler's, but far cheaper: a camp is a stopgap base, not a new realm.
            TrainingCost = new ResourceAmounts(Wood: 80, Stone: 40, Food: 40, Iron: 20),
            TrainingDuration = TimeSpan.FromMinutes(12),
            RequiredLonghouseLevel = 10,
            RequiredBuildingLevel = 10,
            RequiredBuildingType = BuildingType.CartWorkshop,
        },
        [UnitType.Catapult] = new UnitDefinition
        {
            Type = UnitType.Catapult,
            VisionRadius = 1,
            Class = UnitClass.Siege,
            Attack = 10,
            Defense = 10,
            Speed = 1.5,
            CarryCapacity = 0,
            FoodCarryCapacity = 0,
            CargoSlots = 10,
            UpkeepPerHour = 1.5,
            // Placeholder balance figure (issue #40 phase 5): with the design
            // doc's levelsDestroyed = floor(sqrt(survivingSiegePower/2))
            // formula, 40 siege power per catapult means ~4-5 surviving
            // catapults (160-200 siege power) knock a level off — a real
            // commitment, not a throwaway raid. Revisit alongside a real
            // combat balancing pass, same as UpkeepPerHour/Attack/Defense above.
            SiegePower = 40,
            SiegeTargets = SiegeTargets.Towers | SiegeTargets.Buildings,
            TrainingCost = new ResourceAmounts(Wood: 300, Stone: 200, Food: 40, Iron: 250),
            TrainingDuration = TimeSpan.FromHours(1),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 5,
            RequiredBuildingType = BuildingType.SiegeWorkshop,
        },
        [UnitType.Ram] = new UnitDefinition
        {
            Type = UnitType.Ram,
            VisionRadius = 1,
            Class = UnitClass.Siege,
            Attack = 10,
            Defense = 30,
            Speed = 1.0,
            CarryCapacity = 0,
            FoodCarryCapacity = 0,
            CargoSlots = 10,
            UpkeepPerHour = 1.5,
            // Same siege power as the catapult (the same SiegeResolver.LevelsDestroyed), more staying power, slower. It
            // is the wall breaker: walls and towers, nothing else; the catapult covers the rest.
            SiegePower = 40,
            SiegeTargets = SiegeTargets.Walls | SiegeTargets.Towers,
            TrainingCost = new ResourceAmounts(Wood: 400, Stone: 100, Food: 40, Iron: 150),
            TrainingDuration = TimeSpan.FromHours(1),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 10,
            RequiredBuildingType = BuildingType.SiegeWorkshop,
        },
        [UnitType.Faering] = new UnitDefinition
        {
            Type = UnitType.Faering,
            VisionRadius = 7,
            Class = UnitClass.Ship,
            Attack = 0,
            Defense = 3,
            Speed = 8,
            CarryCapacity = 0,
            FoodCarryCapacity = 40,
            ShipSlots = 0,
            UpkeepPerHour = 0.25,
            TrainingCost = new ResourceAmounts(Wood: 40, Stone: 10, Food: 10, Iron: 0),
            TrainingDuration = TimeSpan.FromMinutes(6),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 1,
            RequiredBuildingType = BuildingType.Harbour,
        },
        [UnitType.Byrding] = new UnitDefinition
        {
            Type = UnitType.Byrding,
            VisionRadius = 5,
            Class = UnitClass.Ship,
            Attack = 0,
            Defense = 10,
            Speed = 6,
            CarryCapacity = 160,
            FoodCarryCapacity = 150,
            ShipSlots = 0,
            UpkeepPerHour = 0.5,
            TrainingCost = new ResourceAmounts(Wood: 120, Stone: 50, Food: 20, Iron: 20),
            TrainingDuration = TimeSpan.FromMinutes(20),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 3,
            RequiredBuildingType = BuildingType.Harbour,
        },
        [UnitType.Knarr] = new UnitDefinition
        {
            Type = UnitType.Knarr,
            VisionRadius = 5,
            Class = UnitClass.Ship,
            Attack = 0,
            Defense = 20,
            Speed = 4,
            CarryCapacity = 600,
            FoodCarryCapacity = 1200,
            ShipSlots = 0,
            UpkeepPerHour = 1,
            TrainingCost = new ResourceAmounts(Wood: 300, Stone: 120, Food: 40, Iron: 135),
            TrainingDuration = TimeSpan.FromMinutes(50),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 8,
            RequiredBuildingType = BuildingType.Harbour,
        },
        [UnitType.Karve] = new UnitDefinition
        {
            Type = UnitType.Karve,
            VisionRadius = 6,
            Class = UnitClass.Ship,
            Attack = 5,
            Defense = 30,
            Speed = 8,
            CarryCapacity = 200,
            FoodCarryCapacity = 600,
            ShipSlots = 10,
            UpkeepPerHour = 1.5,
            TrainingCost = new ResourceAmounts(Wood: 250, Stone: 100, Food: 40, Iron: 100),
            TrainingDuration = TimeSpan.FromMinutes(45),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 5,
            RequiredBuildingType = BuildingType.Harbour,
        },
        [UnitType.Snekkja] = new UnitDefinition
        {
            Type = UnitType.Snekkja,
            VisionRadius = 4,
            Class = UnitClass.Ship,
            Attack = 60,
            Defense = 40,
            Speed = 10,
            CarryCapacity = 80,
            FoodCarryCapacity = 320,
            ShipSlots = 20,
            UpkeepPerHour = 2,
            TrainingCost = new ResourceAmounts(Wood: 400, Stone: 200, Food: 60, Iron: 220),
            TrainingDuration = TimeSpan.FromMinutes(90),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 1,
            RequiredBuildingType = BuildingType.Shipyard,
        },
        [UnitType.Skeid] = new UnitDefinition
        {
            Type = UnitType.Skeid,
            VisionRadius = 4,
            Class = UnitClass.Ship,
            Attack = 90,
            Defense = 60,
            Speed = 11,
            CarryCapacity = 120,
            FoodCarryCapacity = 480,
            ShipSlots = 30,
            UpkeepPerHour = 3,
            TrainingCost = new ResourceAmounts(Wood: 550, Stone: 250, Food: 80, Iron: 300),
            TrainingDuration = TimeSpan.FromMinutes(120),
            RequiredLonghouseLevel = 20,
            RequiredBuildingLevel = 10,
            RequiredBuildingType = BuildingType.Shipyard,
        },
        [UnitType.FireRaft] = new UnitDefinition
        {
            Type = UnitType.FireRaft,
            VisionRadius = 2,
            Class = UnitClass.Ship,
            Attack = 0,
            Defense = 3,
            Speed = 5,
            CarryCapacity = 0,
            FoodCarryCapacity = 30,
            ShipSlots = 0,
            UpkeepPerHour = 1,
            TrainingCost = new ResourceAmounts(Wood: 50, Stone: 10, Food: 10, Iron: 10),
            TrainingDuration = TimeSpan.FromMinutes(10),
            RequiredLonghouseLevel = 1,
            RequiredBuildingLevel = 3,
            RequiredBuildingType = BuildingType.Shipyard,
            FireCraftPerLevel = 50,
        },
        [UnitType.FireHulk] = new UnitDefinition
        {
            Type = UnitType.FireHulk,
            VisionRadius = 6,
            Class = UnitClass.Ship,
            Attack = 0,
            Defense = 25,
            Speed = 8,
            CarryCapacity = 0,
            FoodCarryCapacity = 200,
            ShipSlots = 0,
            UpkeepPerHour = 5,
            TrainingCost = new ResourceAmounts(Wood: 300, Stone: 60, Food: 40, Iron: 80),
            TrainingDuration = TimeSpan.FromMinutes(40),
            RequiredLonghouseLevel = 12,
            RequiredBuildingLevel = 5,
            RequiredBuildingType = BuildingType.Shipyard,
            FireCraftPerLevel = 10,
        },
    };

    /// <summary>The definition for a unit type.</summary>
    public static UnitDefinition Get(UnitType type) => Definitions[type];

    /// <summary>Training time saved per level of the training building (1%).</summary>
    public const double TrainingTimeSavedPerLevel = 0.01;

    /// <summary>The factor on a unit's catalogue training time in a building of <paramref name="buildingLevel"/> (level 20: 0.8).</summary>
    public static double TrainingTimeFactor(int buildingLevel) => 1.0 - TrainingTimeSavedPerLevel * Math.Max(0, buildingLevel);

    /// <summary>
    /// The time one <paramref name="type"/> takes in a building of <paramref name="buildingLevel"/> in a world at
    /// <paramref name="speedFactor"/>.
    /// </summary>
    public static TimeSpan TrainingTime(UnitType type, int buildingLevel, double speedFactor = 1.0) =>
        TimeSpan.FromTicks(Math.Max(1, (long)(Get(type).TrainingDuration.Ticks * TrainingTimeFactor(buildingLevel) / speedFactor)));

    public static UnitDefinition? TryGet(UnitType type) =>
        Definitions.TryGetValue(type, out var definition) ? definition : null;

    /// <summary>
    /// Whether <paramref name="type"/> is trainable at <paramref name="longhouseLevel"/>:
    /// the longhouse is high enough, its training building (see
    /// <see cref="UnitDefinition.RequiredBuildingType"/>) stands at <see cref="UnitDefinition.RequiredBuildingLevel"/> if
    /// <paramref name="buildingLevelOf"/> is supplied, and (recursively) any
    /// prerequisite unit is itself available under the same conditions.
    /// </summary>
    /// <param name="buildingLevelOf">
    /// Looks up the level of a settlement's best building of a given type (0 if it has
    /// none). <see langword="null"/> skips the training-building check entirely.
    /// </param>
    /// <param name="checkOwnBuildingLevel">
    /// <see langword="false"/> only asks that the training building stands (level 1); the caller then checks the level of the
    /// building the order goes to itself. Prerequisite units are always checked in full.
    /// </param>
    /// <remarks>
    /// "Available" means "unlockable here", not "one stands in the garrison". The roster has no cycles, so plain recursion
    /// terminates.
    /// </remarks>
    public static bool IsAvailable(
        UnitType type, int longhouseLevel, Func<BuildingType, int>? buildingLevelOf = null, bool checkOwnBuildingLevel = true)
    {
        var definition = Get(type);
        if (longhouseLevel < definition.RequiredLonghouseLevel)
        {
            return false;
        }

        if (buildingLevelOf is not null
            && buildingLevelOf(definition.RequiredBuildingType) < (checkOwnBuildingLevel ? definition.RequiredBuildingLevel : 1))
        {
            return false;
        }

        return definition.RequiredUnitType is not { } prerequisite
            || IsAvailable(prerequisite, longhouseLevel, buildingLevelOf);
    }
}
