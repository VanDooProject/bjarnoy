using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.Auth.Admin;

/// <summary>
/// What one user may do in the admin area: their role assignments (direct and through groups) folded into a level per
/// permission, for all worlds and per world. Built by <see cref="AdminPermissionService"/>.
/// </summary>
/// <remarks>
/// A permission that is not world-scoped (<see cref="ApiKeyFeatureInfo.WorldScoped"/>) only counts from an assignment whose
/// world patterns include <c>*</c>; world-scoped ones also count for the worlds an assignment lists or matches by pattern.
/// </remarks>
public sealed class EffectivePermissions
{
    public static readonly EffectivePermissions None = new(false, [], []);

    private readonly Dictionary<string, ApiKeyAccess> _allWorlds;
    private readonly Dictionary<string, Dictionary<Guid, ApiKeyAccess>> _perWorld;

    internal EffectivePermissions(
        bool isSysadmin,
        Dictionary<string, ApiKeyAccess> allWorlds,
        Dictionary<string, Dictionary<Guid, ApiKeyAccess>> perWorld)
    {
        IsSysadmin = isSysadmin;
        _allWorlds = allWorlds;
        _perWorld = perWorld;
    }

    /// <summary>The user holds the system role in all worlds.</summary>
    public bool IsSysadmin { get; }

    /// <summary>Whether the user holds any admin permission at all (the admin area is theirs to open).</summary>
    public bool HasAny => _allWorlds.Count > 0 || _perWorld.Count > 0;

    /// <summary>The level in all worlds (what a request that names no world needs).</summary>
    public ApiKeyAccess AllWorldsLevel(string permission) =>
        _allWorlds.GetValueOrDefault(permission, ApiKeyAccess.None);

    /// <summary>The level in <paramref name="worldId"/>, or in all worlds when it is null.</summary>
    public ApiKeyAccess LevelFor(string permission, Guid? worldId)
    {
        var level = AllWorldsLevel(permission);
        if (worldId is { } id
            && _perWorld.TryGetValue(permission, out var worlds)
            && worlds.TryGetValue(id, out var inWorld)
            && inWorld > level)
        {
            level = inWorld;
        }

        return level;
    }

    /// <summary>The highest level in any world: what the user holds somewhere.</summary>
    public ApiKeyAccess LevelAnywhere(string permission)
    {
        var level = AllWorldsLevel(permission);
        if (_perWorld.TryGetValue(permission, out var worlds) && worlds.Count > 0)
        {
            var best = worlds.Values.Max();
            if (best > level)
            {
                level = best;
            }
        }

        return level;
    }

    /// <summary>
    /// The worlds in which the user holds <paramref name="permission"/> at <paramref name="minimum"/> or more; null means
    /// all worlds (also those created later), an empty set none.
    /// </summary>
    public IReadOnlySet<Guid>? WorldsWith(string permission, ApiKeyAccess minimum)
    {
        if (AllWorldsLevel(permission) >= minimum)
        {
            return null;
        }

        return _perWorld.TryGetValue(permission, out var worlds)
            ? worlds.Where(w => w.Value >= minimum).Select(w => w.Key).ToHashSet()
            : new HashSet<Guid>();
    }

    /// <summary>The world-limited grants of <paramref name="permission"/>, for the permission summary of a user.</summary>
    public IReadOnlyDictionary<Guid, ApiKeyAccess> WorldGrants(string permission) =>
        _perWorld.TryGetValue(permission, out var worlds) ? worlds : new Dictionary<Guid, ApiKeyAccess>();

    /// <summary>Every permission the user holds anywhere, for <c>GET /auth/me</c> and the summary of a user.</summary>
    public IEnumerable<string> HeldPermissions =>
        _allWorlds.Keys.Concat(_perWorld.Keys).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal);
}

/// <summary>
/// Resolves a user's <see cref="EffectivePermissions"/> from the database: one query for the assignments (direct and
/// through groups, joined with the role), plus one narrow read of the world names when some assignment has a pattern other
/// than <c>*</c>. Not cached across requests, so a change applies at once, also on another node; memoised for the lifetime
/// of the service (one request) so the filter, the handler and the contract mapping share one read.
/// </summary>
public sealed class AdminPermissionService(GameDbContext db)
{
    private readonly Dictionary<Guid, Task<EffectivePermissions>> _memo = [];

    public Task<EffectivePermissions> GetAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        if (!_memo.TryGetValue(userId, out var task))
        {
            task = LoadAsync(userId, cancellationToken);
            _memo[userId] = task;
        }

