using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Admin user management (issue #29): list/search/filter, edit the display
/// name, and lock/ban control — the admin-facing surface over the
/// enforcement #26 already wires into login/refresh and mutating game endpoints.
/// </summary>
public static class AdminUserEndpoints
{
    public static IEndpointRouteBuilder MapAdminUserEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var users = app.MapGroup("/api/v1/admin/users")
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Admin", "Users")
            .RequireAdminPermission(ApiKeyFeature.AdminUsers);

        users.MapGet("/", ListUsers)
            .WithName("AdminListUsers")
            .WithSummary("Lists users, paged, with optional search and status filter.");

        users.MapGet("/lookup", LookupUsers)
            .WithName("AdminLookupUsers")
            .WithSummary("Account autocomplete: matches user names and also settlement and jarl names, resolved to the owning account.");

        users.MapGet("/{userId:guid}", GetUser)
            .WithName("AdminGetUser")
            .WithSummary("A user's detail, including the settlements they own.");

        users.MapPatch("/{userId:guid}", UpdateUser)
            .WithName("AdminUpdateUser")
            .WithSummary("Updates a user's display name.");

        users.MapGet("/{userId:guid}/permissions", GetPermissions)
            .WithName("AdminGetUserPermissions")
            .WithSummary("What a user may do in the admin area: the groups they are in and their effective permission per area and world.");

        users.MapPost("/{userId:guid}/status", SetStatus)
            .WithName("AdminSetUserStatus")
            .WithSummary("Locks, unlocks, bans, or unbans a user.")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersModeration)
            .RequireSysadminForAdminTarget();

        users.MapPost("/{userId:guid}/premium", SetPremium)
            .WithName("AdminSetUserPremium")
            .WithSummary("Grants or revokes a user's premium flag (gates the fight simulator).")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersEntitlements);

        users.MapPost("/{userId:guid}/two-factor/reset", ResetTwoFactor)
            .WithName("AdminResetUserTwoFactor")
            .WithSummary("Turns a user's two-factor off (lost authenticator and recovery codes), clears its secret and recovery codes and revokes the user's sessions.")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersSecurity)
            .RequireSysadminForAdminTarget()
            // Not for API keys: a key must not be able to lower an account's protection.
            .ApiKeyForbidden();

        users.MapGet("/{userId:guid}/external-logins", ListExternalLogins)
            .WithName("AdminListUserExternalLogins")
            .WithSummary("A user's sign-in links (Steam, Discord).")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersSecurity);

        users.MapDelete("/{userId:guid}/external-logins/{provider}", UnlinkExternalLogin)
            .WithName("AdminUnlinkUserExternalLogin")
            .WithSummary("Removes one of a user's sign-in links, also when it is their last login method, and ends their sessions.")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersSecurity)
            .RequireSysadminForAdminTarget()
            .ApiKeyForbidden();

        users.MapPost("/{userId:guid}/sessions/revoke", RevokeSessions)
            .WithName("AdminRevokeUserSessions")
            .WithSummary("Ends every session of a user: their refresh tokens are revoked and their access tokens run out within minutes.")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersSecurity)
            .RequireSysadminForAdminTarget()
            .ApiKeyForbidden();

        users.MapPost("/{userId:guid}/renown", SetRenown)
            .WithName("AdminSetUserRenown")
            .WithSummary("Sets a user's renown total in one world (the per-world figure that gates founding more settlements).")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersEntitlements);

        users.MapPost("/{userId:guid}/extra-queue-slots", SetExtraQueueSlots)
            .WithName("AdminSetUserExtraQueueSlots")
            .WithSummary("Sets a user's extra waiting-queue slots: places added to the waiting build queue of every settlement the user owns, with or without premium.")
            .RequireAdminPermission(ApiKeyFeature.AdminUsersEntitlements);

        return app;
    }

    private static async Task<Ok<PagedAdminUsersResponse>> ListUsers(
        string? search,
        string? status,
        int? page,
        int? pageSize,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        UserStatus? statusFilter = null;
        if (!string.IsNullOrWhiteSpace(status) && Enum.TryParse<UserStatus>(status, ignoreCase: true, out var parsed))
        {
            statusFilter = parsed;
        }

        var effectivePage = page is > 0 ? page.Value : 1;
        var effectivePageSize = pageSize is > 0 and <= 200 ? pageSize.Value : 25;

        var result = await userService.GetUsersAsync(
            search, statusFilter, effectivePage, effectivePageSize, cancellationToken);

        var roles = await roleService.SummariesAsync([.. result.Users.Select(u => u.Id)], cancellationToken);
        IReadOnlyList<AdminUserResponse> items =
        [
            .. result.Users.Select(u => AdminUserResponse.From(
                u, result.SettlementCounts.GetValueOrDefault(u.Id), roles.GetValueOrDefault(u.Id, UserRoleSummary.None))),
        ];

        return TypedResults.Ok(new PagedAdminUsersResponse(items, result.TotalCount, effectivePage, effectivePageSize));
    }

    private static async Task<Ok<IReadOnlyList<AdminUserLookupResponse>>> LookupUsers(
        string? q,
        int? limit,
        UserService userService,
        CancellationToken cancellationToken)
    {
        var matches = await userService.LookupAsync(q, limit is > 0 and <= 25 ? limit.Value : 10, cancellationToken);
        IReadOnlyList<AdminUserLookupResponse> items = [.. matches.Select(AdminUserLookupResponse.From)];
        return TypedResults.Ok(items);
    }

    private static async Task<Results<Ok<AdminUserDetailResponse>, NotFound>> GetUser(
        Guid userId,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        var detail = await userService.GetUserDetailAsync(userId, cancellationToken);
        if (detail is null)
        {
            return TypedResults.NotFound();
        }

        var roles = await roleService.SummariesAsync([userId], cancellationToken);
        return TypedResults.Ok(AdminUserDetailResponse.From(
            detail.User, detail.Settlements, roles.GetValueOrDefault(userId, UserRoleSummary.None)));
    }

    private static async Task<Results<Ok<AdminUserPermissionsResponse>, NotFound>> GetPermissions(
        Guid userId,
        UserService userService,
        AdminPermissionService permissionService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        if (await userService.GetUserDetailAsync(userId, cancellationToken) is null)
        {
            return TypedResults.NotFound();
        }

        var effective = await permissionService.GetAsync(userId, cancellationToken);
        var entries = effective.HeldPermissions.Select(id =>
        {
            var everywhere = effective.AllWorldsLevel(id);
            return new AdminUserPermissionEntry(
                id,
                everywhere == ApiKeyAccess.None ? null : everywhere,
                [.. effective.WorldGrants(id).Select(w => new AdminPermissionWorldAccess(w.Key, w.Value)).OrderBy(w => w.WorldId)]);
        }).ToList();
        var groups = await roleService.GroupsOfAsync(userId, cancellationToken);
        return TypedResults.Ok(new AdminUserPermissionsResponse(
            effective.IsSysadmin, entries, [.. groups.Select(g => new AdminGroupRef(g.Id, g.Name))]));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound>> UpdateUser(
        Guid userId,
        UpdateAdminUserRequest request,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var (outcome, user) = await userService.UpdateUserAsync(userId, request.DisplayName, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        return TypedResults.Ok(await ToResponseAsync(user!, userService, roleService, cancellationToken));
    }

    /// <summary>The one place an edited user is turned into the admin response: settlement count and roles read fresh.</summary>
    private static async Task<AdminUserResponse> ToResponseAsync(
        UserEntity user, UserService userService, AdminRoleService roleService, CancellationToken cancellationToken)
    {
        var settlementCount = await userService.GetSettlementCountAsync(user.Id, cancellationToken);
        var roles = await roleService.SummariesAsync([user.Id], cancellationToken);
        return AdminUserResponse.From(user, settlementCount, roles.GetValueOrDefault(user.Id, UserRoleSummary.None));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetStatus(
        Guid userId,
        SetUserStatusRequest request,
        UserService userService,
        ClaimsPrincipal principal,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (!Enum.TryParse<UserStatus>(request.Status, ignoreCase: true, out var status))
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.Status)] = ["Valid: active, locked, banned."],
            });
        }

        // RequireAdminPermission already requires a valid, authenticated caller, so NameIdentifier is always present here.
        var actingUserId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

        var (outcome, user) = await userService.SetStatusAsync(
            userId, status, request.Reason, actingUserId, cancellationToken);

        if (outcome == UserStatusChangeOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        if (outcome == UserStatusChangeOutcome.CannotActOnSelf)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.Status)] = ["You cannot lock or ban your own account."],
            });
        }

        return TypedResults.Ok(await ToResponseAsync(user!, userService, roleService, cancellationToken));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound>> SetPremium(
        Guid userId,
        SetUserPremiumRequest request,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var (outcome, user) = await userService.SetPremiumAsync(userId, request.IsPremium, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        return TypedResults.Ok(await ToResponseAsync(user!, userService, roleService, cancellationToken));
    }

    private static async Task<Results<NoContent, NotFound>> ResetTwoFactor(
        Guid userId,
        TwoFactorService twoFactor,
        ClaimsPrincipal principal,
        CancellationToken cancellationToken)
    {
        // RequireAdminPermission already requires a valid, authenticated caller, so NameIdentifier is always present here.
        var actingUserId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

        return await twoFactor.ResetAsync(userId, actingUserId, cancellationToken)
            ? TypedResults.NoContent()
            : TypedResults.NotFound();
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetRenown(
        Guid userId,
        SetUserRenownRequest request,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (!double.IsFinite(request.Renown) || request.Renown < 0)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.Renown)] = ["Renown must be a number of zero or more."],
            });
        }

        var (outcome, user) = await userService.SetRenownAsync(userId, request.WorldId, request.Renown, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        return TypedResults.Ok(await ToResponseAsync(user!, userService, roleService, cancellationToken));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetExtraQueueSlots(
        Guid userId,
        SetUserExtraQueueSlotsRequest request,
        UserService userService,
        AdminRoleService roleService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (request.ExtraQueueSlots < 0)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.ExtraQueueSlots)] = ["Extra queue slots must be a whole number of zero or more."],
            });
        }

        var (outcome, user) = await userService.SetExtraQueueSlotsAsync(userId, request.ExtraQueueSlots, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        return TypedResults.Ok(await ToResponseAsync(user!, userService, roleService, cancellationToken));
    }

    private static async Task<Results<Ok<IReadOnlyList<AdminExternalLoginResponse>>, NotFound>> ListExternalLogins(
        Guid userId,
        ExternalLoginService external,
        CancellationToken cancellationToken)
    {
        var links = await external.GetLinksForAdminAsync(userId, cancellationToken);
        if (links is null)
        {
            return TypedResults.NotFound();
        }

        IReadOnlyList<AdminExternalLoginResponse> response = [.. links.Select(AdminExternalLoginResponse.From)];
        return TypedResults.Ok(response);
    }

    private static async Task<Results<Ok<AdminUnlinkResponse>, NotFound>> UnlinkExternalLogin(
        Guid userId,
        string provider,
        ExternalLoginService external,
        ClaimsPrincipal principal,
        ILogger<ExternalLoginService> logger,
        CancellationToken cancellationToken)
    {
        var (outcome, hasLoginMethodLeft) = await external.AdminUnlinkAsync(userId, provider, cancellationToken);
        if (outcome != UnlinkOutcome.Success)
        {
            return TypedResults.NotFound();
        }

        logger.LogInformation(
            "Admin {AdminId} removed the {Provider} sign-in link of user {UserId} and ended their sessions.",
            principal.GetUserId(), provider, userId);
        return TypedResults.Ok(new AdminUnlinkResponse(hasLoginMethodLeft));
    }

    private static async Task<Results<NoContent, NotFound>> RevokeSessions(
        Guid userId,
        UserService userService,
        ClaimsPrincipal principal,
        ILogger<UserService> logger,
        CancellationToken cancellationToken)
    {
        if (!await userService.RevokeSessionsAsync(userId, cancellationToken))
        {
            return TypedResults.NotFound();
        }

        logger.LogInformation("Admin {AdminId} ended all sessions of user {UserId}.", principal.GetUserId(), userId);
        return TypedResults.NoContent();
    }
}
