using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// The holders of every hex of a world: the resolved <see cref="RealmClaims"/> of each island. The one lookup "which realm holds this
/// hex" for the territory rule, ownerless takeover and wildlife camps (<c>docs/tech/realm-claims.md</c>).
/// </summary>
/// <remarks>
/// A realm lives on one island, but its discs can reach over water onto another island's hexes. Where the claims of two islands
/// name a holder for the same hex, the older settlement (the smaller id) is the holder, so the answer never depends on the order
/// of the islands.
/// </remarks>
public sealed class ClaimHolders
{
    private readonly IReadOnlyList<RealmClaims> _islands;

    public ClaimHolders(IEnumerable<RealmClaims> islands)
    {
        ArgumentNullException.ThrowIfNull(islands);
        _islands = [.. islands];
    }

    /// <summary>No settlements: no hex is held.</summary>
    public static ClaimHolders Empty { get; } = new([]);

    /// <summary>The realm holding <paramref name="hex"/> and the settlement of it that does.</summary>
    public bool TryGetHolder(HexCoord hex, out RealmKey realm, out Guid settlementId)
    {
        realm = default;
        settlementId = default;
        var found = false;
        foreach (var island in _islands)
        {
            if (island.TryGetHolder(hex, out var r, out var id) && (!found || id.CompareTo(settlementId) < 0))
            {
                realm = r;
                settlementId = id;
                found = true;
            }
        }

        return found;
    }

    /// <summary>Every held hex with its realm and holder settlement (where two islands' claims name a holder, the older settlement's).</summary>
    public IEnumerable<(HexCoord Hex, RealmKey Realm, Guid SettlementId)> Holders() =>
        _islands.SelectMany(i => i.Holders())
            .GroupBy(h => h.Hex)
            .Select(g => g.OrderBy(h => h.SettlementId).First());

    /// <summary>Whether some realm holds <paramref name="hex"/>.</summary>
    public bool IsHeld(HexCoord hex) => TryGetHolder(hex, out _, out _);
}
