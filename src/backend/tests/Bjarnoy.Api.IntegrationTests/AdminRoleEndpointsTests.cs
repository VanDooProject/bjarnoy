using System.Net;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>Roles, groups and role assignments through the admin API: CRUD, validation, locks and the last-sysadmin rule.</summary>
public sealed class AdminRoleEndpointsTests : IClassFixture<ApiFixture>
{
    private readonly AdminTestKit _kit;

    public AdminRoleEndpointsTests(ApiFixture fixture) => _kit = new AdminTestKit(fixture.Factory);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Dictionary<string, ApiKeyAccess> Grants(params (string Id, ApiKeyAccess Level)[] grants) =>
        grants.ToDictionary(g => g.Id, g => g.Level);

    private async Task<RoleResponse> CreateRoleViaApiAsync(HttpClient client, params (string Id, ApiKeyAccess Level)[] grants)
    {
        var response = await client.PostJsonAsync(
            "/api/v1/admin/roles", new RoleRequest(AdminTestKit.Unique("role"), "d", Grants(grants)), Ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await response.ReadStrictAsync<RoleResponse>(Ct);
    }

    // ---- gate ----

    [Fact]
    public async Task The_roles_api_needs_admin_roles_which_the_default_admin_role_does_not_have()
    {
        var (admin, _) = await _kit.CreateHolderAsync(SystemRoleIds.Admin);

        foreach (var path in new[] { "/api/v1/admin/roles", "/api/v1/admin/groups", "/api/v1/admin/role-assignments", "/api/v1/admin/permissions" })
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync(path, Ct)).StatusCode);
        }

        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        Assert.Equal(HttpStatusCode.OK, (await sysadmin.GetAsync("/api/v1/admin/roles", Ct)).StatusCode);
    }

    [Fact]
    public async Task The_permission_catalogue_lists_the_admin_areas_with_their_world_scope()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();

        var permissions = await (await sysadmin.GetAsync("/api/v1/admin/permissions", Ct))
            .ReadStrictAsync<List<AdminPermissionResponse>>(Ct);

        Assert.Equal(
            [
                "admin.activity", "admin.apikeys", "admin.armies", "admin.reports", "admin.roles", "admin.settlements",
                "admin.sysadmin", "admin.users", "admin.users.entitlements", "admin.users.moderation", "admin.users.security", "admin.worlds",
            ],
            permissions.Select(p => p.Id).Order(StringComparer.Ordinal));
        Assert.Equal(
            ["admin.armies", "admin.settlements", "admin.worlds"],
            permissions.Where(p => p.WorldScoped).Select(p => p.Id).Order(StringComparer.Ordinal));
    }

    // ---- roles ----

    [Fact]
    public async Task The_seeded_roles_are_listed_with_sysadmin_holding_everything()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();

        var roles = await (await sysadmin.GetAsync("/api/v1/admin/roles", Ct)).ReadStrictAsync<List<RoleResponse>>(Ct);

        var sys = roles.Single(r => r.Id == SystemRoleIds.Sysadmin);
        Assert.True(sys.IsSystem);
        Assert.Equal(12, sys.Permissions.Count);
        Assert.All(sys.Permissions.Values, level => Assert.Equal(ApiKeyAccess.ReadWrite, level));
        Assert.Equal(["Admin", "Chat moderator", "Moderator", "Sysadmin"], roles.Where(r => r.Id != Guid.Empty && SeededIds.Contains(r.Id)).Select(r => r.Name).Order());
        var admin = roles.Single(r => r.Id == SystemRoleIds.Admin);
        Assert.False(admin.IsSystem);
        Assert.False(admin.Permissions.ContainsKey("admin.apikeys"));
        Assert.False(admin.Permissions.ContainsKey("admin.roles"));
        Assert.False(admin.Permissions.ContainsKey("admin.sysadmin"));
    }

    private static readonly HashSet<Guid> SeededIds =
        [SystemRoleIds.Sysadmin, SystemRoleIds.Admin, SystemRoleIds.Moderator, SystemRoleIds.ChatModerator];

    [Fact]
    public async Task A_role_can_be_created_updated_and_deleted_and_its_assignments_go_with_it()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");

        var created = await CreateRoleViaApiAsync(sysadmin, ("admin.reports", ApiKeyAccess.Read));
        Assert.Equal(ApiKeyAccess.Read, created.Permissions["admin.reports"]);
        Assert.Equal(0, created.AssignmentCount);

        var assigned = await sysadmin.PostJsonAsync(
            "/api/v1/admin/role-assignments",
            new CreateRoleAssignmentRequest(created.Id, targetId, null, null, ["*"]), Ct);
        Assert.Equal(HttpStatusCode.Created, assigned.StatusCode);

        var updated = await sysadmin.PutJsonAsync(
            $"/api/v1/admin/roles/{created.Id}",
            new RoleRequest(created.Name + "-2", null, Grants(("admin.reports", ApiKeyAccess.ReadWrite), ("admin.activity", ApiKeyAccess.Read))),
            Ct);
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
        var role = await updated.ReadStrictAsync<RoleResponse>(Ct);
        Assert.Equal(created.Name + "-2", role.Name);
        Assert.Equal(ApiKeyAccess.ReadWrite, role.Permissions["admin.reports"]);
        Assert.Equal(1, role.AssignmentCount);

        Assert.Equal(HttpStatusCode.NoContent, (await sysadmin.DeleteAsync($"/api/v1/admin/roles/{created.Id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await sysadmin.DeleteAsync($"/api/v1/admin/roles/{created.Id}", Ct)).StatusCode);
        var remaining = await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments?userId={targetId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct);
        Assert.Empty(remaining);
    }

    [Fact]
    public async Task A_role_with_an_unknown_permission_a_duplicate_name_or_no_name_is_refused()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var existing = await CreateRoleViaApiAsync(sysadmin, ("admin.reports", ApiKeyAccess.Read));

        var unknown = await sysadmin.PostJsonAsync(
            "/api/v1/admin/roles", new RoleRequest(AdminTestKit.Unique("r"), null, Grants(("admin.nonsense", ApiKeyAccess.Read))), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        Assert.Contains("permissions", (await unknown.ReadStrictAsync<ValidationProblemDetails>(Ct)).Errors.Keys);

        // A feature that is not an admin permission (a game feature of the key catalogue) is not one either.
        var notAdmin = await sysadmin.PostJsonAsync(
            "/api/v1/admin/roles", new RoleRequest(AdminTestKit.Unique("r"), null, Grants(("worlds", ApiKeyAccess.Read))), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, notAdmin.StatusCode);

        var duplicate = await sysadmin.PostJsonAsync(
            "/api/v1/admin/roles", new RoleRequest(existing.Name.ToUpperInvariant(), null, Grants()), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, duplicate.StatusCode);
        Assert.Contains("name", (await duplicate.ReadStrictAsync<ValidationProblemDetails>(Ct)).Errors.Keys);

        var noName = await sysadmin.PostJsonAsync("/api/v1/admin/roles", new RoleRequest("  ", null, Grants()), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, noName.StatusCode);
    }

    [Fact]
    public async Task The_sysadmin_role_cannot_be_edited_or_deleted()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();

        var edit = await sysadmin.PutJsonAsync(
            $"/api/v1/admin/roles/{SystemRoleIds.Sysadmin}", new RoleRequest("Boss", null, Grants()), Ct);
        Assert.Equal(HttpStatusCode.Conflict, edit.StatusCode);

        var delete = await sysadmin.DeleteAsync($"/api/v1/admin/roles/{SystemRoleIds.Sysadmin}", Ct);
        Assert.Equal(HttpStatusCode.Conflict, delete.StatusCode);
    }

    [Fact]
    public async Task A_seeded_role_other_than_sysadmin_is_editable_and_a_change_applies_on_the_next_request()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var role = await CreateRoleViaApiAsync(sysadmin, ("admin.reports", ApiKeyAccess.Read));
        var (holder, _) = await _kit.CreateHolderAsync(role.Id);
        Assert.Equal(HttpStatusCode.Forbidden, (await holder.GetAsync("/api/v1/admin/activity/users", Ct)).StatusCode);

        await sysadmin.PutJsonAsync(
            $"/api/v1/admin/roles/{role.Id}", new RoleRequest(role.Name, null, Grants(("admin.activity", ApiKeyAccess.Read))), Ct);

        Assert.Equal(HttpStatusCode.OK, (await holder.GetAsync("/api/v1/admin/activity/users", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await holder.GetAsync("/api/v1/admin/reports", Ct)).StatusCode);
    }

    // ---- groups ----

    [Fact]
    public async Task A_group_can_be_created_renamed_filled_and_deleted()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, memberId, memberName, _) = await _kit.CreateUserAsync("member");

        var created = await sysadmin.PostJsonAsync(
            "/api/v1/admin/groups", new GroupRequest(AdminTestKit.Unique("grp"), "Night shift"), Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var group = await created.ReadStrictAsync<GroupResponse>(Ct);
        Assert.Equal(0, group.MemberCount);

        var renamed = await sysadmin.PutJsonAsync(
            $"/api/v1/admin/groups/{group.Id}", new GroupRequest(group.Name + "x", null), Ct);
        Assert.Equal(group.Name + "x", (await renamed.ReadStrictAsync<GroupResponse>(Ct)).Name);

        var added = await sysadmin.PostJsonAsync(
            $"/api/v1/admin/groups/{group.Id}/members", new AddGroupMemberRequest(memberId), Ct);
        Assert.Equal(HttpStatusCode.OK, added.StatusCode);
        // Adding twice is harmless.
        Assert.Equal(
            HttpStatusCode.OK,
            (await sysadmin.PostJsonAsync($"/api/v1/admin/groups/{group.Id}/members", new AddGroupMemberRequest(memberId), Ct)).StatusCode);

        var members = await (await sysadmin.GetAsync($"/api/v1/admin/groups/{group.Id}/members", Ct))
            .ReadStrictAsync<List<GroupMemberResponse>>(Ct);
        Assert.Equal(memberName, Assert.Single(members).UserName);

        var listed = await (await sysadmin.GetAsync("/api/v1/admin/groups", Ct)).ReadStrictAsync<List<GroupResponse>>(Ct);
        Assert.Equal(1, listed.Single(g => g.Id == group.Id).MemberCount);

        Assert.Equal(
            HttpStatusCode.NoContent,
            (await sysadmin.DeleteAsync($"/api/v1/admin/groups/{group.Id}/members/{memberId}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await sysadmin.DeleteAsync($"/api/v1/admin/groups/{group.Id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await sysadmin.GetAsync($"/api/v1/admin/groups/{group.Id}/members", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_group_name_must_be_unique_and_a_member_must_be_a_real_user()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var name = AdminTestKit.Unique("grp");
        var first = await (await sysadmin.PostJsonAsync("/api/v1/admin/groups", new GroupRequest(name, null), Ct))
            .ReadStrictAsync<GroupResponse>(Ct);

        Assert.Equal(
            HttpStatusCode.BadRequest,
            (await sysadmin.PostJsonAsync("/api/v1/admin/groups", new GroupRequest(name.ToUpperInvariant(), null), Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.BadRequest,
            (await sysadmin.PostJsonAsync($"/api/v1/admin/groups/{first.Id}/members", new AddGroupMemberRequest(Guid.NewGuid()), Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.BadRequest,
            (await sysadmin.PostJsonAsync(
                $"/api/v1/admin/groups/{first.Id}/members", new AddGroupMemberRequest(SystemUserIds.Abandoned), Ct)).StatusCode);
    }

    // ---- assignments ----

    [Fact]
    public async Task An_assignment_resolves_its_worlds_and_is_edited_in_place()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, targetId, targetName, _) = await _kit.CreateUserAsync("target");
        var prefix = AdminTestKit.Unique("assign")[..12];
        var named = await _kit.CreateWorldAsync($"{prefix}-a");
        var byId = await _kit.CreateWorldAsync(AdminTestKit.Unique("byid"));
        var role = await CreateRoleViaApiAsync(sysadmin, ("admin.worlds", ApiKeyAccess.Read));

        var created = await sysadmin.PostJsonAsync(
            "/api/v1/admin/role-assignments",
            new CreateRoleAssignmentRequest(role.Id, targetId, null, [byId], [$"{prefix}-*"]), Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var assignment = await created.ReadStrictAsync<RoleAssignmentResponse>(Ct);
        Assert.Equal(role.Name, assignment.RoleName);
        Assert.Equal(targetName, assignment.UserName);
        Assert.Null(assignment.GroupId);
        Assert.Equal(new HashSet<Guid> { named, byId }, assignment.MatchedWorldIds.ToHashSet());

        // A world created later that matches shows up without editing the assignment.
        var later = await _kit.CreateWorldAsync($"{prefix}-b");
        var listed = await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments?userId={targetId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct);
        Assert.Contains(later, Assert.Single(listed).MatchedWorldIds);

        var edited = await sysadmin.PutJsonAsync(
            $"/api/v1/admin/role-assignments/{assignment.Id}", new UpdateRoleAssignmentRequest([byId], []), Ct);
        Assert.Equal(HttpStatusCode.OK, edited.StatusCode);
        var after = await edited.ReadStrictAsync<RoleAssignmentResponse>(Ct);
        Assert.Equal(assignment.Id, after.Id);
        Assert.Equal([byId], after.MatchedWorldIds);

        Assert.Equal(HttpStatusCode.NoContent, (await sysadmin.DeleteAsync($"/api/v1/admin/role-assignments/{assignment.Id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await sysadmin.DeleteAsync($"/api/v1/admin/role-assignments/{assignment.Id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task An_assignment_needs_one_subject_known_worlds_and_a_unique_role_per_subject()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");
        var groupId = await _kit.CreateGroupAsync();
        var role = await CreateRoleViaApiAsync(sysadmin, ("admin.worlds", ApiKeyAccess.Read));

        async Task<HttpStatusCode> Create(CreateRoleAssignmentRequest body) =>
            (await sysadmin.PostJsonAsync("/api/v1/admin/role-assignments", body, Ct)).StatusCode;

        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, targetId, groupId, null, ["*"])));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, null, null, null, ["*"])));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, targetId, null, null, null)));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, targetId, null, [Guid.NewGuid()], null)));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, targetId, null, null, [new string('x', 101)])));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(Guid.NewGuid(), targetId, null, null, ["*"])));
        Assert.Equal(HttpStatusCode.BadRequest, await Create(new(role.Id, Guid.NewGuid(), null, null, ["*"])));

        Assert.Equal(HttpStatusCode.Created, await Create(new(role.Id, targetId, null, null, ["*"])));
        Assert.Equal(HttpStatusCode.Conflict, await Create(new(role.Id, targetId, null, null, ["a*"])));
        Assert.Equal(HttpStatusCode.Created, await Create(new(role.Id, null, groupId, null, ["*"])));
    }

    [Fact]
    public async Task The_pattern_preview_lists_the_worlds_the_patterns_match_now()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var prefix = AdminTestKit.Unique("prev")[..10];
        var match = await _kit.CreateWorldAsync($"{prefix}-1");
        await _kit.CreateWorldAsync(AdminTestKit.Unique("noprev"));

        var preview = await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments/preview?pattern={prefix}%3F1", Ct))
            .ReadStrictAsync<List<WorldPatternPreviewEntry>>(Ct);
        Assert.Equal(match, Assert.Single(preview).WorldId);

        var none = await (await sysadmin.GetAsync("/api/v1/admin/role-assignments/preview", Ct))
            .ReadStrictAsync<List<WorldPatternPreviewEntry>>(Ct);
        Assert.Empty(none);
    }

    // ---- last sysadmin ----

    [Fact]
    public async Task The_last_sysadmin_assignment_cannot_be_removed_or_narrowed_but_another_can()
    {
        var (sysadmin, sysadminId) = await _kit.CreateSysadminAsync();
        await _kit.IsolateAsOnlySysadminAsync(sysadminId);
        var own = (await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments?userId={sysadminId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct)).Single();

        var delete = await sysadmin.DeleteAsync($"/api/v1/admin/role-assignments/{own.Id}", Ct);
        Assert.Equal(HttpStatusCode.Conflict, delete.StatusCode);
        Assert.Equal("At least one sysadmin must remain.", (await delete.ReadStrictAsync<ProblemDetails>(Ct)).Title);

        var world = await _kit.CreateWorldAsync(AdminTestKit.Unique("w"));
        var narrow = await sysadmin.PutJsonAsync(
            $"/api/v1/admin/role-assignments/{own.Id}", new UpdateRoleAssignmentRequest([world], []), Ct);
        Assert.Equal(HttpStatusCode.Conflict, narrow.StatusCode);

        // Still there, unchanged, and still all-powerful.
        var stored = (await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments?userId={sysadminId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct)).Single();
        Assert.Equal(["*"], stored.WorldPatterns);

        // With a second sysadmin the first may go.
        var (_, otherId) = await _kit.CreateSysadminAsync();
        Assert.Equal(HttpStatusCode.NoContent, (await sysadmin.DeleteAsync($"/api/v1/admin/role-assignments/{own.Id}", Ct)).StatusCode);
        await _kit.IsolateAsOnlySysadminAsync(otherId);
    }

    [Fact]
    public async Task A_custom_role_carrying_admin_sysadmin_counts_as_a_sysadmin()
    {
        var (sysadmin, sysadminId) = await _kit.CreateSysadminAsync();
        await _kit.IsolateAsOnlySysadminAsync(sysadminId, includeGroups: true);
        var role = await _kit.CreateRoleAsync(
            (ApiKeyFeature.AdminSysadmin, ApiKeyAccess.ReadWrite), (ApiKeyFeature.AdminRoles, ApiKeyAccess.ReadWrite));
        var (holder, holderId) = await _kit.CreateHolderAsync(role);

        var me = await (await holder.GetAsync("/api/v1/auth/me", Ct)).ReadStrictAsync<UserResponse>(Ct);
        Assert.Equal(ApiKeyAccess.ReadWrite, me.Permissions[ApiKeyFeature.AdminSysadmin]);

        // The holder keeps the invariant alive, so the Sysadmin role's last assignment may go…
        var own = (await (await sysadmin.GetAsync($"/api/v1/admin/role-assignments?userId={sysadminId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct)).Single();
        Assert.Equal(HttpStatusCode.NoContent, (await holder.DeleteAsync($"/api/v1/admin/role-assignments/{own.Id}", Ct)).StatusCode);

        // …but now the holder's own assignment is the last one.
        var held = (await (await holder.GetAsync($"/api/v1/admin/role-assignments?userId={holderId}", Ct))
            .ReadStrictAsync<List<RoleAssignmentResponse>>(Ct)).Single();
        Assert.Equal(HttpStatusCode.Conflict, (await holder.DeleteAsync($"/api/v1/admin/role-assignments/{held.Id}", Ct)).StatusCode);

        // Taking admin.sysadmin out of the role, or deleting the role, would leave no sysadmin either.
        var strip = await holder.PutJsonAsync(
            $"/api/v1/admin/roles/{role}",
            new RoleRequest(AdminTestKit.Unique("role"), null, new() { [ApiKeyFeature.AdminRoles] = ApiKeyAccess.ReadWrite }),
            Ct);
        Assert.Equal(HttpStatusCode.Conflict, strip.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await holder.DeleteAsync($"/api/v1/admin/roles/{role}", Ct)).StatusCode);

        var (_, nextId) = await _kit.CreateSysadminAsync();
        await _kit.IsolateAsOnlySysadminAsync(nextId);
    }

    [Fact]
    public async Task A_sysadmin_held_through_a_group_counts_and_removing_the_last_member_is_refused()
    {
        // The caller is a sysadmin only through the group, and the group is the only carrier of the role.
        var (caller, callerId, _, _) = await _kit.CreateUserAsync("viagroup");
        var (_, memberId, _, _) = await _kit.CreateUserAsync("member");
        var groupId = await _kit.CreateGroupAsync(callerId, memberId);
        await _kit.AssignToGroupAsync(groupId, SystemRoleIds.Sysadmin);
        await _kit.IsolateAsOnlySysadminAsync(Guid.Empty);
        Assert.Equal(HttpStatusCode.OK, (await caller.GetAsync("/api/v1/admin/roles", Ct)).StatusCode);

        Assert.Equal(
            HttpStatusCode.NoContent,
            (await caller.DeleteAsync($"/api/v1/admin/groups/{groupId}/members/{memberId}", Ct)).StatusCode);

        Assert.Equal(
            HttpStatusCode.Conflict,
            (await caller.DeleteAsync($"/api/v1/admin/groups/{groupId}/members/{callerId}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await caller.DeleteAsync($"/api/v1/admin/groups/{groupId}", Ct)).StatusCode);
        Assert.Equal(1, await _kit.WithDbAsync(db => db.GroupMembers.CountAsync(m => m.GroupId == groupId, Ct)));

        // Leave a direct sysadmin behind for the other tests of this class.
        await _kit.WithDbAsync(db => Bjarnoy.TestSupport.AdminGrants.GrantSysadminAsync(db, callerId, Ct));
    }

    // ---- per user ----

    [Fact]
    public async Task A_users_permission_summary_lists_groups_and_levels_per_world()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, _, _) = await _kit.CreateUserAsync("subject");
        var world = await _kit.CreateWorldAsync(AdminTestKit.Unique("w"));
        var worldsRole = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.ReadWrite));
        var reportsRole = await _kit.CreateRoleAsync(("admin.reports", ApiKeyAccess.Read));
        var groupId = await _kit.CreateGroupAsync(userId);
        await _kit.AssignToGroupAsync(groupId, reportsRole);
        await _kit.WithDbAsync(db => Bjarnoy.TestSupport.AdminGrants.GrantRoleAsync(db, userId, worldsRole, [world], null, Ct));

        var summary = await (await sysadmin.GetAsync($"/api/v1/admin/users/{userId}/permissions", Ct))
            .ReadStrictAsync<AdminUserPermissionsResponse>(Ct);

        Assert.False(summary.IsSysadmin);
        Assert.Equal(groupId, Assert.Single(summary.Groups).Id);
        var reports = summary.Permissions.Single(p => p.Id == "admin.reports");
        Assert.Equal(ApiKeyAccess.Read, reports.AllWorlds);
        var worlds = summary.Permissions.Single(p => p.Id == "admin.worlds");
        Assert.Null(worlds.AllWorlds);
        var grant = Assert.Single(worlds.Worlds);
        Assert.Equal((world, ApiKeyAccess.ReadWrite), (grant.WorldId, grant.Access));
        Assert.Equal(HttpStatusCode.NotFound, (await sysadmin.GetAsync($"/api/v1/admin/users/{Guid.NewGuid()}/permissions", Ct)).StatusCode);
    }

    [Fact]
    public async Task The_user_list_shows_roles_held_directly_and_through_groups()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, userName, _) = await _kit.CreateUserAsync("subject");
        var viaGroup = await _kit.CreateRoleAsync(("admin.reports", ApiKeyAccess.Read));
        var groupId = await _kit.CreateGroupAsync(userId);
        await _kit.AssignToGroupAsync(groupId, viaGroup);
        await _kit.WithDbAsync(db => Bjarnoy.TestSupport.AdminGrants.GrantRoleAsync(db, userId, SystemRoleIds.Moderator, null, ["*"], Ct));

        var page = await (await sysadmin.GetAsync($"/api/v1/admin/users?search={userName}", Ct)).ReadStrictAsync<PagedAdminUsersResponse>(Ct);

        var item = Assert.Single(page.Items);
        Assert.False(item.IsSysadmin);
        Assert.Equal(2, item.Roles.Count);
        Assert.Contains("Moderator", item.Roles);
    }
}
