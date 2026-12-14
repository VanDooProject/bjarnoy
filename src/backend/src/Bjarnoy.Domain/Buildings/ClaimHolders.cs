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
    private readonly RealmClaims _claims;

    public ClaimHolders(RealmClaims claims)
    {
        ArgumentNullException.ThrowIfNull(claims);
        _claims = claims;
    }

    /// <summary>No settlements: no hex is held.</summary>
    public static ClaimHolders Empty { get; } = new(RealmClaims.Resolve([], [], DateTimeOffset.UnixEpoch, GiantIndex.Empty, ClaimGround.Everywhere));

    /// <summary>The realm holding <paramref name="hex"/> and the settlement of it that does.</summary>
    public bool TryGetHolder(HexCoord hex, out RealmKey realm, out Guid settlementId) =>
        _claims.TryGetHolder(hex, out realm, out settlementId);

    /// <summary>Every held hex with its realm and holder settlement.</summary>
    public IEnumerable<(HexCoord Hex, RealmKey Realm, Guid SettlementId)> Holders() => _claims.Holders();

    /// <summary>Whether some realm holds <paramref name="hex"/>.</summary>
    public bool IsHeld(HexCoord hex) => TryGetHolder(hex, out _, out _);
}
