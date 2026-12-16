namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// A named set of admin permissions. A role is held through a <see cref="RoleAssignmentEntity"/>, by a user directly or by a
/// <see cref="GroupEntity"/> the user is in.
/// </summary>
/// <remarks>
/// The permission ids are the <c>admin.*</c> entries of the API's feature catalogue (<c>ApiKeyFeature</c>); this project only
/// stores them. The <see cref="IsSystem"/> role (Sysadmin) holds every permission at read-write implicitly and stores no list,
/// so a permission added later is covered without a migration.
/// </remarks>
public class RoleEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public required string Name { get; set; }

    public string? Description { get; set; }

    /// <summary>Locked: cannot be renamed, edited or deleted. Only the seeded Sysadmin role.</summary>
    public bool IsSystem { get; set; }

    /// <summary>Permission id to level; never contains <see cref="ApiKeyAccess.None"/>. Empty for the system role.</summary>
    public Dictionary<string, ApiKeyAccess> Permissions { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>A named set of users that role assignments can target.</summary>
public class GroupEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public required string Name { get; set; }

    public string? Description { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>One user in one group; a user may be in many groups.</summary>
public class GroupMemberEntity
{
    public Guid GroupId { get; set; }

    public GroupEntity? Group { get; set; }

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    public DateTimeOffset AddedAt { get; set; }
}

/// <summary>
/// Gives one <see cref="RoleEntity"/> to exactly one subject (a user or a group), limited to a set of worlds. There is at most
/// one assignment per role and subject; its world list is edited in place.
/// </summary>
/// <remarks>
/// The world scope is <see cref="WorldIds"/> plus every world whose name matches one of <see cref="WorldPatterns"/>
/// (<c>Bjarnoy.Domain.World.WorldPattern</c>), resolved at request time so a world created later is covered. The pattern
/// <c>*</c> means all worlds; permissions that are not world-scoped only take effect from an assignment that has it.
/// </remarks>
public class RoleAssignmentEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid RoleId { get; set; }

    public RoleEntity? Role { get; set; }

    public Guid? UserId { get; set; }

    public UserEntity? User { get; set; }

    public Guid? GroupId { get; set; }

    public GroupEntity? Group { get; set; }

    public List<Guid> WorldIds { get; set; } = [];

    public List<string> WorldPatterns { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }

    public Guid? CreatedByUserId { get; set; }
}

/// <summary>
/// Fixed ids and defaults of the roles the <c>AddAdminRolesAndGroups</c> migration seeds. Fixed because <c>HasData</c> needs
/// literal values and because code (the bootstrap admin, the last-sysadmin guard) refers to the Sysadmin role by id.
/// </summary>
public static class SystemRoleIds
{
    public static readonly Guid Sysadmin = new("00000000-0000-0000-0000-0000000000a1");

    public static readonly Guid Admin = new("00000000-0000-0000-0000-0000000000a2");

    public static readonly Guid Moderator = new("00000000-0000-0000-0000-0000000000a3");

    public static readonly Guid ChatModerator = new("00000000-0000-0000-0000-0000000000a4");
}
