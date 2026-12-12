namespace Bjarnoy.Domain.World;

/// <summary>A set of realms that see for each other (<c>docs/design/map-fog-v2.md</c> §1a): the members of one guild, or a single realm.</summary>
/// <param name="Key"><c>g:&lt;guildId&gt;</c> for a guild, <c>o:&lt;ownerId&gt;</c> for a realm that shares its sight with nobody.</param>
/// <param name="Members">The owner ids of the group, ordinal order.</param>
public sealed record SightGroup(string Key, IReadOnlyList<string> Members);

/// <summary>
/// Who shares sight with whom: the one place the member list of a viewer's group is derived (<c>ExploredAreaService</c>, for the
/// viewer asking) and the group of every realm of a world is (the scheduler's sight index), so the two cannot disagree.
/// </summary>
public static class SightGroups
{
    /// <summary>
    /// The owner ids whose vision <paramref name="ownerId"/> shares: its own first, then every other owner id of its guild's members
    /// (<paramref name="guildOwnerIds"/>, in any order and with duplicates), ordinal order. Just the viewer's own outside a guild.
    /// </summary>
    public static IReadOnlyList<string> MemberOwnerIds(string ownerId, IEnumerable<string> guildOwnerIds)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(ownerId);
        ArgumentNullException.ThrowIfNull(guildOwnerIds);
        return [ownerId, .. guildOwnerIds.Where(o => o != ownerId).Distinct().Order(StringComparer.Ordinal)];
    }

    /// <summary>
    /// The group of every realm in <paramref name="owners"/> (the owner ids of the settlements and armies of a world, with the account
    /// that holds each). A realm of an account in a guild (<paramref name="guildOf"/>: account to undisbanded guild) is in that guild's
    /// group, with every other owner id of the guild's accounts; everyone else, and every anonymous account, is a group of one.
    /// </summary>
    public static IReadOnlyDictionary<string, SightGroup> Resolve(
        IEnumerable<(string OwnerId, Guid UserId)> owners, IReadOnlyDictionary<Guid, Guid> guildOf, Guid anonymousUserId)
    {
        ArgumentNullException.ThrowIfNull(owners);
        ArgumentNullException.ThrowIfNull(guildOf);

        var rows = owners.Distinct().ToList();
        var byGuild = rows
            .Where(r => r.UserId != anonymousUserId && guildOf.ContainsKey(r.UserId))
            .GroupBy(r => guildOf[r.UserId])
            .ToDictionary(g => g.Key, g => (IReadOnlyList<string>)[.. g.Select(r => r.OwnerId).Distinct().Order(StringComparer.Ordinal)]);

        var groups = new Dictionary<string, SightGroup>(StringComparer.Ordinal);
        foreach (var (ownerId, userId) in rows)
        {
            if (userId != anonymousUserId && guildOf.TryGetValue(userId, out var guildId))
            {
                groups[ownerId] = new SightGroup($"g:{guildId}", byGuild[guildId]);
            }
            else
            {
                groups.TryAdd(ownerId, new SightGroup($"o:{ownerId}", [ownerId]));
            }
        }

        return groups;
    }
}
