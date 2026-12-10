using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Test setup that stretches a settlement's realm towards a spot with towers, so a test about what happens at some hex (a camp touching
/// the realm, a hex being explored) does not depend on how far that hex happens to lie on the generated map.
/// </summary>
internal static class RealmTowers
{
    /// <summary>
    /// Adds max-level towers to the settlement, each on the line to <paramref name="target"/> at the edge of the claim built so far
    /// (so every one is connected, as a player's would be), until <paramref name="target"/> lies within the reach of the last one.
    /// </summary>
    /// <param name="centre">The settlement's centre.</param>
    /// <param name="centreClaimRadius">The claim radius of the centre disc, where the first tower may stand.</param>
    /// <param name="centreReach">How far from the centre the effect in question reaches (a claim touch, the explored radius).</param>
    /// <param name="towerReach">The same for a max-level tower, measured from the tower's hex.</param>
    public static async Task AddTowardsAsync(
        GameDbContext db, Guid settlementId, HexCoord centre, int centreClaimRadius, int centreReach, int towerReach, HexCoord target,
        CancellationToken cancellationToken)
    {
        var level = BuildingCatalogue.MaxLevelFor(BuildingType.Tower);
        var towerClaimRadius = Settlement.TowerClaimRadius(level);
        var edge = centre;
        var claimRadius = centreClaimRadius;
        var reach = centreReach;
        var towers = new List<HexCoord>();
        while (edge.DistanceTo(target) > reach)
        {
            // The farthest hex on the way to the target that the claim built so far still covers.
            var next = HexCoord.Line(edge, target).Where(h => h != target && h.DistanceTo(edge) <= claimRadius).Last();
            if (next == edge)
            {
                throw new InvalidOperationException($"The towers cannot get any closer to {target} than {edge}.");
            }

            towers.Add(next);
            edge = next;
            claimRadius = towerClaimRadius;
            reach = towerReach;
        }

        var owner = await db.Settlements.SingleAsync(s => s.Id == settlementId, cancellationToken);
        foreach (var tower in towers)
        {
            owner.Buildings.Add(new PlacedBuildingEntity { Q = tower.Q, R = tower.R, Type = BuildingType.Tower, Level = level });
        }

        await db.SaveChangesAsync(cancellationToken);
    }
}
