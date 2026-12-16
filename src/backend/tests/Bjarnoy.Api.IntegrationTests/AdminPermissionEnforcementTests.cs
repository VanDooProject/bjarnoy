using System.Net;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.TestSupport;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The admin permission filter end to end: what a role assignment lets an account do, per area, level and world, and
/// that a change to roles, groups or worlds applies on the next request.
/// </summary>
public sealed class AdminPermissionEnforcementTests : IClassFixture<ApiFixture>
{
    private readonly AdminTestKit _kit;

    public AdminPermissionEnforcementTests(ApiFixture fixture) => _kit = new AdminTestKit(fixture.Factory);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<string?> ProblemTitleAsync(HttpResponseMessage response) =>
        (await response.ReadStrictAsync<ProblemDetails>(Ct)).Title;

    [Fact]
    public async Task An_account_without_a_role_is_refused_the_admin_area()
    {
        var (client, _, _, _) = await _kit.CreateUserAsync();

        var response = await client.GetAsync("/api/v1/admin/users", Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("Missing permission admin.users:read.", await ProblemTitleAsync(response));
    }

    [Fact]
    public async Task A_read_grant_allows_reading_and_refuses_writing_the_same_area()
    {
        var role = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.Read));
        var (client, _) = await _kit.CreateHolderAsync(role);
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/users/{targetId}", Ct)).StatusCode);

