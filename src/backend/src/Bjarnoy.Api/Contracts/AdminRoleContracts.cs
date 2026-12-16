using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Api.Contracts;

/// <summary>One admin permission of the catalogue.</summary>
public sealed record AdminPermissionResponse(string Id, bool WorldScoped, string Description)
{
    public static AdminPermissionResponse From(ApiKeyFeatureInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        return new AdminPermissionResponse(info.Id, info.WorldScoped, info.Description);
    }
}

/// <param name="Permissions">
/// Permission id to level (<c>Read</c> or <c>ReadWrite</c>). The Sysadmin role lists every permission at <c>ReadWrite</c>:
/// it holds all of them, also ones added later.
/// </param>
public sealed record RoleResponse(
    Guid Id,
    string Name,
    string? Description,
    bool IsSystem,
    IReadOnlyDictionary<string, ApiKeyAccess> Permissions,
    int AssignmentCount)
{
    public static RoleResponse From(RoleWithCount item)
    {
        ArgumentNullException.ThrowIfNull(item);
        var role = item.Role;
        IReadOnlyDictionary<string, ApiKeyAccess> permissions = role.IsSystem
            ? ApiKeyFeature.Catalogue.Where(f => f.Admin).ToDictionary(f => f.Id, _ => ApiKeyAccess.ReadWrite)
            : new Dictionary<string, ApiKeyAccess>(role.Permissions);
        return new RoleResponse(role.Id, role.Name, role.Description, role.IsSystem, permissions, item.AssignmentCount);
    }
}

public sealed record RoleRequest(string? Name, string? Description, Dictionary<string, ApiKeyAccess>? Permissions);

public sealed record GroupResponse(Guid Id, string Name, string? Description, int MemberCount)
{
    public static GroupResponse From(GroupWithCount item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return new GroupResponse(item.Group.Id, item.Group.Name, item.Group.Description, item.MemberCount);
    }
}

public sealed record GroupRequest(string? Name, string? Description);

public sealed record GroupMemberResponse(Guid UserId, string UserName, string? DisplayName)
{
    public static GroupMemberResponse From(UserEntity user)
    {
        ArgumentNullException.ThrowIfNull(user);
        return new GroupMemberResponse(user.Id, user.UserName, user.DisplayName);
    }
}

public sealed record AddGroupMemberRequest(Guid UserId);

/// <param name="MatchedWorldIds">The worlds the assignment covers right now: its list plus every world a pattern matches.</param>
public sealed record RoleAssignmentResponse(
    Guid Id,
    Guid RoleId,
    string RoleName,
    Guid? UserId,
    string? UserName,
    Guid? GroupId,
    string? GroupName,
    IReadOnlyList<Guid> WorldIds,
    IReadOnlyList<string> WorldPatterns,
    IReadOnlyList<Guid> MatchedWorldIds)
{
    public static RoleAssignmentResponse From(AssignmentView view)
    {
        ArgumentNullException.ThrowIfNull(view);
        var a = view.Assignment;
        return new RoleAssignmentResponse(
            a.Id, a.RoleId, view.RoleName, a.UserId, view.UserName, a.GroupId, view.GroupName,
            [.. a.WorldIds], [.. a.WorldPatterns], view.MatchedWorldIds);
    }
}

/// <param name="UserId">Exactly one of <c>userId</c> and <c>groupId</c>.</param>
/// <param name="WorldPatterns">Case-insensitive globs on the world name (<c>*</c> any run, <c>?</c> one character); <c>*</c> alone is all worlds.</param>
public sealed record CreateRoleAssignmentRequest(
    Guid RoleId, Guid? UserId, Guid? GroupId, List<Guid>? WorldIds, List<string>? WorldPatterns);

public sealed record UpdateRoleAssignmentRequest(List<Guid>? WorldIds, List<string>? WorldPatterns);

public sealed record WorldPatternPreviewEntry(Guid WorldId, string Name);

public sealed record AdminPermissionWorldAccess(Guid WorldId, ApiKeyAccess Access);

/// <param name="AllWorlds">The level in all worlds, or null when the permission is held only in some worlds.</param>
/// <param name="Worlds">The world-limited grants that go beyond <paramref name="AllWorlds"/>.</param>
public sealed record AdminUserPermissionEntry(
    string Id, ApiKeyAccess? AllWorlds, IReadOnlyList<AdminPermissionWorldAccess> Worlds);

public sealed record AdminGroupRef(Guid Id, string Name);

public sealed record AdminUserPermissionsResponse(
    bool IsSysadmin,
    IReadOnlyList<AdminUserPermissionEntry> Permissions,
    IReadOnlyList<AdminGroupRef> Groups);
