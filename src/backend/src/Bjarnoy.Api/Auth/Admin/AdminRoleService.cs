using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.Auth.Admin;

public enum AdminRoleOutcome
{
    Ok,
    NotFound,

    /// <summary>The input is not valid; <see cref="AdminRoleResult{T}.Errors"/> says which field.</summary>
    Invalid,

    /// <summary>The change is not allowed in the current state (locked role, last sysadmin, duplicate assignment).</summary>
    Conflict,
}

public sealed record AdminRoleResult<T>(
    AdminRoleOutcome Outcome,
    T? Value = default,
    IReadOnlyDictionary<string, string[]>? Errors = null,
    string? Message = null)
{
    public static AdminRoleResult<T> Ok(T value) => new(AdminRoleOutcome.Ok, value);

    public static AdminRoleResult<T> NotFound() => new(AdminRoleOutcome.NotFound);

    public static AdminRoleResult<T> Invalid(string field, string error) =>
        new(AdminRoleOutcome.Invalid, Errors: new Dictionary<string, string[]> { [field] = [error] });

    public static AdminRoleResult<T> Conflict(string message) => new(AdminRoleOutcome.Conflict, Message: message);
}

/// <summary>A role with how many assignments hold it.</summary>
public sealed record RoleWithCount(RoleEntity Role, int AssignmentCount);

/// <summary>A group with how many users are in it.</summary>
public sealed record GroupWithCount(GroupEntity Group, int MemberCount);

/// <summary>An assignment with the names the admin UI shows and the worlds it covers right now.</summary>
public sealed record AssignmentView(
    RoleAssignmentEntity Assignment,
    string RoleName,
    string? UserName,
    string? GroupName,
    IReadOnlyList<Guid> MatchedWorldIds);

/// <summary>What the admin user list shows about one account's roles.</summary>
public sealed record UserRoleSummary(bool IsSysadmin, bool HasAdminPermissions, IReadOnlyList<string> Roles)
{
    public static readonly UserRoleSummary None = new(false, false, []);
}

/// <summary>
/// Roles, groups, memberships and role assignments (docs/tech/admin-permissions.md): validation, and the one invariant
/// that at least one active account holds the Sysadmin role in all worlds. Every change that could remove a sysadmin runs
/// in a transaction that first takes a database-wide advisory lock, applies the change and checks the invariant before
/// committing, so two parallel removals cannot both pass.
/// </summary>
public sealed class AdminRoleService(GameDbContext db, TimeProvider timeProvider, AdminPermissionService permissions)
{
    public const string LastSysadminMessage = "At least one sysadmin must remain.";

    private const int NameMaxLength = 50;
    private const int DescriptionMaxLength = 300;

    // Arbitrary constant for pg_advisory_xact_lock: serialises the sysadmin-affecting changes of all nodes.
    private const long SysadminLockKey = 7_352_001;

    // ---- roles ----

    public async Task<IReadOnlyList<RoleWithCount>> ListRolesAsync(CancellationToken ct)
    {
        var roles = await db.Roles.AsNoTracking().OrderBy(r => r.Name).ToListAsync(ct);
        var counts = await db.RoleAssignments.AsNoTracking()
            .GroupBy(a => a.RoleId)
            .Select(g => new { RoleId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.RoleId, g => g.Count, ct);
        return [.. roles.Select(r => new RoleWithCount(r, counts.GetValueOrDefault(r.Id)))];
    }

    public async Task<AdminRoleResult<RoleWithCount>> GetRoleAsync(Guid id, CancellationToken ct)
    {
        var role = await db.Roles.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct);
        return role is null
            ? AdminRoleResult<RoleWithCount>.NotFound()
            : AdminRoleResult<RoleWithCount>.Ok(
                new RoleWithCount(role, await db.RoleAssignments.CountAsync(a => a.RoleId == id, ct)));
    }

