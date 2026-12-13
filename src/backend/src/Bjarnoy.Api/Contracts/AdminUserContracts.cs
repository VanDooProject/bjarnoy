using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Contracts;

public sealed record AdminUserResponse(
    Guid Id,
    string UserName,
    string? DisplayName,
    string Role,
    string Status,
    string? StatusReason,
    DateTimeOffset? StatusChangedAt,
    int SettlementCount,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastLoginAt,
    bool IsPremium,
    bool TwoFactorEnabled,
    int ExtraQueueSlots)
{
    public static AdminUserResponse From(UserEntity user, int settlementCount)
    {
        ArgumentNullException.ThrowIfNull(user);

        return new AdminUserResponse(
            user.Id,
            user.UserName,
            user.DisplayName,
            user.Role.ToString().ToLowerInvariant(),
            user.Status.ToString().ToLowerInvariant(),
            user.StatusReason,
            user.StatusChangedAt,
            settlementCount,
            user.CreatedAt,
            user.LastLoginAt,
            user.IsPremium,
            user.TotpEnabledAt is not null,
            user.ExtraQueueSlots);
    }
}

public sealed record AdminUserSettlementSummary(Guid Id, Guid WorldId, string WorldName, string Name)
{
    public static AdminUserSettlementSummary From(SettlementEntity settlement)
    {
        ArgumentNullException.ThrowIfNull(settlement);
        ArgumentNullException.ThrowIfNull(settlement.World);

        return new AdminUserSettlementSummary(settlement.Id, settlement.WorldId, settlement.World.Name, settlement.Name);
    }
}

public sealed record AdminUserDetailResponse(
    Guid Id,
    string UserName,
    string? DisplayName,
    string Role,
    string Status,
    string? StatusReason,
    DateTimeOffset? StatusChangedAt,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastLoginAt,
    IReadOnlyList<AdminUserSettlementSummary> Settlements)
{
    public static AdminUserDetailResponse From(UserEntity user, IReadOnlyList<SettlementEntity> settlements)
    {
        ArgumentNullException.ThrowIfNull(user);
        ArgumentNullException.ThrowIfNull(settlements);

        return new AdminUserDetailResponse(
            user.Id,
            user.UserName,
            user.DisplayName,
            user.Role.ToString().ToLowerInvariant(),
            user.Status.ToString().ToLowerInvariant(),
            user.StatusReason,
            user.StatusChangedAt,
            user.CreatedAt,
            user.LastLoginAt,
            [.. settlements.Select(AdminUserSettlementSummary.From)]);
    }
}

/// <summary>
/// One autocomplete hit of <c>GET /admin/users/lookup</c>. <c>Kind</c> is <c>user</c> (a registered account, with
/// <c>UserId</c>) or <c>anonymous</c> (a player without an account, identified by <c>SettlementId</c>; the client-local
/// owner id is never returned). <c>Via</c> says what matched: <c>user</c>, <c>settlement</c> or <c>jarl</c>.
/// </summary>
public sealed record AdminUserLookupResponse(
    string Kind,
    Guid? UserId,
    string UserName,
    string? DisplayName,
    string? Role,
    string? Status,
    string Via,
    string? MatchedName,
    string? WorldName,
    Guid? SettlementId,
    string? SettlementName)
{
    public static AdminUserLookupResponse From(UserLookupMatch match)
    {
        ArgumentNullException.ThrowIfNull(match);

        var via = match.Via.ToString().ToLowerInvariant();
        return match.User is { } user
            ? new AdminUserLookupResponse(
                "user", user.Id, user.UserName, user.DisplayName, user.Role.ToString().ToLowerInvariant(),
                user.Status.ToString().ToLowerInvariant(), via, match.MatchedName, match.WorldName, null, null)
            : new AdminUserLookupResponse(
                "anonymous", null, match.JarlName ?? string.Empty, null, null, null, via, match.MatchedName,
                match.WorldName, match.SettlementId, match.SettlementName);
    }
}

public sealed record PagedAdminUsersResponse(
    IReadOnlyList<AdminUserResponse> Items,
    int TotalCount,
    int Page,
    int PageSize);

/// <param name="DisplayName">Omit to leave unchanged.</param>
/// <param name="Role">Omit to leave unchanged. One of <c>player</c>, <c>admin</c>.</param>
public sealed record UpdateAdminUserRequest(string? DisplayName = null, string? Role = null);

/// <param name="Status">One of <c>active</c>, <c>locked</c>, <c>banned</c>.</param>
/// <param name="Reason">Stored on the user for moderators; optional.</param>
public sealed record SetUserStatusRequest(string Status, string? Reason = null);

/// <param name="IsPremium">Grants premium (true) or revokes it (false).</param>
public sealed record SetUserPremiumRequest(bool IsPremium);

/// <param name="WorldId">The world whose renown row is set; renown is kept per player per world.</param>
/// <param name="Renown">The player's new renown total in that world; zero or more.</param>
public sealed record SetUserRenownRequest(Guid WorldId, double Renown);

/// <summary>One player's stored renown total in a world.</summary>
public sealed record AdminWorldRenownEntry(Guid UserId, double Renown);

/// <param name="ExtraQueueSlots">Extra places in the waiting build queue of each settlement the account owns; zero or more.</param>
public sealed record SetUserExtraQueueSlotsRequest(int ExtraQueueSlots);
