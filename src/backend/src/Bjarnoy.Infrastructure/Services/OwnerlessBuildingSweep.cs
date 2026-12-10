using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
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
    /// Hands every building of <paramref name="worldId"/> that belongs to no one and lies inside a settlement's claim to the oldest
    /// such settlement and, with <paramref name="decay"/>, lets the others lose their levels (removed at level 0, a foundation at once).
    /// A taken building keeps its outside-the-realm mark: the new owner's next realm step (<c>Settlement.ApplyRealmState</c>) clears it
    /// and re-rates the settlement, the one path every return to a realm goes through. Saves when anything changed.
    /// </summary>
    /// <returns>The settlements that took a building over, so the caller can bring their realm state up to date.</returns>
    public static async Task<IReadOnlyList<Guid>> RunAsync(
        GameDbContext dbContext, Guid worldId, IGiantIndex giants, DateTimeOffset now, double speedFactor, bool decay,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(giants);

        var rows = await dbContext.PlacedBuildings
            .Where(b => b.SettlementId == null && b.Island!.WorldId == worldId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (rows.Count == 0)
        {
            return [];
        }

        var rowIds = rows.Select(r => r.Id).ToList();
        var runes = (await dbContext.Runes
                .Where(r => r.BuildingId != null && rowIds.Contains(r.BuildingId.Value))
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(r => r.BuildingId!.Value);

        var realms = await PlayerRealms.ForWorldAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var founded = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .Select(s => new { s.Id, s.FoundedAt })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var candidates = founded.Select(s => new TakeoverCandidate(s.Id, s.FoundedAt, realms[s.Id].DiscsOf(s.Id))).ToList();

        var takers = new HashSet<Guid>();
        foreach (var row in rows)
        {
            var building = row.ToPlacedBuilding();
            if (OwnerlessBuildings.TakenBy(building.Coord, candidates, giants) is { } taker)
            {
                row.OutsideRealmSince ??= now;
                row.TakeOver(taker);
                foreach (var rune in runes[row.Id])
                {
                    rune.SettlementId = taker;
                    rune.BuildingId = null;
                }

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
            // The rows here are loaded without their island, so the row rules of the push interceptor cannot name the world.
            dbContext.Outbox.AddBroadcast(worldId, PushKind.WorldSettlements);
            await dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return [.. takers];
    }

    /// <summary>Whether <paramref name="worldId"/> has a building that belongs to no one: the cheap check in front of <see cref="RunAsync"/>.</summary>
    public static Task<bool> AnyAsync(GameDbContext dbContext, Guid worldId, CancellationToken cancellationToken) =>
        dbContext.PlacedBuildings.AsNoTracking().AnyAsync(b => b.SettlementId == null && b.Island!.WorldId == worldId, cancellationToken);
}
