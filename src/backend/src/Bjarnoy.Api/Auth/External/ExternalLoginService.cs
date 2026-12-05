using System.Security.Cryptography;
using System.Text;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.Auth.External;

public enum ExternalCompleteOutcome
{
    SignedIn,
    NameRequired,
    Linked,
    InvalidCode,
    InvalidUserName,
    UserNameTaken,
    IdentityLinkedElsewhere,
    ProviderAlreadyLinked,
    AccountDisabled,
}

public sealed record ExternalCompleteResult(
    ExternalCompleteOutcome Outcome,
    AuthResult? Auth = null,
    string? ReturnUrl = null,
    string? Provider = null,
    string? SuggestedUserName = null);

public enum UnlinkOutcome
{
    Success,
    NotLinked,
    LastLoginMethod,
}

/// <summary>
/// The provider-independent half of external login: single-use state and code rows, identity lookup, account
/// creation and linking. Providers only turn a callback into an <see cref="ExternalIdentity"/>.
/// </summary>
public sealed class ExternalLoginService(
    GameDbContext db,
    AuthService authService,
    IEnumerable<IExternalLoginProvider> providers,
    TimeProvider time)
{
    public static readonly TimeSpan StateLifetime = TimeSpan.FromMinutes(10);

    public static readonly TimeSpan CodeLifetime = TimeSpan.FromMinutes(10);

    public const int UserNameMinLength = 3;

    public const int UserNameMaxLength = 50;

    public IReadOnlyList<IExternalLoginProvider> ConfiguredProviders =>
        [.. providers.Where(p => p.IsConfigured)];

    public IExternalLoginProvider? FindConfigured(string id) =>
        providers.FirstOrDefault(p => p.IsConfigured && string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));

    /// <summary>Only a relative path ("/x", not "//x" or "/\x") is kept; anything else becomes "/".</summary>
    public static string SanitizeReturnUrl(string? returnUrl) =>
        !string.IsNullOrEmpty(returnUrl)
        && returnUrl.StartsWith('/')
        && !returnUrl.StartsWith("//", StringComparison.Ordinal)
        && !returnUrl.StartsWith("/\\", StringComparison.Ordinal)
        && !returnUrl.Any(char.IsControl)
            ? returnUrl
            : "/";

    public async Task<Uri> StartAsync(
        IExternalLoginProvider provider, string intent, Guid? userId, string? returnUrl, string? existingOwnerId,
        Uri redirectUri, CancellationToken ct)
    {
        var now = time.GetUtcNow();

        // Opportunistic cleanup, so abandoned round trips don't pile up.
        // Filtered in memory: SQLite cannot compare DateTimeOffset in SQL, and the tables only ever hold the last
        // ten minutes of round trips because of this very cleanup.
        db.ExternalLoginStates.RemoveRange((await db.ExternalLoginStates.ToListAsync(ct)).Where(s => s.ExpiresAt <= now));
        db.ExternalLoginCodes.RemoveRange((await db.ExternalLoginCodes.ToListAsync(ct)).Where(c => c.ExpiresAt <= now));

        var state = RandomToken();
        var verifier = RandomToken();
        var challenge = WebEncoders.Base64UrlEncode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

        db.ExternalLoginStates.Add(new ExternalLoginStateEntity
        {
            StateHash = AuthService.HashToken(state),
            Provider = provider.Id,
            Intent = intent,
            UserId = intent == ExternalLoginIntent.Link ? userId : null,
            ExistingOwnerId = string.IsNullOrWhiteSpace(existingOwnerId) ? null : existingOwnerId,
            ReturnUrl = SanitizeReturnUrl(returnUrl),
            CodeVerifier = verifier,
            ExpiresAt = now + StateLifetime,
        });
        await db.SaveChangesAsync(ct);

        return provider.BuildAuthorizeUrl(state, challenge, redirectUri);
    }

    /// <summary>
    /// Handles the provider's redirect. Returns the path the browser goes to next (always a relative
    /// <c>/auth/external/done?...</c>).
    /// </summary>
    public async Task<string> HandleCallbackAsync(
        IExternalLoginProvider provider, IQueryCollection query, Uri redirectUri, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var rawState = query["state"].ToString();

        ExternalLoginStateEntity? state = null;
        if (!string.IsNullOrEmpty(rawState))
        {
            var hash = AuthService.HashToken(rawState);
            state = await db.ExternalLoginStates.FirstOrDefaultAsync(s => s.StateHash == hash, ct);
        }

        if (state is null || state.Provider != provider.Id)
        {
            return Done("error", "invalidState");
        }

        // Single use, whatever happens next.
        db.ExternalLoginStates.Remove(state);
        await db.SaveChangesAsync(ct);

        if (state.ExpiresAt <= now)
        {
            return Done("error", "invalidState");
        }

        if (!string.IsNullOrEmpty(query["error"]))
        {
            return Done("error", query["error"] == "access_denied" ? "cancelled" : "providerError");
        }

        ExternalIdentity identity;
        try
        {
            identity = await provider.ResolveAsync(query, state.CodeVerifier, redirectUri, ct);
        }
        catch (ExternalLoginProviderException)
        {
            return Done("error", "providerError");
        }

        var code = RandomToken();
        db.ExternalLoginCodes.Add(new ExternalLoginCodeEntity
        {
            CodeHash = AuthService.HashToken(code),
            Provider = provider.Id,
            ProviderUserId = identity.ProviderUserId,
            DisplayName = identity.DisplayName,
            Intent = state.Intent,
            UserId = state.UserId,
            ExistingOwnerId = state.ExistingOwnerId,
            ReturnUrl = state.ReturnUrl,
            ExpiresAt = now + CodeLifetime,
        });
        await db.SaveChangesAsync(ct);

        return Done("code", code);
    }

    public async Task<ExternalCompleteResult> CompleteAsync(string rawCode, string? userName, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var hash = AuthService.HashToken(rawCode);
        var code = await db.ExternalLoginCodes.FirstOrDefaultAsync(c => c.CodeHash == hash, ct);
        if (code is null || code.ConsumedAt is not null || code.ExpiresAt <= now)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidCode);
        }

        var existing = await db.UserExternalLogins
            .Include(l => l.User)
            .FirstOrDefaultAsync(l => l.Provider == code.Provider && l.ProviderUserId == code.ProviderUserId, ct);

        return code.Intent == ExternalLoginIntent.Link
            ? await CompleteLinkAsync(code, existing, now, ct)
            : await CompleteLoginAsync(code, existing, userName, now, ct);
    }

    private async Task<ExternalCompleteResult> CompleteLinkAsync(
        ExternalLoginCodeEntity code, UserExternalLoginEntity? existing, DateTimeOffset now, CancellationToken ct)
    {
        var user = code.UserId is { } id ? await db.Users.FirstOrDefaultAsync(u => u.Id == id, ct) : null;
        if (user is null || user.Status == UserStatus.Banned)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.AccountDisabled);
        }

        code.ConsumedAt = now;

        if (existing is not null && existing.UserId != user.Id)
        {
            await db.SaveChangesAsync(ct);
            return new ExternalCompleteResult(ExternalCompleteOutcome.IdentityLinkedElsewhere);
        }

        if (existing is not null)
        {
            existing.DisplayName = code.DisplayName;
        }
        else
        {
            if (await db.UserExternalLogins.AnyAsync(l => l.UserId == user.Id && l.Provider == code.Provider, ct))
            {
                await db.SaveChangesAsync(ct);
                return new ExternalCompleteResult(ExternalCompleteOutcome.ProviderAlreadyLinked);
            }

            db.UserExternalLogins.Add(NewLink(user.Id, code, now));
        }

        await db.SaveChangesAsync(ct);
        return new ExternalCompleteResult(ExternalCompleteOutcome.Linked, ReturnUrl: code.ReturnUrl, Provider: code.Provider);
    }

    private async Task<ExternalCompleteResult> CompleteLoginAsync(
        ExternalLoginCodeEntity code, UserExternalLoginEntity? existing, string? userName, DateTimeOffset now, CancellationToken ct)
    {
        if (existing is { User: { } owner })
        {
            code.ConsumedAt = now;
            existing.DisplayName = code.DisplayName;
            var signedIn = await authService.SignInAsync(owner, ct);
            if (signedIn.Outcome != AuthOutcome.Success)
            {
                // SignInAsync saved nothing on refusal; persist the consumed code.
                await db.SaveChangesAsync(ct);
                return new ExternalCompleteResult(ExternalCompleteOutcome.AccountDisabled);
            }

            return new ExternalCompleteResult(ExternalCompleteOutcome.SignedIn, signedIn, code.ReturnUrl);
        }

        if (string.IsNullOrWhiteSpace(userName))
        {
            return new ExternalCompleteResult(
                ExternalCompleteOutcome.NameRequired, Provider: code.Provider, SuggestedUserName: Suggest(code.DisplayName));
        }

        var trimmed = userName.Trim();
        if (trimmed.Length is < UserNameMinLength or > UserNameMaxLength)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidUserName);
        }

        var created = await authService.CreateAccountAsync(
            trimmed,
            password: null,
            code.ExistingOwnerId,
            beforeSave: user =>
            {
                code.ConsumedAt = now;
                db.UserExternalLogins.Add(NewLink(user.Id, code, now));
            },
            ct);

        return created.Outcome == AuthOutcome.UserNameTaken
            ? new ExternalCompleteResult(ExternalCompleteOutcome.UserNameTaken)
            : new ExternalCompleteResult(ExternalCompleteOutcome.SignedIn, created, code.ReturnUrl);
    }

    public async Task<(bool HasPassword, IReadOnlyList<UserExternalLoginEntity> Links)?> GetLinksAsync(Guid userId, CancellationToken ct)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        if (user is null)
        {
            return null;
        }

        var links = await db.UserExternalLogins.Where(l => l.UserId == userId).ToListAsync(ct);
        return (AuthService.HasPassword(user), [.. links.OrderBy(l => l.LinkedAt)]);
    }

    public async Task<UnlinkOutcome> UnlinkAsync(Guid userId, string provider, CancellationToken ct)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        var links = await db.UserExternalLogins.Where(l => l.UserId == userId).ToListAsync(ct);
        var link = links.FirstOrDefault(l => string.Equals(l.Provider, provider, StringComparison.OrdinalIgnoreCase));
        if (user is null || link is null)
        {
            return UnlinkOutcome.NotLinked;
        }

        if (!AuthService.HasPassword(user) && links.Count == 1)
        {
            return UnlinkOutcome.LastLoginMethod;
        }

        db.UserExternalLogins.Remove(link);
        await db.SaveChangesAsync(ct);
        return UnlinkOutcome.Success;
    }

    private static UserExternalLoginEntity NewLink(Guid userId, ExternalLoginCodeEntity code, DateTimeOffset now) => new()
    {
        UserId = userId,
        Provider = code.Provider,
        ProviderUserId = code.ProviderUserId,
        DisplayName = code.DisplayName,
        LinkedAt = now,
    };

    private static string Suggest(string displayName)
    {
        var trimmed = displayName.Trim();
        if (trimmed.Length > UserNameMaxLength)
        {
            trimmed = trimmed[..UserNameMaxLength].TrimEnd();
        }

        return trimmed.Length < UserNameMinLength ? string.Empty : trimmed;
    }

    private static string Done(string key, string value) =>
        $"/auth/external/done?{key}={Uri.EscapeDataString(value)}";

    private static string RandomToken() => WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
}