        return task;
    }

    /// <summary>Forgets what was read for this request, after a change to roles, groups or assignments.</summary>
    public void Forget() => _memo.Clear();

    private async Task<EffectivePermissions> LoadAsync(Guid userId, CancellationToken cancellationToken)
    {
        var groupIds = db.GroupMembers.Where(m => m.UserId == userId).Select(m => m.GroupId);
        var rows = await db.Users.AsNoTracking()
            .Where(u => u.Id == userId && !u.IsSystem && u.Status != UserStatus.Banned)
            .SelectMany(u => db.RoleAssignments
                .Where(a => a.UserId == userId || (a.GroupId != null && groupIds.Contains(a.GroupId.Value)))
                .Select(a => new AssignmentRow(a.Role!.IsSystem, a.Role.Permissions, a.WorldIds, a.WorldPatterns)))
            .ToListAsync(cancellationToken);

        if (rows.Count == 0)
        {
            return EffectivePermissions.None;
        }

        List<(Guid Id, string Name)>? worlds = null;
        if (rows.Any(r => r.WorldPatterns.Any(p => !WorldPattern.IsAllWorlds(p))))
        {
            worlds = [.. (await db.Worlds.AsNoTracking()
                .Select(w => new { w.Id, w.Name })
                .ToListAsync(cancellationToken)).Select(w => (w.Id, w.Name))];
        }

        return Fold(rows, worlds);
    }

    public static EffectivePermissions Fold(IReadOnlyList<AssignmentRow> rows, IReadOnlyList<(Guid Id, string Name)>? worlds)
    {
        var allWorlds = new Dictionary<string, ApiKeyAccess>(StringComparer.Ordinal);
        var perWorld = new Dictionary<string, Dictionary<Guid, ApiKeyAccess>>(StringComparer.Ordinal);
        var isSysadmin = false;

        foreach (var row in rows)
        {
            var grants = row.IsSystemRole
                ? ApiKeyFeature.Catalogue.Where(f => f.Admin).ToDictionary(f => f.Id, _ => ApiKeyAccess.ReadWrite)
                : row.Permissions;
            var everywhere = row.WorldPatterns.Any(WorldPattern.IsAllWorlds);
            if (everywhere && row.IsSystemRole)
            {
                isSysadmin = true;
            }

            HashSet<Guid>? scope = null;
            foreach (var (permission, level) in grants)
            {
                var info = ApiKeyFeature.Find(permission);
                if (level == ApiKeyAccess.None || info is not { Admin: true })
                {
                    continue;
                }

                if (everywhere)
                {
                    Raise(allWorlds, permission, level);
                }
                else if (info.WorldScoped)
                {
                    scope ??= ScopeOf(row, worlds);
                    foreach (var world in scope)
                    {
                        if (!perWorld.TryGetValue(permission, out var inWorlds))
                        {
                            perWorld[permission] = inWorlds = [];
                        }

                        Raise(inWorlds, world, level);
                    }
                }
            }
        }

        // A world-scoped level already held in all worlds makes the per-world entries redundant.
        foreach (var permission in perWorld.Keys.ToList())
        {
            if (allWorlds.TryGetValue(permission, out var everywhereLevel))
            {
                foreach (var world in perWorld[permission].Where(w => w.Value <= everywhereLevel).Select(w => w.Key).ToList())
                {
                    perWorld[permission].Remove(world);
                }
            }

            if (perWorld[permission].Count == 0)
            {
                perWorld.Remove(permission);
            }
        }

        return new EffectivePermissions(isSysadmin, allWorlds, perWorld);
    }

    private static HashSet<Guid> ScopeOf(AssignmentRow row, IReadOnlyList<(Guid Id, string Name)>? worlds)
    {
        var scope = row.WorldIds.ToHashSet();
        if (worlds is not null)
        {
            foreach (var world in worlds)
            {
                if (row.WorldPatterns.Any(p => WorldPattern.Matches(p, world.Name)))
                {
                    scope.Add(world.Id);
                }
            }
        }

        return scope;
    }

    private static void Raise<TKey>(Dictionary<TKey, ApiKeyAccess> levels, TKey key, ApiKeyAccess level)
        where TKey : notnull
    {
        if (!levels.TryGetValue(key, out var current) || level > current)
        {
            levels[key] = level;
        }
    }

    /// <summary>The world ids <paramref name="assignment"/> covers right now: its list plus every world a pattern matches.</summary>
    public static IReadOnlyList<Guid> MatchedWorlds(
        IReadOnlyList<Guid> worldIds, IReadOnlyList<string> patterns, IReadOnlyList<(Guid Id, string Name)> worlds) =>
        [.. worlds
            .Where(w => worldIds.Contains(w.Id) || patterns.Any(p => WorldPattern.Matches(p, w.Name)))
            .Select(w => w.Id)];

    public sealed record AssignmentRow(
        bool IsSystemRole, Dictionary<string, ApiKeyAccess> Permissions, List<Guid> WorldIds, List<string> WorldPatterns);
}