    public async Task<AdminRoleResult<RoleWithCount>> CreateRoleAsync(
        string? name, string? description, IReadOnlyDictionary<string, ApiKeyAccess>? grants, CancellationToken ct)
    {
        var checkedInput = await ValidateRoleAsync(null, name, description, grants, ct);
        if (checkedInput.Failure is { } failure)
        {
            return failure;
        }

        var now = timeProvider.GetUtcNow();
        var role = new RoleEntity
        {
            Name = checkedInput.Name!,
            Description = checkedInput.Description,
            Permissions = checkedInput.Permissions!,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Roles.Add(role);
        await db.SaveChangesAsync(ct);
        return AdminRoleResult<RoleWithCount>.Ok(new RoleWithCount(role, 0));
    }

    public async Task<AdminRoleResult<RoleWithCount>> UpdateRoleAsync(
        Guid id, string? name, string? description, IReadOnlyDictionary<string, ApiKeyAccess>? grants, CancellationToken ct)
    {
        var role = await db.Roles.FirstOrDefaultAsync(r => r.Id == id, ct);
        if (role is null)
        {
            return AdminRoleResult<RoleWithCount>.NotFound();
        }

        if (role.IsSystem)
        {
            return AdminRoleResult<RoleWithCount>.Conflict("The Sysadmin role is locked.");
        }

        var checkedInput = await ValidateRoleAsync(id, name, description, grants, ct);
        if (checkedInput.Failure is { } failure)
        {
            return failure;
        }

        // A role can carry admin.sysadmin, so taking it away can remove the last sysadmin.
        return await GuardSysadminAsync(async () =>
        {
            role.Name = checkedInput.Name!;
            role.Description = checkedInput.Description;
            role.Permissions = checkedInput.Permissions!;
            role.UpdatedAt = timeProvider.GetUtcNow();
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<RoleWithCount>.Ok(
                new RoleWithCount(role, await db.RoleAssignments.CountAsync(a => a.RoleId == id, ct)));
        }, ct);
    }

    public async Task<AdminRoleResult<bool>> DeleteRoleAsync(Guid id, CancellationToken ct)
    {
        var role = await db.Roles.FirstOrDefaultAsync(r => r.Id == id, ct);
        if (role is null)
        {
            return AdminRoleResult<bool>.NotFound();
        }

        if (role.IsSystem)
        {
            return AdminRoleResult<bool>.Conflict("The Sysadmin role is locked.");
        }

        // Its assignments go with it (cascade); the role may carry admin.sysadmin, so the invariant is checked.
        return await GuardSysadminAsync(async () =>
        {
            db.Roles.Remove(role);
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<bool>.Ok(true);
        }, ct);
    }

    private sealed record CheckedRole(
        string? Name, string? Description, Dictionary<string, ApiKeyAccess>? Permissions, AdminRoleResult<RoleWithCount>? Failure);

    private async Task<CheckedRole> ValidateRoleAsync(
        Guid? existingId, string? name, string? description, IReadOnlyDictionary<string, ApiKeyAccess>? grants, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var trimmedName = name?.Trim() ?? string.Empty;
        if (trimmedName.Length is 0 or > NameMaxLength)
        {
            errors["name"] = [$"The name needs 1 to {NameMaxLength} characters."];
        }
        else
        {
            var lower = trimmedName.ToLowerInvariant();
            var taken = await db.Roles.AsNoTracking()
                .AnyAsync(r => r.Id != existingId && r.Name.ToLower() == lower, ct);
            if (taken)
            {
                errors["name"] = ["A role with this name already exists."];
            }
        }

        var trimmedDescription = string.IsNullOrWhiteSpace(description) ? null : description.Trim();
        if (trimmedDescription is { Length: > DescriptionMaxLength })
        {
            errors["description"] = [$"The description may be at most {DescriptionMaxLength} characters."];
        }

        var normalised = new Dictionary<string, ApiKeyAccess>(StringComparer.Ordinal);
        var permissionErrors = new List<string>();
        foreach (var (permission, level) in grants ?? new Dictionary<string, ApiKeyAccess>())
        {
            if (ApiKeyFeature.Find(permission) is not { Admin: true })
            {
                permissionErrors.Add($"Unknown permission '{permission}'.");
            }
            else if (!Enum.IsDefined(level))
            {
                permissionErrors.Add($"Permission '{permission}' needs Read or ReadWrite.");
            }
            else if (level != ApiKeyAccess.None)
            {
                normalised[permission] = level;
            }
        }

        if (permissionErrors.Count > 0)
        {
            errors["permissions"] = [.. permissionErrors];
        }

        return errors.Count > 0
            ? new CheckedRole(null, null, null, new AdminRoleResult<RoleWithCount>(AdminRoleOutcome.Invalid, Errors: errors))
            : new CheckedRole(trimmedName, trimmedDescription, normalised, null);
    }

    // ---- groups ----

    public async Task<IReadOnlyList<GroupWithCount>> ListGroupsAsync(CancellationToken ct)
    {
        var groups = await db.Groups.AsNoTracking().OrderBy(g => g.Name).ToListAsync(ct);
        var counts = await db.GroupMembers.AsNoTracking()
            .GroupBy(m => m.GroupId)
            .Select(g => new { GroupId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.GroupId, g => g.Count, ct);
        return [.. groups.Select(g => new GroupWithCount(g, counts.GetValueOrDefault(g.Id)))];
    }

    public async Task<AdminRoleResult<GroupWithCount>> CreateGroupAsync(string? name, string? description, CancellationToken ct)
    {
        var (checkedName, checkedDescription, failure) = await ValidateGroupAsync(null, name, description, ct);
        if (failure is not null)
        {
            return failure;
        }

        var group = new GroupEntity { Name = checkedName!, Description = checkedDescription, CreatedAt = timeProvider.GetUtcNow() };
        db.Groups.Add(group);
        await db.SaveChangesAsync(ct);
        return AdminRoleResult<GroupWithCount>.Ok(new GroupWithCount(group, 0));
    }

    public async Task<AdminRoleResult<GroupWithCount>> UpdateGroupAsync(Guid id, string? name, string? description, CancellationToken ct)
    {
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id, ct);
        if (group is null)
        {
            return AdminRoleResult<GroupWithCount>.NotFound();
        }

        var (checkedName, checkedDescription, failure) = await ValidateGroupAsync(id, name, description, ct);
        if (failure is not null)
        {
            return failure;
        }

        group.Name = checkedName!;
        group.Description = checkedDescription;
        await db.SaveChangesAsync(ct);
        return AdminRoleResult<GroupWithCount>.Ok(
            new GroupWithCount(group, await db.GroupMembers.CountAsync(m => m.GroupId == id, ct)));
    }

    public async Task<AdminRoleResult<bool>> DeleteGroupAsync(Guid id, CancellationToken ct) =>
        await GuardSysadminAsync<bool>(async () =>
        {
            var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id, ct);
            if (group is null)
            {
                return AdminRoleResult<bool>.NotFound();
            }

            // Its memberships and assignments go with it (cascade).
            db.Groups.Remove(group);
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<bool>.Ok(true);
        }, ct);

