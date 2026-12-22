using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Microsoft.AspNetCore.Mvc;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Roles, groups and role assignments: who may do what in the admin area (docs/tech/admin-permissions.md). All of it needs
/// <c>admin.roles</c> and none of it is open to API keys: a key must not be able to give itself or anyone more rights.
/// </summary>
public static class AdminRoleEndpoints
{
    public static IEndpointRouteBuilder MapAdminRoleEndpoints(this IEndpointRouteBuilder app, ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        RouteGroupBuilder Group(string path) => app.MapGroup(path)
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Admin", "Roles")
            .RequireAdminPermission(ApiKeyFeature.AdminRoles)
            .ApiKeyForbidden();

        Group("/api/v1/admin/permissions")
            .MapGet("/", ListPermissions)
            .WithName("AdminListPermissions")
            .WithSummary("The admin permissions a role can hold, with whether each is limited by world.");

        var roles = Group("/api/v1/admin/roles");
        roles.MapGet("/", ListRoles).WithName("AdminListRoles").WithSummary("Lists the roles with their permissions and how many assignments hold each.");
        roles.MapPost("/", CreateRole).WithName("AdminCreateRole").WithSummary("Creates a role.");
        roles.MapPut("/{roleId:guid}", UpdateRole).WithName("AdminUpdateRole").WithSummary("Replaces a role's name, description and permissions. The Sysadmin role is locked (409).");
        roles.MapDelete("/{roleId:guid}", DeleteRole).WithName("AdminDeleteRole").WithSummary("Deletes a role and its assignments. The Sysadmin role is locked (409).");

        var groups = Group("/api/v1/admin/groups");
        groups.MapGet("/", ListGroups).WithName("AdminListGroups").WithSummary("Lists the groups with their member counts.");
        groups.MapPost("/", CreateGroup).WithName("AdminCreateGroup").WithSummary("Creates a group.");
        groups.MapPut("/{groupId:guid}", UpdateGroup).WithName("AdminUpdateGroup").WithSummary("Renames a group.");
        groups.MapDelete("/{groupId:guid}", DeleteGroup).WithName("AdminDeleteGroup")
            .WithSummary("Deletes a group with its memberships and assignments; 409 when that would leave no sysadmin.");
        groups.MapGet("/{groupId:guid}/members", ListMembers).WithName("AdminListGroupMembers").WithSummary("Lists a group's members.");
        groups.MapPost("/{groupId:guid}/members", AddMember).WithName("AdminAddGroupMember").WithSummary("Adds a user to a group.");
        groups.MapDelete("/{groupId:guid}/members/{userId:guid}", RemoveMember).WithName("AdminRemoveGroupMember")
            .WithSummary("Removes a user from a group; 409 when that would leave no sysadmin.");

        var assignments = Group("/api/v1/admin/role-assignments");
        assignments.MapGet("/", ListAssignments).WithName("AdminListRoleAssignments")
            .WithSummary("Lists role assignments, optionally for one user, group or role, with the worlds each covers now.");
        assignments.MapGet("/preview", PreviewPatterns).WithName("AdminPreviewWorldPatterns")
            .WithSummary("The worlds the given name patterns (?pattern=a&pattern=b) match right now.");
        assignments.MapPost("/", CreateAssignment).WithName("AdminCreateRoleAssignment")
            .WithSummary("Gives a role to a user or a group for some worlds; one assignment per role and subject.");
        assignments.MapPut("/{assignmentId:guid}", UpdateAssignment).WithName("AdminUpdateRoleAssignment")
            .WithSummary("Replaces the worlds of an assignment; 409 when that would leave no sysadmin.");
        assignments.MapDelete("/{assignmentId:guid}", DeleteAssignment).WithName("AdminDeleteRoleAssignment")
            .WithSummary("Removes an assignment; 409 when that would leave no sysadmin.");

        return app;
    }

    private static IResult ListPermissions() =>
        Results.Ok(ApiKeyFeature.Catalogue.Where(f => f.Admin).Select(AdminPermissionResponse.From).ToList());

    // ---- roles ----

    private static async Task<IResult> ListRoles(AdminRoleService service, CancellationToken ct) =>
        Results.Ok((await service.ListRolesAsync(ct)).Select(RoleResponse.From).ToList());

    private static async Task<IResult> CreateRole(RoleRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        var result = await service.CreateRoleAsync(body.Name, body.Description, body.Permissions, ct);
        return Respond(result, role => Results.Created($"/api/v1/admin/roles/{role.Role.Id}", RoleResponse.From(role)));
    }

