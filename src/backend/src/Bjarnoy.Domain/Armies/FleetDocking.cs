using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Armies;

/// <summary>
/// A settlement as a fleet that reaches one of its hexes sees it: who owns it, where its centre is, and where a working dock stands
/// (a Harbour or Shipyard not left outside the realm).
/// </summary>
/// <param name="SettlementId">The settlement.</param>
/// <param name="OwnerId">The realm owner (what the fleet's own owner is compared with).</param>
/// <param name="UserId">The owner's account (what guild relations are asked about).</param>
/// <param name="Centre">The settlement's centre hex.</param>
/// <param name="HasWorkingDock">Whether a working dock stands anywhere in the settlement.</param>
/// <param name="WorkingDockHexes">The hexes its working docks stand on.</param>
public sealed record FleetDockSite(
    Guid SettlementId, string OwnerId, Guid UserId, HexCoord Centre, bool HasWorkingDock, IReadOnlyCollection<HexCoord> WorkingDockHexes);

/// <summary>What a fleet that reaches a hex does there on a plain move order.</summary>
public enum FleetDockOutcome
{
    /// <summary>Nothing: it stands there like on any other hex.</summary>
    None,

    /// <summary>It docks at an own settlement and folds into its garrison.</summary>
    Fold,

    /// <summary>It lands on a hostile settlement's centre and fights it.</summary>
    Attack,
}

/// <summary>
/// The one rule of "a fleet arriving at this hex docks or attacks" (<c>docs/design/ship-movement.md</c> section 2), asked by the settle
/// (<c>ArmyService.SettleStepAsync</c>) and by the army scheduler's prediction alike, so the two cannot disagree: an own settlement
/// other than the fleet's home with a working dock (reached by its centre or by a dock hex) is folded into; a hostile settlement
/// reached by its centre with a working dock is attacked; anything else changes nothing.
/// </summary>
public static class FleetDocking
{
    /// <summary>The settlement a fleet that reached <paramref name="hex"/> docks at (never <paramref name="homeSettlementId"/>), and whether by its centre.</summary>
    public static (FleetDockSite Site, bool ByCentre)? Find(IEnumerable<FleetDockSite> sites, Guid? homeSettlementId, HexCoord hex)
    {
        ArgumentNullException.ThrowIfNull(sites);
        foreach (var site in sites)
        {
            if (site.SettlementId == homeSettlementId || !site.HasWorkingDock)
            {
                continue;
            }

            var byCentre = site.Centre == hex;
            if (byCentre || site.WorkingDockHexes.Contains(hex))
            {
                return (site, byCentre);
            }
        }

        return null;
    }

    /// <summary>What a fleet of <paramref name="fleetOwnerId"/> does when it reaches <paramref name="hex"/> on a move order.</summary>
    /// <param name="isHostile">Whether the fleet's owner is hostile to the settlement's owner (not a guildmate, not a guild at peace).</param>
    public static (FleetDockOutcome Outcome, FleetDockSite? Site, bool ByCentre) Resolve(
        IEnumerable<FleetDockSite> sites, Guid? homeSettlementId, HexCoord hex, string fleetOwnerId, Func<FleetDockSite, bool> isHostile)
    {
        ArgumentNullException.ThrowIfNull(isHostile);
        if (Find(sites, homeSettlementId, hex) is not { Site: var site, ByCentre: var byCentre })
        {
            return (FleetDockOutcome.None, null, false);
        }

        if (site.OwnerId == fleetOwnerId)
        {
            return (FleetDockOutcome.Fold, site, byCentre);
        }

        return byCentre && isHostile(site) ? (FleetDockOutcome.Attack, site, true) : (FleetDockOutcome.None, site, byCentre);
    }
}