    private async Task<(string? Name, string? Description, AdminRoleResult<GroupWithCount>? Failure)> ValidateGroupAsync(
        Guid? existingId, string? name, string? description, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var trimmedName = name?.Trim() ?? string.Empty;
        if (trimmedName.Length is 0 or > NameMaxLength)
        {
            errors["name"] = [$"The name needs 1 to {NameMaxLength} characters."];
        }
        else
        {
            var lower = trimmedName.ToLowerInvariant();
            if (await db.Groups.AsNoTracking().AnyAsync(g => g.Id != existingId && g.Name.ToLower() == lower, ct))
            {
                errors["name"] = ["A group with this name already exists."];
            }
        }

        var trimmedDescription = string.IsNullOrWhiteSpace(description) ? null : description.Trim();
        if (trimmedDescription is { Length: > DescriptionMaxLength })
        {
            errors["description"] = [$"The description may be at most {DescriptionMaxLength} characters."];
        }

        return errors.Count > 0
            ? (null, null, new AdminRoleResult<GroupWithCount>(AdminRoleOutcome.Invalid, Errors: errors))
            : (trimmedName, trimmedDescription, null);
    }

    public async Task<AdminRoleResult<IReadOnlyList<UserEntity>>> ListMembersAsync(Guid groupId, CancellationToken ct)
    {
        if (!await db.Groups.AsNoTracking().AnyAsync(g => g.Id == groupId, ct))
        {
            return AdminRoleResult<IReadOnlyList<UserEntity>>.NotFound();
        }

        var users = await db.GroupMembers.AsNoTracking()
            .Where(m => m.GroupId == groupId)
            .Select(m => m.User!)
            .OrderBy(u => u.UserName)
            .ToListAsync(ct);
        return AdminRoleResult<IReadOnlyList<UserEntity>>.Ok(users);
    }

