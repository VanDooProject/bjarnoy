using System.Diagnostics;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Api.Auth.ApiKeys;

/// <summary>
/// Authenticates a request that carries an API key (<c>Authorization: Bearer bjk_...</c> or <c>X-Api-Key: bjk_...</c>)
/// as the key's <em>owner</em>: the principal has the owner's id, name and (conditionally) role, so every existing
/// ownership filter and policy sees an ordinary user — what the key may actually reach is then narrowed by
/// <see cref="ApiKeyScopeMiddleware"/>.
/// </summary>
/// <remarks>
/// <para>
/// A presented but invalid key (unknown, wrong secret, revoked, expired, banned owner) fails authentication and also
/// leaves a marker on <see cref="HttpContext.Items"/>, because failing alone only leaves the request anonymous — which
/// is enough to refuse an <c>[Authorize]</c> endpoint but would let a revoked key keep reading anonymous ones. The
/// middleware turns the marker into a 401.
/// </para>
/// <para>
/// The <c>Admin</c> role is granted only when the owner <em>is</em> an admin <em>and</em> the key holds at least one
/// <c>admin.*</c> feature; a key owned by an admin but scoped to player features therefore cannot reach admin routes
/// even if a feature check were somehow skipped. A Locked owner authenticates normally — the existing
/// <see cref="ActiveUserEndpointFilter"/> already refuses their mutating actions.
/// </para>
/// </remarks>
public sealed class ApiKeyAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory loggerFactory,
    UrlEncoder encoder,
    GameDbContext dbContext,
    WorldDbContext worldDb,
    TimeProvider timeProvider)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, loggerFactory, encoder)
{
    public const string SchemeName = "ApiKey";

    public const string HeaderName = "X-Api-Key";

    /// <summary>Names the account of a multi-account key a request acts as; absent means the key owner.</summary>
    public const string ActAsHeaderName = "X-Act-As";

    /// <summary>Prefix of an <c>X-Act-As</c> value that names an account-less settlement by its jarl: <c>jarl:Jarl-aae5</c>.</summary>
    public const string AnonymousPrefix = "jarl:";

    /// <summary>How often a key's <see cref="ApiKeyEntity.LastUsedAt"/> is rewritten at most.</summary>
    private static readonly TimeSpan LastUsedGranularity = TimeSpan.FromMinutes(1);

    /// <summary>The raw API key the request presents, or null when it presents none (a JWT, or nothing).</summary>
    public static string? ExtractToken(HttpRequest request)
    {
        var header = request.Headers[HeaderName].ToString();
        if (!string.IsNullOrWhiteSpace(header))
        {
            return header.Trim();
        }

        var authorization = request.Headers.Authorization.ToString();
        const string bearer = "Bearer ";
        if (authorization.StartsWith(bearer, StringComparison.OrdinalIgnoreCase))
        {
            var token = authorization[bearer.Length..].Trim();
            if (token.StartsWith(ApiKeyToken.Prefix, StringComparison.Ordinal))
            {
                return token;
            }
        }

        return null;
    }

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var token = ExtractToken(Request);
        if (token is null)
        {
            return AuthenticateResult.NoResult();
        }

        if (!ApiKeyToken.TryParse(token, out var keyId, out var secret))
        {
            return Failed("Malformed API key.");
        }

        var cancellationToken = Context.RequestAborted;
        var key = await dbContext.ApiKeys
            .AsNoTracking()
            .Include(k => k.OwnerUser)
            .Include(k => k.Accounts).ThenInclude(a => a.User)
            .Include(k => k.AnonymousAccounts)
            .FirstOrDefaultAsync(k => k.KeyId == keyId, cancellationToken);

        // The same answer for "no such key" and "wrong secret": nothing to tell a prober apart.
        if (key is null || !ApiKeyToken.Verify(secret, key.SecretHash))
        {
            return Failed("Invalid API key.");
        }

        var now = timeProvider.GetUtcNow();
        switch (key.GetStatus(now))
        {
            case ApiKeyStatus.Revoked:
                return Failed("API key revoked.");
            case ApiKeyStatus.Expired:
                return Failed("API key expired.");
        }

        // Every request is evaluated as exactly one account: the owner, one of the key's extra accounts picked by name
        // with X-Act-As, or an account-less (anonymous) settlement picked with `X-Act-As: jarl:<label>`. Never a union.
        var owner = key.OwnerUser!;
        UserEntity? acting = null;
        ApiKeyAnonymousAccountEntity? anonymous = null;
        var requested = Request.Headers[ActAsHeaderName].ToString().Trim();
        if (requested.StartsWith(AnonymousPrefix, StringComparison.OrdinalIgnoreCase))
        {
            var label = requested[AnonymousPrefix.Length..].Trim();
            anonymous = key.AnonymousAccounts.FirstOrDefault(
                a => string.Equals(a.Label, label, StringComparison.OrdinalIgnoreCase));
        }
        else if (requested.Length > 0)
        {
            acting = (key.OwnerCanAct ? new[] { owner } : [])
                .Concat(key.Accounts.Select(a => a.User!))
                .FirstOrDefault(u => string.Equals(u.UserName, requested, StringComparison.OrdinalIgnoreCase));
        }
        else if (key.OwnerCanAct)
        {
            acting = owner;
        }
        else
        {
            anonymous = key.AnonymousAccounts.FirstOrDefault(a => a.IsPrimary) ?? key.AnonymousAccounts.FirstOrDefault();
        }

        if (acting is null && anonymous is null)
        {
            // Same answer for "no such account" and "not one of this key's accounts": nothing to enumerate.
            return AccountForbidden(key, requested, "Account not allowed for this API key.");
        }

        // An anonymous player who registered since is a real account now: the grant stops working (fail closed), an
        // admin adds the new account to the key instead of the key following the claim on its own.
        if (anonymous is not null
            && !await worldDb.Settlements.AnyAsync(
                s => s.OwnerId == anonymous.OwnerId && s.UserId == SystemUserIds.Abandoned, cancellationToken))
        {
            return AccountForbidden(key, requested, "The anonymous account was claimed or no longer exists.");
        }

        if (acting?.Status == UserStatus.Banned)
        {
            return Failed("API key account is banned.");
        }

        var actingName = acting?.UserName ?? anonymous!.Label;
        if (key.LastUsedAt is null || now - key.LastUsedAt.Value >= LastUsedGranularity)
        {
            await dbContext.ApiKeys
                .Where(k => k.Id == key.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(k => k.LastUsedAt, now), cancellationToken);
            Logger.LogInformation(
                "API key {ApiKeyName} ({ApiKeyId}) used as {ActingName} ({ActingUserId}).",
                key.Name, key.Id, actingName, acting?.Id.ToString() ?? "anonymous");
        }

        var hasAdminFeature = key.Features.Keys.Any(f => ApiKeyFeature.Find(f)?.Admin == true);
        var claims = new List<Claim>
        {
            new("unique_name", actingName),
            new(ApiKeyClaims.ApiKeyId, key.Id.ToString()),
            new(ApiKeyClaims.ApiKeyName, key.Name),
            new(ApiKeyClaims.ApiKeyExpires, key.ExpiresAt.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture)),
        };
        if (acting is not null)
        {
            claims.Add(new Claim(ClaimTypes.NameIdentifier, acting.Id.ToString()));
            claims.Add(new Claim("sub", acting.Id.ToString()));
            if (acting.Role == UserRole.Admin && hasAdminFeature)
            {
                claims.Add(new Claim(ClaimTypes.Role, nameof(UserRole.Admin)));
            }
        }
        else
        {
            // No id and no role: an anonymous identity owns nothing by user id and is never an admin, whatever the
            // key's owner is. Ownership of its settlements is proven by ApiKeyContext.ActingAnonymousOwnerId.
            claims.Add(new Claim(ApiKeyClaims.Anonymous, "true"));
        }

        Context.Items[ApiKeyContext.ItemKey] = new ApiKeyContext(
            key.Id,
            key.KeyId,
            key.Name,
            owner.Id,
            acting?.Id,
            key.Features,
            key.AllWorlds,
            key.WorldIds.ToHashSet(),
            key.RequestsPerMinute,
            anonymous?.OwnerId);

        Activity.Current?.SetTag("bjarnoy.api_key.id", key.Id.ToString());
        Activity.Current?.SetTag("bjarnoy.api_key.name", key.Name);
        Activity.Current?.SetTag("bjarnoy.api_key.acting_user_id", acting?.Id.ToString() ?? "anonymous");

        var identity = new ClaimsIdentity(claims, SchemeName);
        return AuthenticateResult.Success(
            new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName));
    }

    private AuthenticateResult AccountForbidden(ApiKeyEntity key, string requested, string reason)
    {
        Logger.LogWarning(
            "API key {ApiKeyName} ({ApiKeyId}) asked to act as {RequestedAccount}: {Reason}",
            key.Name, key.Id, requested, reason);
        Context.Items[ApiKeyContext.ForbiddenItemKey] = reason;
        return AuthenticateResult.Fail(reason);
    }

    private AuthenticateResult Failed(string reason)
    {
        Context.Items[ApiKeyContext.FailureItemKey] = reason;
        return AuthenticateResult.Fail(reason);
    }
}
