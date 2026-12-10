using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>One settlement that may take over a building that belongs to no one: when it was founded and the claim discs it contributes.</summary>
/// <param name="SettlementId">The settlement.</param>
/// <param name="FoundedAt">When it was founded (<c>SettlementEntity.FoundedAt</c>); the older one wins an overlap.</param>
/// <param name="Discs">The connected claim discs of the settlement (<see cref="ConnectedRealm.DiscsOf"/>).</param>
public readonly record struct TakeoverCandidate(
    Guid SettlementId, DateTimeOffset FoundedAt, IReadOnlyList<(HexCoord Centre, int Radius)> Discs);

/// <summary>
/// The rule for a building that belongs to no one (<c>docs/design/economy.md</c> section 5): its settlement ended with its Longhouse. A realm that
/// reaches it, any player's, takes it over and its decay stops; where several realms reach it, the oldest settlement among the ones that
/// cover it takes it. A tower that belongs to no one claims nothing, so it never helps decide anything. Outside every realm it decays like
/// any building outside a realm (<see cref="RealmDecay"/>).
/// </summary>
public static class OwnerlessBuildings
{
    /// <summary>
    /// The settlement that takes over the building on <paramref name="coord"/>: the oldest (<see cref="TakeoverCandidate.FoundedAt"/>, then
    /// the smaller id) of <paramref name="candidates"/> whose discs claim the hex (<see cref="Territory.Claims"/>, the giant rule
    /// included); null when no realm reaches it.
    /// </summary>
    public static Guid? TakenBy(HexCoord coord, IEnumerable<TakeoverCandidate> candidates, IGiantIndex giants)
    {
        ArgumentNullException.ThrowIfNull(candidates);
        ArgumentNullException.ThrowIfNull(giants);

        Guid? taker = null;
        TakeoverCandidate best = default;
        foreach (var candidate in candidates)
        {
            if (!Territory.Claims(candidate.Discs, coord, giants))
            {
                continue;
            }

            if (taker is null
                || candidate.FoundedAt < best.FoundedAt
                || (candidate.FoundedAt == best.FoundedAt && candidate.SettlementId.CompareTo(best.SettlementId) < 0))
            {
                taker = candidate.SettlementId;
                best = candidate;
            }
        }

        return taker;
    }
}