    public async Task<AdminRoleResult<UserEntity>> AddMemberAsync(Guid groupId, Guid userId, CancellationToken ct)
    {
        if (!await db.Groups.AsNoTracking().AnyAsync(g => g.Id == groupId, ct))
        {
            return AdminRoleResult<UserEntity>.NotFound();
        }

        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId && !u.IsSystem, ct);
        if (user is null)
        {
            return AdminRoleResult<UserEntity>.Invalid("userId", "The user does not exist.");
        }

        if (await db.GroupMembers.AnyAsync(m => m.GroupId == groupId && m.UserId == userId, ct))
        {
            return AdminRoleResult<UserEntity>.Ok(user);
        }

        db.GroupMembers.Add(new GroupMemberEntity { GroupId = groupId, UserId = userId, AddedAt = timeProvider.GetUtcNow() });
        await db.SaveChangesAsync(ct);
        permissions.Forget();
        return AdminRoleResult<UserEntity>.Ok(user);
    }

    public async Task<AdminRoleResult<bool>> RemoveMemberAsync(Guid groupId, Guid userId, CancellationToken ct) =>
        await GuardSysadminAsync<bool>(async () =>
        {
            var member = await db.GroupMembers.FirstOrDefaultAsync(m => m.GroupId == groupId && m.UserId == userId, ct);
            if (member is null)
            {
                return AdminRoleResult<bool>.NotFound();
            }

            db.GroupMembers.Remove(member);
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<bool>.Ok(true);
        }, ct);

    // ---- assignments ----

    public async Task<IReadOnlyList<AssignmentView>> ListAssignmentsAsync(
        Guid? userId, Guid? groupId, Guid? roleId, CancellationToken ct)
    {
        var query = db.RoleAssignments.AsNoTracking().AsQueryable();
        if (userId is { } u)
        {
            query = query.Where(a => a.UserId == u);
        }

        if (groupId is { } g)
        {
            query = query.Where(a => a.GroupId == g);
        }

        if (roleId is { } r)
        {
            query = query.Where(a => a.RoleId == r);
        }

        var rows = await query
            .OrderBy(a => a.CreatedAt)
            .Select(a => new
            {
                Assignment = a,
                RoleName = a.Role!.Name,
                UserName = a.User != null ? a.User.UserName : null,
                GroupName = a.Group != null ? a.Group.Name : null,
            })
            .ToListAsync(ct);
        var worlds = await WorldsAsync(ct);
        return [.. rows.Select(x => new AssignmentView(
            x.Assignment, x.RoleName, x.UserName, x.GroupName,
            AdminPermissionService.MatchedWorlds(x.Assignment.WorldIds, x.Assignment.WorldPatterns, worlds)))];
    }

    public async Task<AdminRoleResult<AssignmentView>> CreateAssignmentAsync(
        Guid roleId, Guid? userId, Guid? groupId, IReadOnlyList<Guid>? worldIds, IReadOnlyList<string>? worldPatterns,
        Guid? createdByUserId, CancellationToken ct)
    {
        if ((userId is null) == (groupId is null))
        {
            return AdminRoleResult<AssignmentView>.Invalid("userId", "Give exactly one of userId and groupId.");
        }

        var world = await ValidateWorldScopeAsync<AssignmentView>(worldIds, worldPatterns, ct);
        if (world.Failure is not null)
        {
            return world.Failure;
        }

        return await GuardSysadminAsync(async () =>
        {
            if (!await db.Roles.AnyAsync(r => r.Id == roleId, ct))
            {
                return AdminRoleResult<AssignmentView>.Invalid("roleId", "The role does not exist.");
            }

            if (userId is { } uid && !await db.Users.AnyAsync(u => u.Id == uid && !u.IsSystem, ct))
            {
                return AdminRoleResult<AssignmentView>.Invalid("userId", "The user does not exist.");
            }

            if (groupId is { } gid && !await db.Groups.AnyAsync(g => g.Id == gid, ct))
            {
                return AdminRoleResult<AssignmentView>.Invalid("groupId", "The group does not exist.");
            }

            if (await db.RoleAssignments.AnyAsync(
                a => a.RoleId == roleId && a.UserId == userId && a.GroupId == groupId, ct))
            {
                return AdminRoleResult<AssignmentView>.Conflict(
                    "This role is already assigned to that user or group; edit its worlds instead.");
            }

            var assignment = new RoleAssignmentEntity
            {
                RoleId = roleId,
                UserId = userId,
                GroupId = groupId,
                WorldIds = world.WorldIds!,
                WorldPatterns = world.Patterns!,
                CreatedAt = timeProvider.GetUtcNow(),
                CreatedByUserId = createdByUserId,
            };
            db.RoleAssignments.Add(assignment);
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<AssignmentView>.Ok(await ViewAsync(assignment.Id, ct));
        }, ct);
    }

    public async Task<AdminRoleResult<AssignmentView>> UpdateAssignmentAsync(
        Guid id, IReadOnlyList<Guid>? worldIds, IReadOnlyList<string>? worldPatterns, CancellationToken ct)
    {
        var world = await ValidateWorldScopeAsync<AssignmentView>(worldIds, worldPatterns, ct);
        if (world.Failure is not null)
        {
            return world.Failure;
        }

        return await GuardSysadminAsync(async () =>
        {
            var assignment = await db.RoleAssignments.FirstOrDefaultAsync(a => a.Id == id, ct);
            if (assignment is null)
            {
                return AdminRoleResult<AssignmentView>.NotFound();
            }

            assignment.WorldIds = world.WorldIds!;
            assignment.WorldPatterns = world.Patterns!;
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<AssignmentView>.Ok(await ViewAsync(id, ct));
        }, ct);
    }

    public async Task<AdminRoleResult<bool>> DeleteAssignmentAsync(Guid id, CancellationToken ct) =>
        await GuardSysadminAsync<bool>(async () =>
        {
            var assignment = await db.RoleAssignments.FirstOrDefaultAsync(a => a.Id == id, ct);
            if (assignment is null)
            {
                return AdminRoleResult<bool>.NotFound();
            }

            db.RoleAssignments.Remove(assignment);
            await db.SaveChangesAsync(ct);
            return AdminRoleResult<bool>.Ok(true);
        }, ct);

    /// <summary>The worlds (id, name) the given list and patterns cover now; for the live preview in the assignment editor.</summary>
    public async Task<IReadOnlyList<(Guid Id, string Name)>> PreviewAsync(IReadOnlyList<string> patterns, CancellationToken ct)
    {
        var worlds = await WorldsAsync(ct);
        return [.. worlds.Where(w => patterns.Any(p => WorldPattern.Matches(p, w.Name))).OrderBy(w => w.Name)];
    }

    private async Task<AssignmentView> ViewAsync(Guid id, CancellationToken ct) =>
        (await ListAssignmentsAsync(null, null, null, ct)).First(v => v.Assignment.Id == id);

    private sealed record CheckedWorldScope<T>(List<Guid>? WorldIds, List<string>? Patterns, AdminRoleResult<T>? Failure);

    private async Task<CheckedWorldScope<T>> ValidateWorldScopeAsync<T>(
        IReadOnlyList<Guid>? worldIds, IReadOnlyList<string>? worldPatterns, CancellationToken ct)
    {
        var ids = (worldIds ?? []).Distinct().ToList();
        var patterns = new List<string>();
        foreach (var raw in worldPatterns ?? [])
        {
            var pattern = raw?.Trim() ?? string.Empty;
            if (pattern.Length is 0 or > WorldPattern.MaxLength)
            {
                return new CheckedWorldScope<T>(
                    null, null, AdminRoleResult<T>.Invalid("worldPatterns", $"A pattern needs 1 to {WorldPattern.MaxLength} characters."));
            }

            if (!patterns.Contains(pattern, StringComparer.OrdinalIgnoreCase))
            {
                patterns.Add(pattern);
            }
        }

        if (ids.Count == 0 && patterns.Count == 0)
        {
            return new CheckedWorldScope<T>(
                null, null, AdminRoleResult<T>.Invalid("worldIds", "Give at least one world or one world name pattern."));
        }

        if (ids.Count > 0)
        {
            var existing = await db.Worlds.AsNoTracking().Where(w => ids.Contains(w.Id)).Select(w => w.Id).ToListAsync(ct);
            var missing = ids.Except(existing).ToList();
            if (missing.Count > 0)
            {
                return new CheckedWorldScope<T>(
                    null, null, AdminRoleResult<T>.Invalid("worldIds", $"Unknown world(s): {string.Join(", ", missing)}."));
            }
        }

        return new CheckedWorldScope<T>(ids, patterns, null);
    }

    private async Task<List<(Guid Id, string Name)>> WorldsAsync(CancellationToken ct) =>
        [.. (await db.Worlds.AsNoTracking().Select(w => new { w.Id, w.Name }).ToListAsync(ct)).Select(w => (w.Id, w.Name))];

    // ---- users ----

    /// <summary>The roles each of <paramref name="userIds"/> holds, directly or through a group, and whether one is Sysadmin in all worlds.</summary>
    public async Task<IReadOnlyDictionary<Guid, UserRoleSummary>> SummariesAsync(
        IReadOnlyCollection<Guid> userIds, CancellationToken ct)
    {
        if (userIds.Count == 0)
        {
            return new Dictionary<Guid, UserRoleSummary>();
        }

        var direct = await db.RoleAssignments.AsNoTracking()
            .Where(a => a.UserId != null && userIds.Contains(a.UserId.Value))
            .Select(a => new { UserId = a.UserId!.Value, a.Role!.Name, a.Role.IsSystem, a.Role.Permissions, a.WorldPatterns })
            .ToListAsync(ct);
        var viaGroup = await db.GroupMembers.AsNoTracking()
            .Where(m => userIds.Contains(m.UserId))
            .Join(db.RoleAssignments, m => m.GroupId, a => a.GroupId, (m, a) => new { m.UserId, a.Role!.Name, a.Role.IsSystem, a.Role.Permissions, a.WorldPatterns })
            .ToListAsync(ct);

        return userIds.ToDictionary(
            id => id,
            id =>
            {
                var held = direct.Where(d => d.UserId == id).Concat(viaGroup.Where(v => v.UserId == id)).ToList();
                return new UserRoleSummary(
                    held.Any(h => CarriesSysadmin(h.IsSystem, h.Permissions) && h.WorldPatterns.Any(WorldPattern.IsAllWorlds)),
                    held.Any(h => GrantsAny(h.IsSystem, h.Permissions, h.WorldPatterns.Any(WorldPattern.IsAllWorlds))),
                    [.. held.Select(h => h.Name).Distinct().Order(StringComparer.OrdinalIgnoreCase)]);
            });
    }

    /// <summary>The groups a user is in, for the permission summary of a user.</summary>
    public async Task<IReadOnlyList<GroupEntity>> GroupsOfAsync(Guid userId, CancellationToken ct) =>
        await db.GroupMembers.AsNoTracking()
            .Where(m => m.UserId == userId)
            .Select(m => m.Group!)
            .OrderBy(g => g.Name)
            .ToListAsync(ct);

    // ---- invariant ----

    /// <summary>
    /// Runs <paramref name="change"/> (which saves) in a transaction under the sysadmin lock and rolls it back when it left
    /// no active account holding Sysadmin in all worlds.
    /// </summary>
    private async Task<AdminRoleResult<T>> GuardSysadminAsync<T>(Func<Task<AdminRoleResult<T>>> change, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock({SysadminLockKey})", ct);

        var result = await change();
        if (result.Outcome != AdminRoleOutcome.Ok)
        {
            await transaction.RollbackAsync(ct);
            return result;
        }

        if (!await SysadminRemainsAsync(ct))
        {
            await transaction.RollbackAsync(ct);
            db.ChangeTracker.Clear();
            return AdminRoleResult<T>.Conflict(LastSysadminMessage);
        }

        await transaction.CommitAsync(ct);
        permissions.Forget();
        return result;
    }

    /// <summary>
    /// True when some account that can log in holds <c>admin.sysadmin</c> at read+write for all worlds (the Sysadmin role or
    /// any role carrying it), directly or through a group.
    /// </summary>
    public async Task<bool> SysadminRemainsAsync(CancellationToken ct)
    {
        // Permissions are a converted column, so the roles carrying admin.sysadmin are picked in memory (the table is small).
        var sysadminRoleIds = (await db.Roles.AsNoTracking()
                .Select(r => new { r.Id, r.IsSystem, r.Permissions })
                .ToListAsync(ct))
            .Where(r => CarriesSysadmin(r.IsSystem, r.Permissions))
            .Select(r => r.Id)
            .ToList();
        var assignments = await db.RoleAssignments.AsNoTracking()
            .Where(a => sysadminRoleIds.Contains(a.RoleId))
            .Select(a => new { a.UserId, a.GroupId, a.WorldPatterns })
            .ToListAsync(ct);
        var everywhere = assignments.Where(a => a.WorldPatterns.Any(WorldPattern.IsAllWorlds)).ToList();
        var userIds = everywhere.Where(a => a.UserId is not null).Select(a => a.UserId!.Value).ToList();
        var groupIds = everywhere.Where(a => a.GroupId is not null).Select(a => a.GroupId!.Value).ToList();
        if (userIds.Count == 0 && groupIds.Count == 0)
        {
            return false;
        }

        return await db.Users.AsNoTracking().AnyAsync(
            u => !u.IsSystem && u.Status != UserStatus.Banned
                && (userIds.Contains(u.Id) || db.GroupMembers.Any(m => m.UserId == u.Id && groupIds.Contains(m.GroupId))),
            ct);
    }

    /// <summary>Whether a role (the locked Sysadmin role, or one whose permissions list it) carries <c>admin.sysadmin</c> at read+write.</summary>
    private static bool CarriesSysadmin(bool isSystem, IReadOnlyDictionary<string, ApiKeyAccess> permissions) =>
        isSystem || permissions.GetValueOrDefault(ApiKeyFeature.AdminSysadmin) >= ApiKeyAccess.ReadWrite;

    /// <summary>
    /// Whether an assignment of a role gives any admin permission: the same rule as <see cref="AdminPermissionService.Fold"/>
    /// (permissions that are not world-scoped only count from a <c>*</c> assignment).
    /// </summary>
    private static bool GrantsAny(bool isSystem, IReadOnlyDictionary<string, ApiKeyAccess> permissions, bool everywhere) =>
        isSystem || permissions.Any(p => p.Value != ApiKeyAccess.None
            && ApiKeyFeature.Find(p.Key) is { Admin: true } info
            && (everywhere || info.WorldScoped));
}
