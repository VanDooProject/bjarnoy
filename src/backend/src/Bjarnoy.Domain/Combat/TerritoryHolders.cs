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
/// territories of different players can overlap, and where they do the hex belongs to the oldest settlement (the smallest id; ids are
/// time-ordered UUIDv7) whose connected claim covers it (<see cref="FieldBattleResolver.ClaimAt"/>, giant rule included). A beach camp
/// always holds its own hex.
/// </summary>
public static class TerritoryHolders
{
    public static TerritoryHolder? HolderOf(HexCoord hex, IEnumerable<TerritoryClaimant> claimants, IGiantIndex? giants = null)
    {
        ArgumentNullException.ThrowIfNull(claimants);

        TerritoryHolder? best = null;
        var bestIsCamp = false;
        foreach (var c in claimants)
        {
            var ownCamp = c.Centre == hex && Settlement.HasBeachCampAt(c.Buildings, c.Centre);
            if (bestIsCamp && !ownCamp)
            {
                continue;
            }

            var claim = FieldBattleResolver.ClaimAt(hex, c.Centre, c.Buildings, giants, c.Realm, c.SettlementId);
            if (!claim.Claims && !ownCamp)
            {
                continue;
            }

            var older = best is not { } current || c.SettlementId.CompareTo(current.SettlementId) < 0;
            if ((ownCamp && !bestIsCamp) || older)
            {
                best = new TerritoryHolder(c.SettlementId, claim.Claims ? claim.DefenseBonusPercent : 0);
                bestIsCamp = ownCamp;
            }
        }

        return best;
    }
}
