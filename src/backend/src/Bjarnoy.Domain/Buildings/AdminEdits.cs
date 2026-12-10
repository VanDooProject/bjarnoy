namespace Bjarnoy.Domain.Buildings;

/// <summary>Why an admin's direct building placement or razing was refused.</summary>
public enum AdminBuildingEditRejection
{
    None = 0,

    /// <summary>The hex lies outside the settlement's claimed radius.</summary>
    HexNotInSettlement,

    /// <summary>The hex belongs to a giant's 7-hex footprint — never buildable, regardless of claim (the territory rule).</summary>
    HexOccupiedByGiant,

    /// <summary>No such (type, level) pair in the catalogue.</summary>
    InvalidLevel,

    /// <summary>The building's definition does not allow that hex's terrain.</summary>
    TerrainNotAllowed,

    /// <summary>Nothing stands on that hex.</summary>
    BuildingNotFound,

    /// <summary>A settlement has exactly one longhouse: it can neither gain a second nor lose the one it has.</summary>
    LonghouseIsFixed,
}

/// <summary>What an admin's accepted building edit did that the normal rules would have refused: it still went through.</summary>
public enum AdminBuildingEditWarning
{
    None = 0,

    /// <summary>The building stands on a river hex where the normal build rules refuse it (the river replaces the ground, so the hex is judged as a river).</summary>
    PlacedOnRiverHex,
}

/// <summary>The outcome of an admin placing, re-typing, re-levelling, or razing a building.</summary>
public sealed record AdminBuildingEditResult(
    AdminBuildingEditRejection Rejection, Settlement? Settlement = null, AdminBuildingEditWarning Warning = AdminBuildingEditWarning.None)
{
    public bool Accepted => Rejection == AdminBuildingEditRejection.None && Settlement is not null;

    public static AdminBuildingEditResult Rejected(AdminBuildingEditRejection reason) => new(reason);

    public static AdminBuildingEditResult Accept(Settlement settlement, AdminBuildingEditWarning warning = AdminBuildingEditWarning.None) =>
        new(AdminBuildingEditRejection.None, settlement, warning);
}

/// <summary>Why an admin's direct garrison edit was refused.</summary>
public enum AdminGarrisonEditRejection
{
    None = 0,

    /// <summary>A delta of zero changes nothing and is refused rather than silently accepted.</summary>
    InvalidCount,

    /// <summary>Removing more units of that type than actually stand in the garrison.</summary>
    NotEnoughUnits,

    /// <summary>The coordinate is not a garrison spot of the settlement, or one that cannot hold that unit type.</summary>
    NoFittingSpot,
}

/// <summary>The outcome of an admin adding or removing garrison units directly.</summary>
public sealed record AdminGarrisonEditResult(AdminGarrisonEditRejection Rejection, Settlement? Settlement = null)
{
    public bool Accepted => Rejection == AdminGarrisonEditRejection.None && Settlement is not null;

    public static AdminGarrisonEditResult Rejected(AdminGarrisonEditRejection reason) => new(reason);

    public static AdminGarrisonEditResult Accept(Settlement settlement) =>
        new(AdminGarrisonEditRejection.None, settlement);
}
