using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>A settlement's linked realm: the id and name of its oldest member (<c>docs/design/economy.md</c> section 5, "A linked group is one realm").</summary>
public readonly record struct RealmLabel(Guid RealmId, string Name);

/// <summary>
/// Resolves which linked realm each settlement of a list belongs to, for every list that shows a realm once or under the
/// oldest member's name: the world lists, the leaderboard, the rival view. One place, so they all agree.
/// </summary>
public static class LinkedRealmNames
{
    /// <summary>
    /// Each settlement of <paramref name="settlements"/> (with its <see cref="SettlementEntity.Buildings"/> loaded) mapped to its realm.
    /// A realm's members are all in the list (it is the player-and-island group), so the oldest member's name is always at hand.
    /// Links are detected over the stored claims of the islands (<see cref="PlayerRealms.ResolveWorldAsync"/>, read-only),
    /// <paramref name="utcNow"/> being the wall-clock instant of the request.
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, RealmLabel>> ForAsync(
        WorldDbContext dbContext, Guid worldId, IReadOnlyCollection<SettlementEntity> settlements, DateTimeOffset utcNow,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(settlements);

        var giants = await WorldGiants.IndexAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var now = await PlayerRealms.GameNowAsync(dbContext, worldId, utcNow, cancellationToken).ConfigureAwait(false);
        var resolved = await PlayerRealms.ResolveWorldAsync(
            dbContext, worldId, now, giants, [.. settlements.Select(s => s.IslandId).Distinct()], cancellationToken).ConfigureAwait(false);
        return For(settlements, resolved, giants);
    }

    /// <summary>
    /// <see cref="ForAsync"/> over claims the caller resolved already (<see cref="PlayerRealms.ResolveWorldAsync"/>, which must cover
    /// the islands of <paramref name="settlements"/>), so a request resolves its claims once.
    /// </summary>
    public static IReadOnlyDictionary<Guid, RealmLabel> For(
        IReadOnlyCollection<SettlementEntity> settlements, PlayerRealms.ResolvedClaims resolved, IGiantIndex giants)
    {
        ArgumentNullException.ThrowIfNull(settlements);
        ArgumentNullException.ThrowIfNull(resolved);
        ArgumentNullException.ThrowIfNull(giants);

        var rows = settlements.Select(s => (
            Key: (PlayerRealms.PlayerKey(s.UserId, s.OwnerId), s.IslandId),
            Settlement: new RealmSettlement(
                s.Id, new HexCoord(s.CentreQ, s.CentreR), [.. s.Buildings.Select(b => b.ToPlacedBuilding())]),
            s.FoundedAt)).ToList();

        var realmIds = LinkedGroups.RealmIds(rows, giants, resolved.Realms);
        var names = settlements.ToDictionary(s => s.Id, s => s.Name);
        return settlements.ToDictionary(s => s.Id, s =>
        {
            var realmId = realmIds.GetValueOrDefault(s.Id, s.Id);
            return new RealmLabel(realmId, names.GetValueOrDefault(realmId, s.Name));
        });
    }

    /// <summary>The realm of one stored settlement (read-only).</summary>
    public static async Task<RealmLabel> ForSettlementAsync(
        WorldDbContext dbContext, SettlementEntity entity, DateTimeOffset utcNow, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(entity);

        var group = await PlayerRealms.GroupOf(dbContext, entity).Include(s => s.Buildings).ToListAsync(cancellationToken).ConfigureAwait(false);
        var labels = await ForAsync(dbContext, entity.WorldId, group, utcNow, cancellationToken).ConfigureAwait(false);
        return labels.TryGetValue(entity.Id, out var label) ? label : new RealmLabel(entity.Id, entity.Name);
    }
}
