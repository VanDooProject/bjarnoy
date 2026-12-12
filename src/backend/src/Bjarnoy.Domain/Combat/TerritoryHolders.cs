using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Combat;

/// <summary>One settlement as the territory rule sees it: its id, centre, buildings and the realm (chain rule) it belongs to.</summary>
public readonly record struct TerritoryClaimant(
    Guid SettlementId, HexCoord Centre, IReadOnlyList<PlacedBuilding> Buildings, ConnectedRealm Realm);

/// <summary>The settlement a hex belongs to and the defence bonus (percent) its claim gives there.</summary>
public readonly record struct TerritoryHolder(Guid SettlementId, double DefenseBonusPercent);

/// <summary>
/// Which settlement holds a hex (<c>docs/design/combat.md</c> section 1), the one rule settlement fights and field battles share:
/// territories of different players can overlap, and where they do the hex belongs to the realm that claimed it first and still
/// covers it (<see cref="RealmClaims"/>; a beach camp always holds its own hex). The settlement is the realm's oldest one whose
/// connected claim covers the hex, and it gives the defence bonus (<see cref="FieldBattleResolver.ClaimAt"/>, giant rule included).
/// </summary>
public static class TerritoryHolders
{
    public static TerritoryHolder? HolderOf(
        HexCoord hex, ClaimHolders holders, IReadOnlyDictionary<Guid, TerritoryClaimant> claimants, IGiantIndex? giants = null)
    {
        ArgumentNullException.ThrowIfNull(holders);
        ArgumentNullException.ThrowIfNull(claimants);

        if (!holders.TryGetHolder(hex, out _, out var settlementId) || !claimants.TryGetValue(settlementId, out var c))
        {
            return null;
        }

        var claim = FieldBattleResolver.ClaimAt(hex, c.Centre, c.Buildings, giants, c.Realm, c.SettlementId);
        return new TerritoryHolder(settlementId, claim.Claims ? claim.DefenseBonusPercent : 0);
    }
}
