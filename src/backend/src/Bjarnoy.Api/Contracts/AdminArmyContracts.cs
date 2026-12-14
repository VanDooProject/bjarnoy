using System.ComponentModel.DataAnnotations;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Api.Contracts;

/// <summary>
/// One unit line in an admin army edit. Unlike <see cref="UnitCountRequest"/>
/// (a player's dispatch, where asking for zero of something is meaningless) a
/// count of zero is allowed here: lines of the same unit are summed, and a unit
/// whose total is zero is left out of the army.
/// </summary>
public sealed record AdminUnitCountRequest(
    [property: Required] string Unit,
    [property: Range(0, int.MaxValue)] int Count);

/// <param name="Units">
/// Full replacement for the army's stacks: the army keeps exactly the units
/// listed with a total above zero, lines of the same unit summed. Omit to leave them alone; a list
/// that leaves the army with no units at all is refused (delete is not an
/// edit).
/// </param>
/// <param name="Provisions">Absolute food load, not a delta. Omit to leave it alone.</param>
/// <param name="ArriveInMinutes">
/// Retimes the army's current journey so it arrives this many game-minutes
/// from now — <c>0</c> lands it immediately. Omit to leave the timing alone.
/// Only meaningful for an army actually travelling.
/// </param>
/// <param name="Position">Hex to place the army on, standing there as of now with a fresh route home.</param>
public sealed record AdminEditArmyRequest(
    IReadOnlyList<AdminUnitCountRequest>? Units = null,
    double? Provisions = null,
    double? ArriveInMinutes = null,
    HexPointRequest? Position = null);

/// <summary>
/// An army in the admin troop browser: the army itself, who owns it, and the
/// loot (wood included) it is carrying home but has not deposited yet.
/// </summary>
/// <param name="SettlementName">The army's home settlement; <see langword="null"/> for an army without a home.</param>
/// <param name="OwnerName">The home settlement's owner name; the owner's stable id for an army without a home.</param>
public sealed record AdminArmyResponse(
    ArmyResponse Army, Guid WorldId, string? SettlementName, string OwnerName, ResourceAmountsResponse Loot)
{
    public static AdminArmyResponse From(ArmyEntity entity, DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(entity);

        return new AdminArmyResponse(
            ArmyResponse.From(entity, gameNow),
            entity.WorldId,
            entity.Settlement?.Name,
            entity.Settlement?.OwnerName ?? entity.OwnerId,
            new ResourceAmountsResponse(entity.LootWood, entity.LootStone, entity.LootFood, entity.LootIron));
    }
}
