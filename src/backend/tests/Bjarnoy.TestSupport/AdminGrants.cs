using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;

namespace Bjarnoy.TestSupport;

/// <summary>Test setup for admin rights: the one place a test makes a user an admin.</summary>
public static class AdminGrants
{
    /// <summary>Gives <paramref name="userId"/> the Sysadmin role for all worlds (every admin permission) and saves.</summary>
    public static async Task GrantSysadminAsync(this GameDbContext db, Guid userId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        db.RoleAssignments.Add(new RoleAssignmentEntity
        {
            RoleId = SystemRoleIds.Sysadmin,
            UserId = userId,
            WorldPatterns = ["*"],
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>
    /// Gives <paramref name="userId"/> <paramref name="roleId"/> (a seeded role or a test role) limited to the given worlds and
    /// name patterns, and saves.
    /// </summary>
    public static async Task GrantRoleAsync(
        this GameDbContext db,
        Guid userId,
        Guid roleId,
        IEnumerable<Guid>? worldIds,
        IEnumerable<string>? worldPatterns,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        db.RoleAssignments.Add(new RoleAssignmentEntity
        {
            RoleId = roleId,
            UserId = userId,
            WorldIds = [.. worldIds ?? []],
            WorldPatterns = [.. worldPatterns ?? []],
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(cancellationToken);
    }
}
