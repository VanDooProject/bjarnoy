using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Admin-only user management (issue #29): list/search/filter, edit display
/// name/role, and lock/ban control — the admin-facing surface over the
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
            .RequireAuthorization("Admin")
            .WithApiKeyFeature(ApiKeyFeature.AdminUsers);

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
            .WithSummary("Updates a user's display name and/or role.");

        users.MapPost("/{userId:guid}/status", SetStatus)
            .WithName("AdminSetUserStatus")
            .WithSummary("Locks, unlocks, bans, or unbans a user.");

        users.MapPost("/{userId:guid}/premium", SetPremium)
            .WithName("AdminSetUserPremium")
            .WithSummary("Grants or revokes a user's premium flag (gates the fight simulator).");

        users.MapPost("/{userId:guid}/two-factor/reset", ResetTwoFactor)
            .WithName("AdminResetUserTwoFactor")
            .WithSummary("Turns a user's two-factor off (lost authenticator and recovery codes), clears its secret and recovery codes and revokes the user's sessions.")
            // Not for API keys: a key must not be able to lower an account's protection.
            .ApiKeyForbidden();

        users.MapPost("/{userId:guid}/renown", SetRenown)
            .WithName("AdminSetUserRenown")
            .WithSummary("Sets a user's renown total in one world (the per-world figure that gates founding more settlements).");

        users.MapPost("/{userId:guid}/extra-queue-slots", SetExtraQueueSlots)
            .WithName("AdminSetUserExtraQueueSlots")
            .WithSummary("Sets a user's extra waiting-queue slots: places added to the waiting build queue of every settlement the user owns, with or without premium.");

        return app;
    }

    private static async Task<Ok<PagedAdminUsersResponse>> ListUsers(
        string? search,
        string? status,
        int? page,
        int? pageSize,
        UserService userService,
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

        IReadOnlyList<AdminUserResponse> items =
        [
            .. result.Users.Select(u => AdminUserResponse.From(u, result.SettlementCounts.GetValueOrDefault(u.Id))),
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
        CancellationToken cancellationToken)
    {
        var detail = await userService.GetUserDetailAsync(userId, cancellationToken);
        return detail is null
            ? TypedResults.NotFound()
            : TypedResults.Ok(AdminUserDetailResponse.From(detail.User, detail.Settlements));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> UpdateUser(
        Guid userId,
        UpdateAdminUserRequest request,
        UserService userService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        UserRole? role = null;
        if (request.Role is not null)
        {
            if (!Enum.TryParse<UserRole>(request.Role, ignoreCase: true, out var parsedRole))
            {
                return TypedResults.ValidationProblem(new Dictionary<string, string[]>
                {
                    [nameof(request.Role)] = ["Valid: player, admin."],
                });
            }

            role = parsedRole;
        }

        var (outcome, user) = await userService.UpdateUserAsync(userId, request.DisplayName, role, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        if (outcome == UserEditOutcome.WouldRemoveLastAdmin)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.Role)] = ["This is the last remaining admin; demote another admin first."],
            });
        }

        var settlementCount = await userService.GetSettlementCountAsync(userId, cancellationToken);
        return TypedResults.Ok(AdminUserResponse.From(user!, settlementCount));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetStatus(
        Guid userId,
        SetUserStatusRequest request,
        UserService userService,
        ClaimsPrincipal principal,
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

        // The "Admin" policy already requires a valid, authenticated JWT, so
        // NameIdentifier is always present here.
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

        var settlementCount = await userService.GetSettlementCountAsync(userId, cancellationToken);
        return TypedResults.Ok(AdminUserResponse.From(user!, settlementCount));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound>> SetPremium(
        Guid userId,
        SetUserPremiumRequest request,
        UserService userService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var (outcome, user) = await userService.SetPremiumAsync(userId, request.IsPremium, cancellationToken);

        if (outcome == UserEditOutcome.NotFound)
        {
            return TypedResults.NotFound();
        }

        var settlementCount = await userService.GetSettlementCountAsync(userId, cancellationToken);
        return TypedResults.Ok(AdminUserResponse.From(user!, settlementCount));
    }

    private static async Task<Results<NoContent, NotFound>> ResetTwoFactor(
        Guid userId,
        TwoFactorService twoFactor,
        ClaimsPrincipal principal,
        CancellationToken cancellationToken)
    {
        // The "Admin" policy already requires a valid, authenticated JWT, so NameIdentifier is always present here.
        var actingUserId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

        return await twoFactor.ResetAsync(userId, actingUserId, cancellationToken)
            ? TypedResults.NoContent()
            : TypedResults.NotFound();
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetRenown(
        Guid userId,
        SetUserRenownRequest request,
        UserService userService,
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

        var settlementCount = await userService.GetSettlementCountAsync(userId, cancellationToken);
        return TypedResults.Ok(AdminUserResponse.From(user!, settlementCount));
    }

    private static async Task<Results<Ok<AdminUserResponse>, NotFound, ValidationProblem>> SetExtraQueueSlots(
        Guid userId,
        SetUserExtraQueueSlotsRequest request,
        UserService userService,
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

        var settlementCount = await userService.GetSettlementCountAsync(userId, cancellationToken);
        return TypedResults.Ok(AdminUserResponse.From(user!, settlementCount));
    }
}
