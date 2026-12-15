using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// The holders of every hex of a world: the one resolved <see cref="RealmClaims"/> of all its realms. The one lookup "which realm
/// holds this hex" for the territory rule, ownerless takeover and wildlife camps (<c>docs/tech/realm-claims.md</c>).
/// </summary>
/// <remarks>
/// A thin wrapper: the realms of every island compete in the same resolve, so overlaps across water follow the first-claim rule
/// like any other overlap.
/// </remarks>
public sealed class ClaimHolders
{
    private readonly IReadOnlyList<RealmClaims> _claims;

    public ClaimHolders(RealmClaims claims)
    {
        ArgumentNullException.ThrowIfNull(claims);
        _claims = [claims];
    }

    private ClaimHolders(IReadOnlyList<RealmClaims> claims) => _claims = claims;

    /// <summary>
    /// The holders of several islands' resolves as one lookup: each island resolves on its own (realm claims never reach another
    /// island), so a hex is held by the island that resolved it.
    /// </summary>
    public static ClaimHolders Merge(IEnumerable<ClaimHolders> parts)
    {
        ArgumentNullException.ThrowIfNull(parts);
        var claims = parts.SelectMany(p => p._claims).ToList();
        return claims.Count == 0 ? Empty : new ClaimHolders(claims);
    }

    /// <summary>No settlements: no hex is held.</summary>
    public static ClaimHolders Empty { get; } = new(RealmClaims.Resolve([], [], DateTimeOffset.UnixEpoch, GiantIndex.Empty, ClaimGround.Everywhere));

    /// <summary>The realm holding <paramref name="hex"/> and the settlement of it that does.</summary>
    public bool TryGetHolder(HexCoord hex, out RealmKey realm, out Guid settlementId)
    {
        foreach (var claims in _claims)
        {
            if (claims.TryGetHolder(hex, out realm, out settlementId))
            {
                return true;
            }
        }

        realm = default;
        settlementId = Guid.Empty;
        return false;
    }

    /// <summary>Every held hex with its realm and holder settlement.</summary>
    public IEnumerable<(HexCoord Hex, RealmKey Realm, Guid SettlementId)> Holders() => _claims.SelectMany(c => c.Holders());

    /// <summary>Whether some realm holds <paramref name="hex"/>.</summary>
    public bool IsHeld(HexCoord hex) => TryGetHolder(hex, out _, out _);
}
