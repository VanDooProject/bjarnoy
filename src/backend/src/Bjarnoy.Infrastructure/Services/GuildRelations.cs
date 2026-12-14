using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>How two accounts of one world stand towards each other through their guilds.</summary>
public enum GuildRelation
{
    /// <summary>Not in the same guild and no active peace treaty between their guilds (or one of them is in no guild).</summary>
    None,

    /// <summary>Members of the same guild.</summary>
    SameGuild,

    /// <summary>Members of two guilds that have an active peace treaty.</summary>
    Treaty,
}

/// <summary>The one place that decides guild friendship: gates, bridges and the world map's realm colours all read it.</summary>
public static class GuildRelations
{
    /// <summary>Loads a world's guild memberships and active peace treaties (two queries) into a lookup of two user ids.</summary>
    public static Task<Func<Guid, Guid, GuildRelation>> LoadAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken) =>
        LoadCoreAsync(db, worldId, null, cancellationToken);

    /// <summary>
    /// <see cref="LoadAsync"/> for the accounts of <paramref name="users"/> only: their memberships, the active treaties of their guilds and
    /// the members of those guilds and of the guilds at peace with them, instead of every guild of the world. The lookup answers exactly as
    /// the world-wide one for every pair of which at least one account is in <paramref name="users"/> (a pair of two others may read as
    /// <see cref="GuildRelation.None"/> although they are guildmates).
    /// </summary>
    public static Task<Func<Guid, Guid, GuildRelation>> LoadForAsync(
        WorldDbContext db, Guid worldId, IEnumerable<Guid> users, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(users);
        return LoadCoreAsync(db, worldId, [.. users.Distinct()], cancellationToken);
    }

    private static async Task<Func<Guid, Guid, GuildRelation>> LoadCoreAsync(
        WorldDbContext db, Guid worldId, List<Guid>? users, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        List<(Guid UserId, Guid GuildId)> memberships;
        List<(Guid ProposerGuildId, Guid TargetGuildId)> treaties;
        if (users is null)
        {
            memberships = (await db.GuildMemberships
                .AsNoTracking()
                .Where(m => m.Guild!.WorldId == worldId && m.Guild.DisbandedAt == null)
                .Select(m => new { m.UserId, m.GuildId })
                .ToListAsync(cancellationToken).ConfigureAwait(false)).ConvertAll(m => (m.UserId, m.GuildId));
            treaties = (await db.GuildPeaceTreaties
                .AsNoTracking()
                .Where(t => t.Status == PeaceTreatyStatus.Active && t.ProposerGuild!.WorldId == worldId)
                .Select(t => new { t.ProposerGuildId, t.TargetGuildId })
                .ToListAsync(cancellationToken).ConfigureAwait(false)).ConvertAll(t => (t.ProposerGuildId, t.TargetGuildId));
        }
        else
        {
            var ownGuilds = await db.GuildMemberships
                .AsNoTracking()
                .Where(m => users.Contains(m.UserId) && m.Guild!.WorldId == worldId && m.Guild.DisbandedAt == null)
                .Select(m => m.GuildId)
                .Distinct()
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            treaties = (await db.GuildPeaceTreaties
                .AsNoTracking()
                .Where(t => t.Status == PeaceTreatyStatus.Active && t.ProposerGuild!.WorldId == worldId
                    && (ownGuilds.Contains(t.ProposerGuildId) || ownGuilds.Contains(t.TargetGuildId)))
                .Select(t => new { t.ProposerGuildId, t.TargetGuildId })
                .ToListAsync(cancellationToken).ConfigureAwait(false)).ConvertAll(t => (t.ProposerGuildId, t.TargetGuildId));

            // The members of the guilds the users are in and of the guilds at peace with them: the other side of every pair asked.
            var guilds = ownGuilds.Concat(treaties.SelectMany(t => new[] { t.ProposerGuildId, t.TargetGuildId })).Distinct().ToList();
            memberships = guilds.Count == 0
                ? []
                : (await db.GuildMemberships
                    .AsNoTracking()
                    .Where(m => guilds.Contains(m.GuildId) && m.Guild!.WorldId == worldId && m.Guild.DisbandedAt == null)
                    .Select(m => new { m.UserId, m.GuildId })
                    .ToListAsync(cancellationToken).ConfigureAwait(false)).ConvertAll(m => (m.UserId, m.GuildId));
        }

        var guildOf = memberships.ToDictionary(m => m.UserId, m => m.GuildId);
        var atPeace = treaties.SelectMany(t => new[] { (t.ProposerGuildId, t.TargetGuildId), (t.TargetGuildId, t.ProposerGuildId) }).ToHashSet();
        return (a, b) =>
        {
            if (!guildOf.TryGetValue(a, out var ga) || !guildOf.TryGetValue(b, out var gb)) return GuildRelation.None;
            if (ga == gb) return GuildRelation.SameGuild;
            return atPeace.Contains((ga, gb)) ? GuildRelation.Treaty : GuildRelation.None;
        };
    }

    /// <summary>
    /// Whether two sides are hostile (<see cref="FieldBattleResolver.IsHostile"/>): not the same owner, not in the same guild, and no
    /// peace treaty between their guilds. The owner is the account.
    /// </summary>
    public static bool AreHostile(Func<Guid, Guid, GuildRelation> relationOf, Guid userA, Guid userB)
    {
        ArgumentNullException.ThrowIfNull(relationOf);
        var relation = relationOf(userA, userB);
        return FieldBattleResolver.IsHostile(
            userA == userB,
            relation == GuildRelation.SameGuild,
            relation == GuildRelation.Treaty);
    }
}
