using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// The rule for a building that belongs to no one (<c>docs/design/economy.md</c> section 5): its settlement ended with its Longhouse. A realm that
/// reaches it, any player's, takes it over and its decay stops; where two realms overlap, the realm that holds the hex takes it
/// (<see cref="RealmClaims"/>). A tower that belongs to no one claims nothing, so it never helps decide anything. Outside every realm it
/// decays like any building outside a realm (<see cref="RealmDecay"/>).
/// </summary>
public static class OwnerlessBuildings
{
    /// <summary>
    /// The settlement that takes over the building on <paramref name="coord"/>: the holder settlement of the realm that holds the hex
    /// (the realm's oldest settlement whose connected claim covers it); null when no realm reaches it.
    /// </summary>
    public static Guid? TakenBy(HexCoord coord, ClaimHolders holders)
    {
        ArgumentNullException.ThrowIfNull(holders);
        return holders.TryGetHolder(coord, out _, out var settlementId) ? settlementId : null;
    }
}