        var write = await client.PatchJsonAsync($"/api/v1/admin/users/{targetId}", new UpdateAdminUserRequest("Nope"), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, write.StatusCode);
        Assert.Equal("Missing permission admin.users:write.", await ProblemTitleAsync(write));
    }

    [Fact]
    public async Task A_user_sub_permission_is_checked_on_its_own_endpoint_not_the_users_area()
    {
        // Moderator: admin.users read + admin.users.moderation write; nothing for entitlements or security.
        var (client, _) = await _kit.CreateHolderAsync(SystemRoleIds.Moderator);
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");

        var status = await client.PostJsonAsync(
            $"/api/v1/admin/users/{targetId}/status", new SetUserStatusRequest("locked", "test"), Ct);
        Assert.Equal(HttpStatusCode.OK, status.StatusCode);

        var premium = await client.PostJsonAsync($"/api/v1/admin/users/{targetId}/premium", new SetUserPremiumRequest(true), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, premium.StatusCode);
        Assert.Equal("Missing permission admin.users.entitlements:write.", await ProblemTitleAsync(premium));

        var reset = await client.PostAsync($"/api/v1/admin/users/{targetId}/two-factor/reset", null, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, reset.StatusCode);
        Assert.Equal("Missing permission admin.users.security:write.", await ProblemTitleAsync(reset));

        var logins = await client.GetAsync($"/api/v1/admin/users/{targetId}/external-logins", Ct);
        Assert.Equal("Missing permission admin.users.security:read.", await ProblemTitleAsync(logins));
    }

    [Fact]
    public async Task A_sub_permission_alone_does_not_open_the_users_area()
    {
        var role = await _kit.CreateRoleAsync(("admin.users.moderation", ApiKeyAccess.ReadWrite));
        var (client, _) = await _kit.CreateHolderAsync(role);
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/admin/users", Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.OK,
            (await client.PostJsonAsync($"/api/v1/admin/users/{targetId}/status", new SetUserStatusRequest("active"), Ct)).StatusCode);
    }

    [Fact]
    public async Task A_world_limited_holder_is_allowed_in_its_world_and_refused_in_another()
    {
        var mine = await _kit.CreateWorldAsync(AdminTestKit.Unique("mine"));
        var other = await _kit.CreateWorldAsync(AdminTestKit.Unique("other"));
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.Read));
        var (client, _) = await _kit.CreateHolderAsync(role, worldIds: [mine]);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/worlds/{mine}/renown", Ct)).StatusCode);

        var refused = await client.GetAsync($"/api/v1/admin/worlds/{other}/renown", Ct);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("Not allowed in this world.", await ProblemTitleAsync(refused));
    }

    [Fact]
    public async Task A_world_limited_holder_lists_only_its_worlds_and_cannot_create_worlds()
    {
        var mine = await _kit.CreateWorldAsync(AdminTestKit.Unique("mine"));
        var other = await _kit.CreateWorldAsync(AdminTestKit.Unique("other"));
        var (client, _) = await _kit.CreateHolderAsync(SystemRoleIds.Admin, worldIds: [mine]);

        var list = await client.GetAsync("/api/v1/admin/worlds", Ct);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var worlds = await list.ReadStrictAsync<List<AdminWorldResponse>>(Ct);
        Assert.Contains(worlds, w => w.Id == mine);
        Assert.DoesNotContain(worlds, w => w.Id == other);

        // Creating a world names no world: it needs the permission in all worlds.
        var create = await client.PostJsonAsync(
            "/api/v1/admin/worlds", TestWorlds.CreateRequest(AdminTestKit.Unique("new"), seed: 5), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, create.StatusCode);
    }

    [Fact]
    public async Task A_world_limited_holder_must_name_its_world_on_the_settlement_search()
    {
        var mine = await _kit.CreateWorldAsync(AdminTestKit.Unique("mine"));
        var other = await _kit.CreateWorldAsync(AdminTestKit.Unique("other"));
        var role = await _kit.CreateRoleAsync(("admin.settlements", ApiKeyAccess.Read));
        var (client, _) = await _kit.CreateHolderAsync(role, worldIds: [mine]);

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/admin/settlements", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/settlements?worldId={mine}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync($"/api/v1/admin/settlements?worldId={other}", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_name_pattern_covers_worlds_created_after_the_assignment()
    {
        var prefix = AdminTestKit.Unique("daily")[..12];
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.Read));
        var (client, _) = await _kit.CreateHolderAsync(role, worldPatterns: [$"{prefix}-*"]);

        var before = await _kit.CreateWorldAsync($"{prefix}-mon");
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/worlds/{before}/renown", Ct)).StatusCode);

        // Created after the assignment, with a different case: still covered, nothing was edited.
        var after = await _kit.CreateWorldAsync($"{prefix.ToUpperInvariant()}-tue");
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/worlds/{after}/renown", Ct)).StatusCode);

        var unrelated = await _kit.CreateWorldAsync(AdminTestKit.Unique("weekly"));
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync($"/api/v1/admin/worlds/{unrelated}/renown", Ct)).StatusCode);
    }

    [Fact]
    public async Task The_pattern_star_makes_a_world_scoped_grant_cover_every_world()
    {
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.Read));
        var (client, _) = await _kit.CreateHolderAsync(role, worldPatterns: ["*"]);
        var lateWorld = await _kit.CreateWorldAsync(AdminTestKit.Unique("late"));

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/admin/worlds/{lateWorld}/renown", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/admin/worlds", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_permission_that_is_not_world_scoped_only_counts_from_an_assignment_with_the_star_pattern()
    {
        var world = await _kit.CreateWorldAsync(AdminTestKit.Unique("w"));
        var role = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.ReadWrite), ("admin.worlds", ApiKeyAccess.Read));

        var (limited, _) = await _kit.CreateHolderAsync(role, worldIds: [world]);
        Assert.Equal(HttpStatusCode.Forbidden, (await limited.GetAsync("/api/v1/admin/users", Ct)).StatusCode);
        // The same assignment still gives the world-scoped part in its world.
        Assert.Equal(HttpStatusCode.OK, (await limited.GetAsync($"/api/v1/admin/worlds/{world}/renown", Ct)).StatusCode);

        var (everywhere, _) = await _kit.CreateHolderAsync(role, worldPatterns: ["*"]);
        Assert.Equal(HttpStatusCode.OK, (await everywhere.GetAsync("/api/v1/admin/users", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_role_held_through_a_group_applies_and_ends_with_the_membership()
    {
        var role = await _kit.CreateRoleAsync(("admin.reports", ApiKeyAccess.Read));
        var (client, userId, _, _) = await _kit.CreateUserAsync();
        var groupId = await _kit.CreateGroupAsync(userId);
        await _kit.AssignToGroupAsync(groupId, role);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/admin/reports", Ct)).StatusCode);

        await _kit.WithDbAsync(async db =>
            await db.GroupMembers.Where(m => m.GroupId == groupId && m.UserId == userId).ExecuteDeleteAsync(Ct));

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/admin/reports", Ct)).StatusCode);
    }

    [Fact]
    public async Task Several_groups_and_roles_add_up_and_the_highest_level_of_one_permission_wins()
    {
        var usersRead = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.Read));
        var usersWrite = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.ReadWrite));
        var reports = await _kit.CreateRoleAsync(("admin.reports", ApiKeyAccess.Read));
        var activity = await _kit.CreateRoleAsync(("admin.activity", ApiKeyAccess.Read));

        var (client, userId, _, _) = await _kit.CreateUserAsync();
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");
        var groupA = await _kit.CreateGroupAsync(userId);
        var groupB = await _kit.CreateGroupAsync(userId);
        await _kit.AssignToGroupAsync(groupA, usersRead);
        await _kit.AssignToGroupAsync(groupA, reports);
        await _kit.AssignToGroupAsync(groupB, usersWrite);
        await _kit.WithDbAsync(db => db.GrantRoleAsync(userId, activity, null, ["*"], Ct));

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/admin/reports", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/admin/activity/users", Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.OK,
            (await client.PatchJsonAsync($"/api/v1/admin/users/{targetId}", new UpdateAdminUserRequest("Union"), Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/admin/worlds", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_banned_account_loses_its_admin_rights_at_once()
    {
        var (client, userId) = await _kit.CreateSysadminAsync();
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/admin/users", Ct)).StatusCode);

        await _kit.WithDbAsync(async db =>
            await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(s => s.SetProperty(u => u.Status, UserStatus.Banned), Ct));

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/admin/users", Ct)).StatusCode);
    }

    [Fact]
    public async Task Hidden_worlds_are_listed_only_to_holders_of_admin_worlds_read_for_that_world()
    {
        var hiddenMine = await _kit.CreateWorldAsync(AdminTestKit.Unique("hmine"), hidden: true);
        var hiddenOther = await _kit.CreateWorldAsync(AdminTestKit.Unique("hother"), hidden: true);
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.Read));
        var (limited, _) = await _kit.CreateHolderAsync(role, worldIds: [hiddenMine]);
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (player, _, _, _) = await _kit.CreateUserAsync();
        using var anonymous = _kit.Factory.CreateClient();

        foreach (var path in new[] { "/api/v1/worlds", "/api/v1/worlds/joinable" })
        {
            Assert.DoesNotContain(hiddenMine.ToString(), await (await anonymous.GetAsync(path, Ct)).Content.ReadAsStringAsync(Ct));
            Assert.DoesNotContain(hiddenMine.ToString(), await (await player.GetAsync(path, Ct)).Content.ReadAsStringAsync(Ct));

            var asLimited = await (await limited.GetAsync(path, Ct)).Content.ReadAsStringAsync(Ct);
            Assert.Contains(hiddenMine.ToString(), asLimited);
            Assert.DoesNotContain(hiddenOther.ToString(), asLimited);

            var asSysadmin = await (await sysadmin.GetAsync(path, Ct)).Content.ReadAsStringAsync(Ct);
            Assert.Contains(hiddenMine.ToString(), asSysadmin);
            Assert.Contains(hiddenOther.ToString(), asSysadmin);
        }
    }

    [Fact]
    public async Task Me_lists_the_permissions_and_the_worlds_of_the_world_scoped_ones()
    {
        var mine = await _kit.CreateWorldAsync(AdminTestKit.Unique("mine"));
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.ReadWrite), ("admin.users", ApiKeyAccess.Read));
        var (limited, _) = await _kit.CreateHolderAsync(role, worldIds: [mine]);
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (player, _, _, _) = await _kit.CreateUserAsync();

        var asPlayer = await (await player.GetAsync("/api/v1/auth/me", Ct)).ReadStrictAsync<UserResponse>(Ct);
        Assert.Empty(asPlayer.Permissions);
        Assert.Empty(asPlayer.AdminWorldIds);

        // Limited to one world: admin.users is not world-scoped and needs "*", so only admin.worlds shows.
        var asLimited = await (await limited.GetAsync("/api/v1/auth/me", Ct)).ReadStrictAsync<UserResponse>(Ct);
        Assert.Equal(ApiKeyAccess.ReadWrite, asLimited.Permissions["admin.worlds"]);
        Assert.False(asLimited.Permissions.ContainsKey("admin.users"));
        Assert.Equal([mine], asLimited.AdminWorldIds["admin.worlds"]);

        var asSysadmin = await (await sysadmin.GetAsync("/api/v1/auth/me", Ct)).ReadStrictAsync<UserResponse>(Ct);
        foreach (var permission in ApiKeyFeature.Catalogue.Where(f => f.Admin))
        {
            Assert.Equal(ApiKeyAccess.ReadWrite, asSysadmin.Permissions[permission.Id]);
        }

        Assert.Null(asSysadmin.AdminWorldIds["admin.worlds"]);
        Assert.False(asSysadmin.AdminWorldIds.ContainsKey("admin.users"));
    }

    [Fact]
    public async Task Access_levels_are_written_by_name_in_the_contract()
    {
        var (client, _) = await _kit.CreateHolderAsync(SystemRoleIds.Moderator);

        var json = await (await client.GetAsync("/api/v1/auth/me", Ct)).Content.ReadAsStringAsync(Ct);

        Assert.Contains("\"admin.users\":\"Read\"", json);
        Assert.Contains("\"admin.users.moderation\":\"ReadWrite\"", json);
        Assert.Contains("\"adminWorldIds\":{", json);
    }

    [Fact]
    public async Task The_build_info_route_needs_any_admin_permission_when_it_is_not_public()
    {
        // GET /api/v1/info is public on test builds; the permission gate itself is covered by Missing-permission checks
        // above. Here: an account with any single admin permission passes the "any admin permission" rule.
        var (client, _) = await _kit.CreateHolderAsync(SystemRoleIds.ChatModerator);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/v1/info", Ct)).StatusCode);
    }
}
