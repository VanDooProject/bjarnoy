using System.Security.Cryptography;
using System.Text;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;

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
    AuthenticationRequired,
    Forbidden,

    /// <summary>itch.io login of a known identity: the account's password or a TOTP code must confirm it (<see cref="ExternalCompleteResult.Methods"/>).</summary>
    SecondFactorRequired,

    /// <summary>Wrong password or code for the second factor; the completion code stays usable until its attempts are spent.</summary>
    InvalidSecondFactor,

    /// <summary>The account's failure limit is spent (shared with the two-factor login).</summary>
    TooManyAttempts,

    /// <summary>The account has neither a password nor two-factor, which an itch.io login or link needs.</summary>
    SecondFactorMissing,

    /// <summary>The password chosen for an itch.io signup is not acceptable.</summary>
    InvalidPassword,
}

public sealed record ExternalCompleteResult(
    ExternalCompleteOutcome Outcome,
    AuthResult? Auth = null,
    string? ReturnUrl = null,
    string? Provider = null,
    string? SuggestedUserName = null,
    IReadOnlyList<string>? Methods = null,
    bool PasswordRequired = false);

/// <param name="Code">The completion code, or null when <paramref name="Error"/> (<c>invalidState</c> / <c>providerError</c>) is set.</param>
public sealed record TokenExchangeResult(string? Code, string? Error);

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
    ExternalLoginUrls urls,
    TwoFactorService twoFactor,
    TimeProvider time)
{
    /// <summary>Wrong second-factor inputs one completion code survives; the next attempt finds it burned.</summary>
    public const int MaxSecondFactorFailures = 5;

    public const int PasswordMinLength = 8;

    public const int PasswordMaxLength = 200;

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

    /// <summary>How many of the oldest rows of each table one <see cref="StartAsync"/> looks at when pruning.</summary>
    private const int PruneBatchSize = 200;

    /// <param name="BrowserNonce">Given to the browser only; <c>/complete</c> must present it again.</param>
    public sealed record StartResult(Uri RedirectUrl, string BrowserNonce);

    public async Task<StartResult> StartAsync(
        IExternalLoginProvider provider, string intent, Guid? userId, string? returnUrl, string? existingOwnerId,
        CancellationToken ct)
    {
        var now = time.GetUtcNow();

        await PruneExpiredAsync(now, ct);

        var state = RandomToken();
        var verifier = RandomToken();
        var nonce = RandomToken();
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
            BrowserNonceHash = AuthService.HashToken(nonce),
            ExpiresAt = now + StateLifetime,
        });
        await db.SaveChangesAsync(ct);

        return new StartResult(provider.BuildAuthorizeUrl(state, challenge, urls.CallbackUri(provider.Id)), nonce);
    }

    /// <summary>
    /// Opportunistic cleanup so abandoned round trips don't pile up. Bounded: looks at the oldest
    /// <see cref="PruneBatchSize"/> rows per table only (ids are time-ordered UUIDv7 and the lifetime is fixed, so the
    /// oldest rows are the first to expire). The expiry is compared in memory because SQLite cannot compare a
    /// <see cref="DateTimeOffset"/> column in SQL; the delete itself is one set-based statement keyed on ids.
    /// </summary>
    private async Task PruneExpiredAsync(DateTimeOffset now, CancellationToken ct)
    {
        var states = await db.ExternalLoginStates.AsNoTracking()
            .OrderBy(s => s.Id).Take(PruneBatchSize).Select(s => new { s.Id, s.ExpiresAt }).ToListAsync(ct);
        var expiredStates = states.Where(s => s.ExpiresAt <= now).Select(s => s.Id).ToList();
        if (expiredStates.Count > 0)
        {
            await db.ExternalLoginStates.Where(s => expiredStates.Contains(s.Id)).ExecuteDeleteAsync(ct);
        }

        var codes = await db.ExternalLoginCodes.AsNoTracking()
            .OrderBy(c => c.Id).Take(PruneBatchSize).Select(c => new { c.Id, c.ExpiresAt }).ToListAsync(ct);
        var expiredCodes = codes.Where(c => c.ExpiresAt <= now).Select(c => c.Id).ToList();
        if (expiredCodes.Count > 0)
        {
            await db.ExternalLoginCodes.Where(c => expiredCodes.Contains(c.Id)).ExecuteDeleteAsync(ct);
        }
    }

    /// <summary>
    /// Handles the provider's redirect. Returns the path the browser goes to next (always a relative
    /// <c>/auth/external/done?...</c>).
    /// </summary>
    public async Task<string> HandleCallbackAsync(
        IExternalLoginProvider provider, IQueryCollection query, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var state = await ConsumeStateAsync(provider, query["state"].ToString(), now, ct);
        if (state is null)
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
            identity = await provider.ResolveAsync(query, state.CodeVerifier, urls.CallbackUri(provider.Id), ct);
        }
        catch (ExternalLoginCancelledException)
        {
            return Done("error", "cancelled");
        }
        catch (ExternalLoginProviderException)
        {
            return Done("error", "providerError");
        }

        return Done("code", await IssueCodeAsync(provider, identity, state, now, ct));
    }

    /// <summary>
    /// For providers whose access token reaches the browser instead of the callback (implicit flow): consumes the state
    /// like <see cref="HandleCallbackAsync"/>, verifies the token and issues the same completion code.
    /// </summary>
    public async Task<TokenExchangeResult> ExchangeTokenAsync(
        ITokenLoginProvider provider, string? accessToken, string? rawState, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var state = await ConsumeStateAsync(provider, rawState, now, ct);
        if (state is null)
        {
            return new TokenExchangeResult(null, "invalidState");
        }

        ExternalIdentity identity;
        try
        {
            identity = await provider.ResolveTokenAsync(accessToken ?? string.Empty, ct);
        }
        catch (ExternalLoginProviderException)
        {
            return new TokenExchangeResult(null, "providerError");
        }

        return new TokenExchangeResult(await IssueCodeAsync(provider, identity, state, now, ct), null);
    }

    /// <summary>Atomic single-use state lookup: null when unknown, for another provider, replayed or expired.</summary>
    private async Task<ExternalLoginStateEntity?> ConsumeStateAsync(
        IExternalLoginProvider provider, string? rawState, DateTimeOffset now, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(rawState))
        {
            return null;
        }

        var hash = AuthService.HashToken(rawState);
        var state = await db.ExternalLoginStates.FirstOrDefaultAsync(s => s.StateHash == hash, ct);
        if (state is null || state.Provider != provider.Id)
        {
            return null;
        }

        // Single use, whatever happens next. One conditional DELETE: of two parallel callbacks with the same state
        // only one removes the row, the other sees 0 rows and reports an invalid state.
        if (await db.ExternalLoginStates.Where(s => s.Id == state.Id).ExecuteDeleteAsync(ct) != 1)
        {
            return null;
        }

        return state.ExpiresAt <= now ? null : state;
    }

    private async Task<string> IssueCodeAsync(
        IExternalLoginProvider provider, ExternalIdentity identity, ExternalLoginStateEntity state, DateTimeOffset now,
        CancellationToken ct)
    {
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
            BrowserNonceHash = state.BrowserNonceHash,
            ExpiresAt = now + CodeLifetime,
        });
        await db.SaveChangesAsync(ct);
        return code;
    }

    /// <param name="callerUserId">The authenticated caller, if any; a link can only be completed by the account it was started for.</param>
    public async Task<ExternalCompleteResult> CompleteAsync(
        string rawCode, string? browserNonce, string? userName, string? password, string? totpCode, Guid? callerUserId,
        CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var hash = AuthService.HashToken(rawCode);
        var code = await db.ExternalLoginCodes.FirstOrDefaultAsync(c => c.CodeHash == hash, ct);
        if (code is null || code.ConsumedAt is not null || code.ExpiresAt <= now)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidCode);
        }

        // The browser that finishes the flow must be the one that started it; a mismatch leaves the code usable.
        if (string.IsNullOrEmpty(browserNonce) || !FixedTimeEquals(AuthService.HashToken(browserNonce), code.BrowserNonceHash))
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidCode);
        }

        if (code.Intent == ExternalLoginIntent.Link)
        {
            if (callerUserId is null)
            {
                return new ExternalCompleteResult(ExternalCompleteOutcome.AuthenticationRequired);
            }

            if (callerUserId != code.UserId)
            {
                return new ExternalCompleteResult(ExternalCompleteOutcome.Forbidden);
            }
        }

        var existing = await db.UserExternalLogins
            .Include(l => l.User)
            .FirstOrDefaultAsync(l => l.Provider == code.Provider && l.ProviderUserId == code.ProviderUserId, ct);

        try
        {
            return code.Intent == ExternalLoginIntent.Link
                ? await CompleteLinkAsync(code, existing, now, ct)
                : await CompleteLoginAsync(code, existing, userName, password, totpCode, now, ct);
        }
        catch (DbUpdateException ex) when (IsUniqueViolation(ex))
        {
            // A unique index lost a race: the same identity was claimed by a parallel completion, or the chosen name
            // was taken a moment after our check. EF rolled the failed save back to its savepoint, so nothing of this
            // attempt was written. Every other database error (lock timeouts, serialization failures, ...) is not
            // caught here and propagates, so ConcurrentWriteExecutor can retry what it can.
            db.ChangeTracker.Clear();
            return IsUserNameViolation(ex)
                ? new ExternalCompleteResult(ExternalCompleteOutcome.UserNameTaken)
                : new ExternalCompleteResult(ExternalCompleteOutcome.InvalidCode);
        }
    }

    /// <summary>PostgreSQL 23505, or SQLite's UNIQUE / PRIMARY KEY constraint codes (extended 2067 / 1555 under result code 19).</summary>
    private static bool IsUniqueViolation(Exception exception)
    {
        for (var ex = exception; ex is not null; ex = ex.InnerException)
        {
            switch (ex)
            {
                case PostgresException { SqlState: PostgresErrorCodes.UniqueViolation }:
                case SqliteException { SqliteErrorCode: 19, SqliteExtendedErrorCode: 2067 or 1555 }:
                    return true;
            }
        }

        return false;
    }

    private static bool IsUserNameViolation(Exception exception)
    {
        for (var ex = exception; ex is not null; ex = ex.InnerException)
        {
            switch (ex)
            {
                case PostgresException { ConstraintName: { } constraint } when constraint.Contains("NormalizedUserName", StringComparison.Ordinal):
                case SqliteException when ex.Message.Contains("users.NormalizedUserName", StringComparison.Ordinal):
                    return true;
            }
        }

        return false;
    }

    private static bool FixedTimeEquals(string a, string b) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));

    private async Task<ExternalCompleteResult> CompleteLinkAsync(
        ExternalLoginCodeEntity code, UserExternalLoginEntity? existing, DateTimeOffset now, CancellationToken ct)
    {
        var user = code.UserId is { } id ? await db.Users.FirstOrDefaultAsync(u => u.Id == id, ct) : null;

        // Not consumed: setting a password or two-factor up and completing again within the code's lifetime works.
        if (user is { Status: not UserStatus.Banned } && ExternalLoginRules.RequiresSecondFactor(code.Provider) && !HasSecondFactor(user))
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.SecondFactorMissing);
        }

        code.ConsumedAt = now;

        if (user is null || user.Status == UserStatus.Banned)
        {
            await db.SaveChangesAsync(ct);
            return new ExternalCompleteResult(ExternalCompleteOutcome.AccountDisabled);
        }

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
        ExternalLoginCodeEntity code, UserExternalLoginEntity? existing, string? userName, string? password, string? totpCode,
        DateTimeOffset now, CancellationToken ct)
    {
        var secondFactorProvider = ExternalLoginRules.RequiresSecondFactor(code.Provider);

        if (existing is { User: { } owner })
        {
            if (secondFactorProvider)
            {
                var refused = await CheckSecondFactorAsync(code, owner, password, totpCode, ct);
                if (refused is not null)
                {
                    return refused;
                }
            }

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
                ExternalCompleteOutcome.NameRequired,
                Provider: code.Provider,
                SuggestedUserName: Suggest(code.DisplayName),
                PasswordRequired: secondFactorProvider);
        }

        var trimmed = userName.Trim();
        if (trimmed.Length is < UserNameMinLength or > UserNameMaxLength)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidUserName);
        }

        // An itch.io account always has a password: it is the account's second factor for later itch.io logins.
        if (secondFactorProvider && password is not { Length: >= PasswordMinLength and <= PasswordMaxLength })
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidPassword);
        }

        var created = await authService.CreateAccountAsync(
            trimmed,
            secondFactorProvider ? password : null,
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

    private static bool HasSecondFactor(UserEntity user) => AuthService.HasPassword(user) || user.TotpEnabledAt is not null;

    /// <summary>
    /// Whether linking <paramref name="providerId"/> must be refused up front because the account has no second
    /// factor to keep it safe (the same check <c>/complete</c> makes, so the player is not sent to the provider first).
    /// </summary>
    public async Task<bool> SecondFactorMissingAsync(string providerId, Guid userId, CancellationToken ct)
    {
        if (!ExternalLoginRules.RequiresSecondFactor(providerId))
        {
            return false;
        }

        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, ct);
        return user is not null && !HasSecondFactor(user);
    }

    /// <summary>
    /// The second step of an itch.io login: the account's password or a TOTP code. Returns null when it passed, else the
    /// refusal. Runs before anything is modified: the checks save (their attempt reservations commit on their own),
    /// and must not run inside a transaction. Each wrong input costs the code one of <see cref="MaxSecondFactorFailures"/>
    /// attempts (reserved atomically, so parallel guesses cannot exceed it) and the account one of the shared per-account
    /// failures; refused-without-looking requests give the code's attempt back.
    /// </summary>
    private async Task<ExternalCompleteResult?> CheckSecondFactorAsync(
        ExternalLoginCodeEntity code, UserEntity owner, string? password, string? totpCode, CancellationToken ct)
    {
        List<string> methods = [];
        if (AuthService.HasPassword(owner))
        {
            methods.Add("password");
        }

        if (owner.TotpEnabledAt is not null)
        {
            methods.Add("totp");
        }

        if (methods.Count == 0)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.SecondFactorMissing);
        }

        if (string.IsNullOrEmpty(password) && string.IsNullOrEmpty(totpCode))
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.SecondFactorRequired, Provider: code.Provider, Methods: methods);
        }

        var reserved = await db.ExternalLoginCodes
            .Where(c => c.Id == code.Id && c.ConsumedAt == null && c.FailedAttempts < MaxSecondFactorFailures)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.FailedAttempts, c => c.FailedAttempts + 1), ct);
        if (reserved == 0)
        {
            return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidCode);
        }

        var outcome = !string.IsNullOrEmpty(totpCode)
            ? await twoFactor.VerifyCodeAsync(owner, totpCode, ct)
            : await twoFactor.VerifyPasswordAsync(owner, password!, ct);
        switch (outcome)
        {
            case TwoFactorOutcome.Success:
                return null;
            case TwoFactorOutcome.TooManyAttempts:
                await db.ExternalLoginCodes
                    .Where(c => c.Id == code.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(c => c.FailedAttempts, c => c.FailedAttempts - 1), ct);
                return new ExternalCompleteResult(ExternalCompleteOutcome.TooManyAttempts);
            default:
                return new ExternalCompleteResult(ExternalCompleteOutcome.InvalidSecondFactor);
        }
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
        // The "last login method" check and the delete must not interleave with another unlink of the same account:
        // two parallel unlinks would each see the other link and remove both. The first statement of the transaction
        // writes the user row (a no-op update), which serialises concurrent unlinks per account (a row lock on
        // PostgreSQL, the database write lock on SQLite); the reads below then see what the winner committed.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(s => s.SetProperty(u => u.UserName, u => u.UserName), ct) == 0)
        {
            return UnlinkOutcome.NotLinked;
        }

        var user = await db.Users.AsNoTracking().FirstAsync(u => u.Id == userId, ct);
        var links = await db.UserExternalLogins.AsNoTracking().Where(l => l.UserId == userId).ToListAsync(ct);
        var link = links.FirstOrDefault(l => string.Equals(l.Provider, provider, StringComparison.OrdinalIgnoreCase));
        if (link is null)
        {
            return UnlinkOutcome.NotLinked;
        }

        if (!AuthService.HasPassword(user) && links.Count == 1)
        {
            return UnlinkOutcome.LastLoginMethod;
        }

        await db.UserExternalLogins.Where(l => l.Id == link.Id).ExecuteDeleteAsync(ct);
        await transaction.CommitAsync(ct);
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