    private static async Task<IResult> UpdateRole(Guid roleId, RoleRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        var result = await service.UpdateRoleAsync(roleId, body.Name, body.Description, body.Permissions, ct);
        return Respond(result, role => Results.Ok(RoleResponse.From(role)));
    }

    private static async Task<IResult> DeleteRole(Guid roleId, AdminRoleService service, CancellationToken ct) =>
        Respond(await service.DeleteRoleAsync(roleId, ct), _ => Results.NoContent());

    // ---- groups ----

    private static async Task<IResult> ListGroups(AdminRoleService service, CancellationToken ct) =>
        Results.Ok((await service.ListGroupsAsync(ct)).Select(GroupResponse.From).ToList());

    private static async Task<IResult> CreateGroup(GroupRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        var result = await service.CreateGroupAsync(body.Name, body.Description, ct);
        return Respond(result, group => Results.Created($"/api/v1/admin/groups/{group.Group.Id}", GroupResponse.From(group)));
    }

    private static async Task<IResult> UpdateGroup(Guid groupId, GroupRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        return Respond(await service.UpdateGroupAsync(groupId, body.Name, body.Description, ct), group => Results.Ok(GroupResponse.From(group)));
    }

    private static async Task<IResult> DeleteGroup(Guid groupId, AdminRoleService service, CancellationToken ct) =>
        Respond(await service.DeleteGroupAsync(groupId, ct), _ => Results.NoContent());

    private static async Task<IResult> ListMembers(Guid groupId, AdminRoleService service, CancellationToken ct) =>
        Respond(
            await service.ListMembersAsync(groupId, ct),
            users => Results.Ok(users.Select(GroupMemberResponse.From).ToList()));

    private static async Task<IResult> AddMember(
        Guid groupId, AddGroupMemberRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        return Respond(await service.AddMemberAsync(groupId, body.UserId, ct), user => Results.Ok(GroupMemberResponse.From(user)));
    }

    private static async Task<IResult> RemoveMember(Guid groupId, Guid userId, AdminRoleService service, CancellationToken ct) =>
        Respond(await service.RemoveMemberAsync(groupId, userId, ct), _ => Results.NoContent());

    // ---- assignments ----

    private static async Task<IResult> ListAssignments(
        Guid? userId, Guid? groupId, Guid? roleId, AdminRoleService service, CancellationToken ct) =>
        Results.Ok((await service.ListAssignmentsAsync(userId, groupId, roleId, ct)).Select(RoleAssignmentResponse.From).ToList());

    private static async Task<IResult> PreviewPatterns(
        [FromQuery(Name = "pattern")] string[]? pattern, AdminRoleService service, CancellationToken ct) =>
        Results.Ok((await service.PreviewAsync(pattern ?? [], ct)).Select(w => new WorldPatternPreviewEntry(w.Id, w.Name)).ToList());

    private static async Task<IResult> CreateAssignment(
        CreateRoleAssignmentRequest body, ClaimsPrincipal user, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        var result = await service.CreateAssignmentAsync(
            body.RoleId, body.UserId, body.GroupId, body.WorldIds, body.WorldPatterns, user.GetUserId(), ct);
        return Respond(
            result,
            view => Results.Created($"/api/v1/admin/role-assignments/{view.Assignment.Id}", RoleAssignmentResponse.From(view)));
    }

    private static async Task<IResult> UpdateAssignment(
        Guid assignmentId, UpdateRoleAssignmentRequest body, AdminRoleService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(body);
        return Respond(
            await service.UpdateAssignmentAsync(assignmentId, body.WorldIds, body.WorldPatterns, ct),
            view => Results.Ok(RoleAssignmentResponse.From(view)));
    }

    private static async Task<IResult> DeleteAssignment(Guid assignmentId, AdminRoleService service, CancellationToken ct) =>
        Respond(await service.DeleteAssignmentAsync(assignmentId, ct), _ => Results.NoContent());

    private static IResult Respond<T>(AdminRoleResult<T> result, Func<T, IResult> ok) => result.Outcome switch
    {
        AdminRoleOutcome.Ok => ok(result.Value!),
        AdminRoleOutcome.NotFound => Results.NotFound(),
        AdminRoleOutcome.Invalid => Results.ValidationProblem(result.Errors!.ToDictionary()),
        _ => Results.Problem(title: result.Message, statusCode: StatusCodes.Status409Conflict),
    };
}
