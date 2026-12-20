using System.Net;
using System.Net.Http.Headers;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Setup for the admin permission suites: accounts with a given role, bare worlds (a row is enough for the world-scoped
/// admin routes, no generation), roles and groups written straight to the database, so each test states only the rights it
/// is about.
/// </summary>
internal sealed class AdminTestKit(BjarnoyApiFactory factory)
{
    public const string Password = "correct-horse-battery";

    public BjarnoyApiFactory Factory { get; } = factory;

    public static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..24];

    public async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> action)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await action(scope.ServiceProvider.GetRequiredService<GameDbContext>());
    }

    public async Task WithDbAsync(Func<GameDbContext, Task> action) =>
        await WithDbAsync(async db =>
        {
            await action(db);
            return 0;
        });

    /// <summary>Registers an account (a plain player) and returns a client signed in as it.</summary>
    public async Task<(HttpClient Client, Guid UserId, string UserName, AuthResponse Auth)> CreateUserAsync(string prefix = "user")
    {
        var client = Factory.CreateClient();
        var userName = Unique(prefix);
        var registered = await client.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(userName, Password), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        var auth = await registered.ReadStrictAsync<AuthResponse>(Ct);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        return (client, auth.User.Id, userName, auth);
    }

    public async Task<(HttpClient Client, Guid UserId)> CreateSysadminAsync()
    {
        var (client, userId, _, _) = await CreateUserAsync("sysadmin");
        await WithDbAsync(db => db.GrantSysadminAsync(userId, Ct));
        return (client, userId);
    }

    /// <summary>A signed-in account holding <paramref name="roleId"/> for the given worlds and patterns (default: all worlds).</summary>
    public async Task<(HttpClient Client, Guid UserId)> CreateHolderAsync(
        Guid roleId, IEnumerable<Guid>? worldIds = null, IEnumerable<string>? worldPatterns = null)
    {
        var (client, userId, _, _) = await CreateUserAsync("holder");
        await WithDbAsync(db => db.GrantRoleAsync(
            userId, roleId, worldIds, worldIds is null && worldPatterns is null ? ["*"] : worldPatterns, Ct));
        return (client, userId);
    }

    /// <summary>A role with exactly the given permissions.</summary>
    public async Task<Guid> CreateRoleAsync(params (string Permission, ApiKeyAccess Level)[] grants)
    {
        var now = DateTimeOffset.UtcNow;
        var role = new RoleEntity
        {
            Name = Unique("role"),
            Permissions = grants.ToDictionary(g => g.Permission, g => g.Level),
            CreatedAt = now,
            UpdatedAt = now,
        };
        await WithDbAsync(async db =>
        {
            db.Roles.Add(role);
            await db.SaveChangesAsync(Ct);
        });
        return role.Id;
    }

    public async Task<Guid> CreateGroupAsync(params Guid[] memberIds)
    {
        var group = new GroupEntity { Name = Unique("group"), CreatedAt = DateTimeOffset.UtcNow };
        await WithDbAsync(async db =>
        {
            db.Groups.Add(group);
            db.GroupMembers.AddRange(memberIds.Select(id => new GroupMemberEntity
            {
                GroupId = group.Id,
                UserId = id,
                AddedAt = DateTimeOffset.UtcNow,
            }));
            await db.SaveChangesAsync(Ct);
        });
        return group.Id;
    }

    public Task AssignToGroupAsync(Guid groupId, Guid roleId, IEnumerable<string>? worldPatterns = null, IEnumerable<Guid>? worldIds = null) =>
        WithDbAsync(async db =>
        {
            db.RoleAssignments.Add(new RoleAssignmentEntity
            {
                RoleId = roleId,
                GroupId = groupId,
                WorldIds = [.. worldIds ?? []],
                WorldPatterns = [.. worldPatterns ?? ["*"]],
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        });

    /// <summary>A world row with just a name (no islands): enough for every route that only names a world.</summary>
    public async Task<Guid> CreateWorldAsync(string name, bool hidden = false)
    {
        var world = new WorldEntity { Name = name, MaxPlayers = 10, Hidden = hidden };
        await WithDbAsync(async db =>
        {
            db.Worlds.Add(world);
            await db.SaveChangesAsync(Ct);
        });
        return world.Id;
    }

    /// <summary>
    /// Removes every direct assignment of a role carrying <c>admin.sysadmin</c> (the Sysadmin role or a test role) except those
    /// of <paramref name="keep"/>, so a test can reach "the last sysadmin". Group-held ones stay unless
    /// <paramref name="includeGroups"/> (an earlier test may have left a group carrying the role).
    /// </summary>
    public Task IsolateAsOnlySysadminAsync(Guid keep, bool includeGroups = false) =>
        WithDbAsync(async db =>
        {
            var sysadminRoles = (await db.Roles.AsNoTracking().Select(r => new { r.Id, r.IsSystem, r.Permissions }).ToListAsync(Ct))
                .Where(r => r.IsSystem || r.Permissions.GetValueOrDefault(ApiKeyFeature.AdminSysadmin) == ApiKeyAccess.ReadWrite)
                .Select(r => r.Id)
                .ToList();
            await db.RoleAssignments
                .Where(a => sysadminRoles.Contains(a.RoleId)
                    && ((a.UserId != null && a.UserId != keep) || (includeGroups && a.GroupId != null)))
                .ExecuteDeleteAsync(Ct);
        });
}
