using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Api.Contracts;

/// <param name="ExistingOwnerId">
/// The client-generated local id (<c>stablePlayerId()</c> in the frontend's
/// player store) this browser was already playing under, if any. Any
/// unclaimed settlement still carrying that id is claimed by the new account
/// (<c>SettlementEntity.UserId</c>) as part of registering — see
/// <c>AuthService.RegisterAsync</c>.
/// </param>
public sealed record RegisterRequest(
    [property: Required, MinLength(3), MaxLength(50)] string UserName,
    [property: Required, MinLength(8), MaxLength(200)] string Password,
    [property: MaxLength(200)] string? ExistingOwnerId = null);

public sealed record LoginRequest(
    [property: Required] string UserName,
    [property: Required] string Password);

public sealed record RefreshRequest([property: Required] string RefreshToken);

public sealed record LogoutRequest([property: Required] string RefreshToken);

/// <param name="IsPremium">
/// Lets the frontend gate premium-only actions (the fight simulator, extra
/// field-order waypoints, the waiting build queue) upfront — greyed out
/// before a click, not just rejected after one — instead of only learning
/// about the restriction from a 403/409 once the request is already sent.
/// </param>
/// <param name="Permissions">
/// The admin permissions the account holds, id to level (<c>Read</c> or <c>ReadWrite</c>): the all-worlds level, and for a
/// world-scoped permission held only in some worlds the highest level it has in any of them. Empty for a player without
/// admin rights. The UI shows the admin area and its tabs from this; the server enforces the real rule on every call.
/// </param>
/// <param name="AdminWorldIds">
/// For each world-scoped permission in <paramref name="Permissions"/>: the worlds it covers, or null for all worlds
/// (also those created later). Absent for permissions that are not world-scoped.
/// </param>
public sealed record UserResponse(
    Guid Id,
    string UserName,
    string Status,
    string? DisplayName,
    bool IsPremium,
    string? PreferredLocale,
    IReadOnlyDictionary<string, ApiKeyAccess> Permissions,
    IReadOnlyDictionary<string, IReadOnlyList<Guid>?> AdminWorldIds)
{
    public static UserResponse From(UserEntity user, TimeProvider time, EffectivePermissions permissions)
    {
        ArgumentNullException.ThrowIfNull(user);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentNullException.ThrowIfNull(permissions);

        var held = new Dictionary<string, ApiKeyAccess>(StringComparer.Ordinal);
        var worlds = new Dictionary<string, IReadOnlyList<Guid>?>(StringComparer.Ordinal);
        foreach (var permission in permissions.HeldPermissions)
        {
            held[permission] = permissions.LevelAnywhere(permission);
            if (ApiKeyFeature.Find(permission)?.WorldScoped == true)
            {
                worlds[permission] = permissions.AllWorldsLevel(permission) > ApiKeyAccess.None
                    ? null
                    : [.. permissions.WorldGrants(permission).Keys];
            }
        }

        return new UserResponse(
            user.Id,
            user.UserName,
            user.Status.ToString().ToLowerInvariant(),
            user.DisplayName,
            user.IsPremiumAt(time.GetUtcNow()),
            user.PreferredLocale,
            held,
            worlds);
    }
}

/// <param name="AccessToken">Short-lived JWT; send as <c>Authorization: Bearer &lt;token&gt;</c>.</param>
/// <param name="RefreshToken">
/// Long-lived and single-use: <c>POST /auth/refresh</c> both consumes and
/// replaces it (rotation), so the one returned here is only ever valid until
/// the next refresh or logout.
/// </param>
public sealed record AuthResponse(string AccessToken, string RefreshToken, UserResponse User);

/// <param name="Error">Machine-readable — <c>"user_banned"</c> or <c>"user_locked"</c>.</param>
public sealed record AuthErrorResponse(string Error);

public sealed record ExternalProviderInfo(string Id, string Name);

public sealed record ExternalProvidersResponse(IReadOnlyList<ExternalProviderInfo> Providers);

public sealed record ExternalStartRequest(
    [property: Required] string Intent,
    [property: MaxLength(2000)] string? ReturnUrl = null,
    [property: MaxLength(200)] string? ExistingOwnerId = null);

/// <param name="BrowserNonce">Kept by the browser that started the flow and sent back to <c>/complete</c>.</param>
public sealed record ExternalStartResponse(string RedirectUrl, string BrowserNonce);

public sealed record ExternalCompleteRequest(
    [property: Required] string Code,
    [property: Required] string BrowserNonce,
    string? UserName = null);

/// <param name="Status"><c>signedIn</c>, <c>nameRequired</c> or <c>linked</c>; the other fields are set per status.</param>
public sealed record ExternalCompleteResponse(
    string Status,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AuthResponse? Auth = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReturnUrl = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Provider = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SuggestedUserName = null);

public sealed record ExternalLinkResponse(string Provider, string DisplayName, DateTimeOffset LinkedAt);

public sealed record ExternalLinksResponse(bool HasPassword, IReadOnlyList<ExternalLinkResponse> Links);

public sealed record SetPasswordRequest(
    [property: Required, MinLength(8), MaxLength(200)] string NewPassword,
    [property: MaxLength(200)] string? CurrentPassword = null);

public sealed record TwoFactorStatusResponse(bool Enabled, int RecoveryCodesLeft);

/// <param name="Password">The current password; required when the account has one.</param>
public sealed record TwoFactorSetupRequest([property: MaxLength(200)] string? Password = null);

/// <param name="Secret">The base32 secret, for typing into an authenticator app by hand.</param>
/// <param name="OtpauthUri">What the QR code encodes.</param>
public sealed record TwoFactorSetupResponse(string Secret, string OtpauthUri);

/// <param name="Code">An authenticator code, or (where allowed) a recovery code.</param>
public sealed record TwoFactorCodeRequest([property: Required, MaxLength(64)] string Code);

/// <param name="RefreshToken">
/// The caller's own refresh token: switching on revokes every other session of the account and keeps this one.
/// Without it all sessions are revoked.
/// </param>
public sealed record TwoFactorEnableRequest(
    [property: Required, MaxLength(64)] string Code,
    [property: MaxLength(200)] string? RefreshToken = null);

public sealed record TwoFactorRecoveryCodesResponse(IReadOnlyList<string> RecoveryCodes);

/// <summary>The answer of <c>POST /auth/login</c> when the account needs a code: <c>Status</c> is <c>twoFactorRequired</c>.</summary>
public sealed record TwoFactorRequiredResponse(string Status, string Challenge);

public sealed record TwoFactorLoginRequest(
    [property: Required, MaxLength(200)] string Challenge,
    [property: Required, MaxLength(64)] string Code);
