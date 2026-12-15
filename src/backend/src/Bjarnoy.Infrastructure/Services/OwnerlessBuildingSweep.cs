using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The buildings of a world that belong to no one (<c>PlacedBuildingEntity.SettlementId</c> null: their settlement ended with its
/// Longhouse, <c>docs/design/economy.md</c> section 5): a realm that reaches one takes it over, one that no realm reaches decays like any
/// building outside a realm. The takeover rule is <see cref="OwnerlessBuildings.TakenBy"/>, the decay <see cref="RealmDecay"/>.
/// </summary>
public static class OwnerlessBuildingSweep
{
    /// <summary>
    /// Hands every building of <paramref name="worldId"/> that belongs to no one and lies on ground a realm holds to that realm's
    /// settlement that covers it (the stored claims, <see cref="RealmClaims"/>) and, with <paramref name="decay"/>, lets the others lose their levels (removed at level 0, a foundation at once).
    /// A taken building keeps its outside-the-realm mark: the new owner's next realm step (<c>Settlement.ApplyRealmState</c>) clears it
    /// and re-rates the settlement, the one path every return to a realm goes through. Saves when anything changed.
    /// </summary>
    /// <param name="islandId">Limits the sweep to the buildings on that island (a change on one island cannot reach another's); null sweeps the whole world.</param>
    /// <returns>The settlements that took a building over, so the caller can bring their realm state up to date.</returns>
    public static async Task<IReadOnlyList<Guid>> RunAsync(
        WorldDbContext dbContext, Guid worldId, IGiantIndex giants, DateTimeOffset now, double speedFactor, bool decay,
        CancellationToken cancellationToken, Guid? islandId = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(giants);

        var rows = await dbContext.PlacedBuildings
            .Where(b => b.SettlementId == null && b.Island!.WorldId == worldId && (islandId == null || b.IslandId == islandId))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (rows.Count == 0)
        {
            return [];
        }

        // An ownerless building is only taken by a realm of its own island: only the islands the rows stand on are resolved.
        var holders = (await PlayerRealms.ResolveIslandsAsync(
            dbContext, worldId, [.. rows.Select(r => r.IslandId).Distinct()], now, giants, cancellationToken).ConfigureAwait(false)).Holders;

        var takers = new HashSet<Guid>();
        foreach (var row in rows)
        {
            var building = row.ToPlacedBuilding();
            if (OwnerlessBuildings.TakenBy(building.Coord, holders) is { } taker)
            {
                row.OutsideRealmSince ??= now;
                row.TakeOver(taker);
                takers.Add(taker);
                continue;
            }

            if (!decay)
            {
                continue;
            }

            var step = RealmDecay.StepFor(building, isInside: false, now, speedFactor);
            switch (step.Kind)
            {
                case RealmStepKind.LeaveRealm:
                    row.OutsideRealmSince = now;
                    break;
                case RealmStepKind.CancelFoundation:
                case RealmStepKind.Decay when step.LevelsLost >= building.Level:
                    dbContext.PlacedBuildings.Remove(row);
                    break;
                case RealmStepKind.Decay:
                    row.Level = building.Level - step.LevelsLost;
                    row.OutsideRealmSince = building.OutsideRealmSince + (BuildingCatalogue.DecayInterval(building.Type, speedFactor) * step.LevelsLost);
                    break;
            }
        }

        if (dbContext.ChangeTracker.HasChanges())
        {
            await dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return [.. takers];
    }

    /// <summary>Whether <paramref name="worldId"/> has a building that belongs to no one: the cheap check in front of <see cref="RunAsync"/>.</summary>
    public static Task<bool> AnyAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken, Guid? islandId = null) =>
        dbContext.PlacedBuildings.AsNoTracking()
            .AnyAsync(b => b.SettlementId == null && b.Island!.WorldId == worldId && (islandId == null || b.IslandId == islandId), cancellationToken);
}
