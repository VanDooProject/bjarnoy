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
    /// Each settlement of <paramref name="settlements"/> mapped to its realm: the stored <see cref="SettlementEntity.RealmId"/> and the
    /// oldest member's name (read from the list, or from the database when the oldest member is not in it).
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, RealmLabel>> ForAsync(
        WorldDbContext dbContext, IReadOnlyCollection<SettlementEntity> settlements, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(settlements);

        var names = settlements.ToDictionary(s => s.Id, s => s.Name);
        var missing = settlements.Select(s => s.RealmId).Where(id => !names.ContainsKey(id)).Distinct().ToList();
        if (missing.Count > 0)
        {
            var rows = await dbContext.Settlements
                .AsNoTracking()
                .Where(s => missing.Contains(s.Id))
                .Select(s => new { s.Id, s.Name })
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var row in rows)
            {
                names[row.Id] = row.Name;
            }
        }

        return settlements.ToDictionary(s => s.Id, s => new RealmLabel(s.RealmId, names.GetValueOrDefault(s.RealmId, s.Name)));
    }

    /// <summary>The realm of one stored settlement (read-only).</summary>
    public static async Task<RealmLabel> ForSettlementAsync(
        WorldDbContext dbContext, SettlementEntity entity, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(entity);
        var labels = await ForAsync(dbContext, [entity], cancellationToken).ConfigureAwait(false);
        return labels[entity.Id];
    }
}
