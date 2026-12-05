using System.Security.Cryptography;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Bjarnoy.Infrastructure.Services;

public enum TwoFactorOutcome
{
    Success,
    NotFound,

    /// <summary>Two-factor is not on, so there is nothing to verify, disable or regenerate.</summary>
    NotEnabled,

    /// <summary>Two-factor is already on; setup would replace a secret in use.</summary>
    AlreadyEnabled,

    /// <summary>Enable without a pending secret from setup.</summary>
    SetupRequired,

    InvalidPassword,
    InvalidCode,

    /// <summary>Too many wrong codes for this account in the last <see cref="TwoFactorService.FailureWindow"/>.</summary>
    TooManyAttempts,

    /// <summary>
    /// Switching two-factor off would leave an account with an itch.io login linked without any second factor (it has
    /// no password); see <see cref="ExternalLoginRules"/>.
    /// </summary>
    LastSecondFactor,
}

public enum TwoFactorLoginOutcome
{
    Success,

    /// <summary>Unknown, expired, used or burned challenge.</summary>
    InvalidChallenge,

    InvalidCode,
    TooManyAttempts,
    Banned,
}

public sealed record TwoFactorStatus(bool Enabled, int RecoveryCodesLeft);

public sealed record TwoFactorSetup(string Secret, string OtpauthUri);

/// <param name="Auth">Set on <see cref="TwoFactorLoginOutcome.Success"/>.</param>
public sealed record TwoFactorLoginResult(TwoFactorLoginOutcome Outcome, AuthResult? Auth);

/// <summary>
/// TOTP two-factor authentication: setup, enabling, disabling, recovery codes, the second step of a password login
/// and the admin reset. <see cref="VerifyCodeAsync"/> is the one code check, reusable by any flow that needs it.
/// </summary>
public sealed class TwoFactorService(
    GameDbContext dbContext,
    TimeProvider timeProvider,
    IDataProtectionProvider dataProtection,
    AuthService authService,
    ILogger<TwoFactorService> logger)
{
    public const string Issuer = "Bjarnøy";
    public const int RecoveryCodeCount = 10;
    public const int MaxChallengeFailures = 5;
    public const int MaxFailuresPerWindow = 10;

    public static readonly TimeSpan ChallengeLifetime = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan FailureWindow = TimeSpan.FromMinutes(15);

    private const string RecoveryAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    private const int RecoveryCodeLength = 10;
    private const int PruneBatchSize = 200;

    private readonly GameDbContext _dbContext = dbContext;
    private readonly TimeProvider _timeProvider = timeProvider;
    private readonly IDataProtector _protector = dataProtection.CreateProtector("Bjarnoy.Totp.Secret.v1");
    private readonly AuthService _authService = authService;
    private readonly ILogger<TwoFactorService> _logger = logger;

    public async Task<TwoFactorStatus?> GetStatusAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var user = await FindUserAsync(userId, cancellationToken);
        if (user is null)
        {
            return null;
        }

        var enabled = user.TotpEnabledAt is not null;
        var left = enabled
            ? await _dbContext.UserRecoveryCodes.CountAsync(c => c.UserId == userId && c.UsedAt == null, cancellationToken)
            : 0;
        return new TwoFactorStatus(enabled, left);
    }

    /// <summary>
    /// Starts setup: stores a fresh pending secret (replacing an earlier pending one) and returns it for the
    /// authenticator app. Two-factor stays off until <see cref="EnableAsync"/>. The current password is required when
    /// the account has one.
    /// </summary>
    public async Task<(TwoFactorOutcome Outcome, TwoFactorSetup? Setup)> SetupAsync(
        Guid userId, string? password, CancellationToken cancellationToken = default)
    {
        var user = await FindUserAsync(userId, cancellationToken);
        if (user is null)
        {
            return (TwoFactorOutcome.NotFound, null);
        }

        if (user.TotpEnabledAt is not null)
        {
            return (TwoFactorOutcome.AlreadyEnabled, null);
        }

        if (AuthService.HasPassword(user) && !_authService.VerifyPassword(user, password ?? string.Empty))
        {
            return (TwoFactorOutcome.InvalidPassword, null);
        }

        var secret = Totp.ToBase32(Totp.GenerateSecret());
        var cipher = _protector.Protect(secret);

        // Conditional write: a setup racing an enable must not replace the secret of an account that just switched on.
        var stored = await _dbContext.Users
            .Where(u => u.Id == userId && u.TotpEnabledAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(u => u.TotpSecretEncrypted, cipher).SetProperty(u => u.TotpLastUsedStep, (long?)null),
                cancellationToken);
        if (stored == 0)
        {
            return (TwoFactorOutcome.AlreadyEnabled, null);
        }

        return (TwoFactorOutcome.Success, new TwoFactorSetup(secret, Totp.OtpauthUri(Issuer, user.UserName, secret)));
    }

    /// <summary>Confirms the pending secret with a code from the app, switches two-factor on and returns the recovery codes.</summary>
    /// <param name="keepRefreshToken">
    /// The raw refresh token of the caller's own session. Every other session of the account is revoked, so a session
    /// an attacker opened earlier does not outlive the switch-on. Without it all sessions are revoked.
    /// </param>
    public async Task<(TwoFactorOutcome Outcome, IReadOnlyList<string>? RecoveryCodes)> EnableAsync(
        Guid userId, string code, string? keepRefreshToken = null, CancellationToken cancellationToken = default)
    {
        var user = await FindUserAsync(userId, cancellationToken);
        if (user is null)
        {
            return (TwoFactorOutcome.NotFound, null);
        }

        if (user.TotpEnabledAt is not null)
        {
            return (TwoFactorOutcome.AlreadyEnabled, null);
        }

        if (user.TotpSecretEncrypted is null)
        {
            return (TwoFactorOutcome.SetupRequired, null);
        }

        var outcome = await CheckCodeAsync(user, code, cancellationToken);
        if (outcome != TwoFactorOutcome.Success)
        {
            return (outcome, null);
        }

        var now = _timeProvider.GetUtcNow();
        var cipher = user.TotpSecretEncrypted;
        var keepHash = string.IsNullOrEmpty(keepRefreshToken) ? null : AuthService.HashToken(keepRefreshToken);

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

        // Conditional on the secret that was just proven: a setup that replaced it in between makes this a no-op.
        var enabled = await _dbContext.Users
            .Where(u => u.Id == userId && u.TotpEnabledAt == null && u.TotpSecretEncrypted == cipher)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.TotpEnabledAt, now), cancellationToken);
        if (enabled == 0)
        {
            return (TwoFactorOutcome.SetupRequired, null);
        }

        await _dbContext.RefreshTokens
            .Where(t => t.UserId == userId && t.RevokedAt == null && t.TokenHash != keepHash)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now), cancellationToken);
        var codes = await ReplaceRecoveryCodesAsync(userId, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (TwoFactorOutcome.Success, codes);
    }

    /// <summary>Switches two-factor off after a valid code (an authenticator code or an unused recovery code).</summary>
    public async Task<TwoFactorOutcome> DisableAsync(Guid userId, string code, CancellationToken cancellationToken = default)
    {
        var user = await FindUserAsync(userId, cancellationToken);

        // Before the code check, so a refusal does not spend a recovery code.
        if (user is { TotpEnabledAt: not null }
            && !AuthService.HasPassword(user)
            && await _dbContext.UserExternalLogins.AnyAsync(
                l => l.UserId == userId && ExternalLoginRules.SecondFactorProviders.Contains(l.Provider), cancellationToken))
        {
            return TwoFactorOutcome.LastSecondFactor;
        }

        var outcome = await VerifyCodeAsync(user, code, cancellationToken);
        if (outcome != TwoFactorOutcome.Success)
        {
            return outcome;
        }

        await ClearAsync(userId, revokeSessions: false, cancellationToken);
        return TwoFactorOutcome.Success;
    }

    /// <summary>Replaces all recovery codes with ten new ones after a valid code; the old ones stop working.</summary>
    public async Task<(TwoFactorOutcome Outcome, IReadOnlyList<string>? RecoveryCodes)> RegenerateRecoveryCodesAsync(
        Guid userId, string code, CancellationToken cancellationToken = default)
    {
        var user = await FindUserAsync(userId, cancellationToken);
        var outcome = await VerifyCodeAsync(user, code, cancellationToken);
        if (outcome != TwoFactorOutcome.Success)
        {
            return (outcome, null);
        }

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        var codes = await ReplaceRecoveryCodesAsync(userId, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (TwoFactorOutcome.Success, codes);
    }

    /// <summary>
    /// The reusable check for an account with two-factor on: <paramref name="code"/> is a current authenticator code
    /// or an unused recovery code (spent by this call). Wrong codes are counted against the account's limit.
    /// </summary>
    /// <remarks>
    /// Do not call this inside your own database transaction: the limit works by committing a reservation row before
    /// counting, which a surrounding transaction would hold back (parallel guesses would then all count themselves
    /// within the limit), so it throws when one is open. A unit of work that has not saved yet (an endpoint under
    /// <c>WithConcurrencyRetry</c>) is fine: the reservation commits on its own. Pass a tracked <paramref name="user"/>:
    /// an accepted step is written to it.
    /// </remarks>
    public async Task<TwoFactorOutcome> VerifyCodeAsync(
        UserEntity? user, string code, CancellationToken cancellationToken = default)
    {
        if (user is null)
        {
            return TwoFactorOutcome.NotFound;
        }

        if (user.TotpEnabledAt is null)
        {
            return TwoFactorOutcome.NotEnabled;
        }

        return await CheckCodeAsync(user, code, cancellationToken);
    }

    /// <summary>
    /// The password counterpart of <see cref="VerifyCodeAsync"/> for flows that ask for either: the same per-account
    /// limit (wrong passwords and wrong codes count together), the same rules for the transaction and the tracked user.
    /// </summary>
    public async Task<TwoFactorOutcome> VerifyPasswordAsync(
        UserEntity? user, string password, CancellationToken cancellationToken = default)
    {
        if (user is null)
        {
            return TwoFactorOutcome.NotFound;
        }

        var reservation = await ReserveAttemptAsync(user, cancellationToken);
        if (reservation is null)
        {
            return TwoFactorOutcome.TooManyAttempts;
        }

        if (_authService.VerifyPassword(user, password))
        {
            await ReleaseAsync(reservation, cancellationToken);
            return TwoFactorOutcome.Success;
        }

        return TwoFactorOutcome.InvalidPassword;
    }

    /// <summary>Hands out the challenge for a password login that still needs its code. Returns the raw challenge.</summary>
    public async Task<string> CreateChallengeAsync(UserEntity user, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(user);

        var now = _timeProvider.GetUtcNow();

        // Housekeeping: nothing else removes spent challenges and old failures.
        var cutoff = now - FailureWindow;
        var challenges = await _dbContext.TwoFactorChallenges
            .OrderBy(c => c.Id).Take(PruneBatchSize).Select(c => new { c.Id, c.ExpiresAt }).ToListAsync(cancellationToken);
        var spent = challenges.Where(c => c.ExpiresAt < cutoff).Select(c => c.Id).ToList();
        if (spent.Count > 0)
        {
            await _dbContext.TwoFactorChallenges.Where(c => spent.Contains(c.Id)).ExecuteDeleteAsync(cancellationToken);
        }

        var cutoffSeconds = cutoff.ToUnixTimeSeconds();
        await _dbContext.TwoFactorFailures
            .Where(f => f.AtUnixSeconds < cutoffSeconds)
            .ExecuteDeleteAsync(cancellationToken);

        var raw = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        _dbContext.TwoFactorChallenges.Add(new TwoFactorChallengeEntity
        {
            UserId = user.Id,
            ChallengeHash = AuthService.HashToken(raw),
            CreatedAt = now,
            ExpiresAt = now + ChallengeLifetime,
        });
        await _dbContext.SaveChangesAsync(cancellationToken);
        return raw;
    }

    /// <summary>Exchanges a challenge and a code for a session. A wrong code counts against the challenge and the account.</summary>
    public async Task<TwoFactorLoginResult> CompleteLoginAsync(
        string challenge, string code, CancellationToken cancellationToken = default)
    {
        var hash = AuthService.HashToken(challenge);
        var now = _timeProvider.GetUtcNow();

        var stored = await _dbContext.TwoFactorChallenges
            .Include(c => c.User)
            .FirstOrDefaultAsync(c => c.ChallengeHash == hash, cancellationToken);

        if (stored?.User is null
            || stored.ConsumedAt is not null
            || stored.ExpiresAt <= now
            || stored.FailedAttempts >= MaxChallengeFailures
            || stored.User.TotpEnabledAt is null)
        {
            return new TwoFactorLoginResult(TwoFactorLoginOutcome.InvalidChallenge, null);
        }

        // Reserve one of the challenge's attempts before looking at the code. The reservation is one conditional
        // UPDATE, so parallel guesses cannot all pass a check-then-increment: at most MaxChallengeFailures get through.
        var reserved = await _dbContext.TwoFactorChallenges
            .Where(c => c.Id == stored.Id && c.ConsumedAt == null && c.FailedAttempts < MaxChallengeFailures)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.FailedAttempts, c => c.FailedAttempts + 1), cancellationToken);
        if (reserved == 0)
        {
            return new TwoFactorLoginResult(TwoFactorLoginOutcome.InvalidChallenge, null);
        }

        var outcome = await CheckCodeAsync(stored.User, code, cancellationToken);
        if (outcome == TwoFactorOutcome.TooManyAttempts)
        {
            // Refused without looking at the code: not a wrong guess, so the challenge keeps its attempt.
            await _dbContext.TwoFactorChallenges
                .Where(c => c.Id == stored.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.FailedAttempts, c => c.FailedAttempts - 1), cancellationToken);
            return new TwoFactorLoginResult(TwoFactorLoginOutcome.TooManyAttempts, null);
        }

        if (outcome != TwoFactorOutcome.Success)
        {
            return new TwoFactorLoginResult(TwoFactorLoginOutcome.InvalidCode, null);
        }

        var claimed = await _dbContext.TwoFactorChallenges
            .Where(c => c.Id == stored.Id && c.ConsumedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.ConsumedAt, now), cancellationToken);
        if (claimed == 0)
        {
            return new TwoFactorLoginResult(TwoFactorLoginOutcome.InvalidChallenge, null);
        }

        var auth = await _authService.SignInAsync(stored.User, cancellationToken);
        return auth.Outcome == AuthOutcome.Banned
            ? new TwoFactorLoginResult(TwoFactorLoginOutcome.Banned, null)
            : new TwoFactorLoginResult(TwoFactorLoginOutcome.Success, auth);
    }

    /// <summary>Admin reset: turns two-factor off without a code and drops its secret, recovery codes and challenges.</summary>
    public async Task<bool> ResetAsync(Guid userId, Guid adminId, CancellationToken cancellationToken = default)
    {
        var user = await _dbContext.Users.FirstOrDefaultAsync(u => u.Id == userId && !u.IsSystem, cancellationToken);
        if (user is null)
        {
            return false;
        }

        await ClearAsync(userId, revokeSessions: true, cancellationToken);
        _logger.LogInformation("Admin {AdminId} reset two-factor authentication of user {UserId}.", adminId, userId);
        return true;
    }

    private Task<UserEntity?> FindUserAsync(Guid userId, CancellationToken cancellationToken) =>
        _dbContext.Users.FirstOrDefaultAsync(u => u.Id == userId && !u.IsSystem, cancellationToken);

    /// <summary>Drops secret, step, recovery codes, challenges and failures in one transaction; optionally every session too.</summary>
    private async Task ClearAsync(Guid userId, bool revokeSessions, CancellationToken cancellationToken)
    {
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

        await _dbContext.Users
            .Where(u => u.Id == userId)
            .ExecuteUpdateAsync(
                s => s.SetProperty(u => u.TotpSecretEncrypted, (string?)null)
                    .SetProperty(u => u.TotpEnabledAt, (DateTimeOffset?)null)
                    .SetProperty(u => u.TotpLastUsedStep, (long?)null),
                cancellationToken);
        await _dbContext.UserRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        await _dbContext.TwoFactorChallenges.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        await _dbContext.TwoFactorFailures.Where(f => f.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        if (revokeSessions)
        {
            var now = _timeProvider.GetUtcNow();
            await _dbContext.RefreshTokens
                .Where(t => t.UserId == userId && t.RevokedAt == null)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now), cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>
    /// The code check itself. Six digits are an authenticator code (±1 step, a step is accepted once); anything else is
    /// tried as a recovery code. Needs a stored secret but not an enabled account, so setup can confirm its pending one.
    /// </summary>
    private async Task<TwoFactorOutcome> CheckCodeAsync(UserEntity user, string code, CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();

        var reservation = await ReserveAttemptAsync(user, cancellationToken);
        if (reservation is null)
        {
            return TwoFactorOutcome.TooManyAttempts;
        }

        var normalized = NormalizeCode(code);
        var accepted = IsAuthenticatorCode(normalized)
            ? await TryAcceptAuthenticatorCodeAsync(user, normalized, now, cancellationToken)
            : await TryAcceptRecoveryCodeAsync(user, normalized, now, cancellationToken);

        if (accepted)
        {
            await ReleaseAsync(reservation, cancellationToken);
            return TwoFactorOutcome.Success;
        }

        return TwoFactorOutcome.InvalidCode;
    }

    /// <summary>
    /// Reserves one of the account's <see cref="MaxFailuresPerWindow"/> attempts and returns the reservation, or null
    /// when the limit is spent (the reservation is then already given back). Reserve first, then count: the insert
    /// commits before the count runs, so of any number of parallel requests only the first
    /// <see cref="MaxFailuresPerWindow"/> can see a count within the limit. A right code or password (or a refused
    /// request) gives its reservation back, so only wrong guesses stay on the account. The insert commits on its own, also
    /// inside a unit of work (<see cref="GameDbContext.SaveChangesCommittedAsync"/>); with a transaction already open it throws.
    /// </summary>
    private async Task<TwoFactorFailureEntity?> ReserveAttemptAsync(UserEntity user, CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();
        var since = (now - FailureWindow).ToUnixTimeSeconds();

        var reservation = new TwoFactorFailureEntity { UserId = user.Id, AtUnixSeconds = now.ToUnixTimeSeconds() };
        _dbContext.TwoFactorFailures.Add(reservation);
        await _dbContext.SaveChangesCommittedAsync(cancellationToken);

        var attempts = await _dbContext.TwoFactorFailures
            .CountAsync(f => f.UserId == user.Id && f.AtUnixSeconds > since, cancellationToken);
        if (attempts > MaxFailuresPerWindow)
        {
            await ReleaseAsync(reservation, cancellationToken);
            return null;
        }

        return reservation;
    }

    private async Task ReleaseAsync(TwoFactorFailureEntity reservation, CancellationToken cancellationToken)
    {
        await _dbContext.TwoFactorFailures.Where(f => f.Id == reservation.Id).ExecuteDeleteAsync(cancellationToken);
        _dbContext.Entry(reservation).State = EntityState.Detached;
    }

    private async Task<bool> TryAcceptAuthenticatorCodeAsync(
        UserEntity user, string code, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (user.TotpSecretEncrypted is null)
        {
            return false;
        }

        byte[] secret;
        try
        {
            secret = Totp.FromBase32(_protector.Unprotect(user.TotpSecretEncrypted));
        }
        catch (Exception ex) when (ex is CryptographicException or FormatException)
        {
            _logger.LogError(ex, "The two-factor secret of user {UserId} cannot be decrypted.", user.Id);
            return false;
        }

        if (Totp.FindStep(secret, code, Totp.StepAt(now)) is not { } step)
        {
            return false;
        }

        // Conditional write: a step is accepted once, even for two requests racing with the same code.
        var updated = await _dbContext.Users
            .Where(u => u.Id == user.Id && (u.TotpLastUsedStep == null || u.TotpLastUsedStep < step))
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.TotpLastUsedStep, step), cancellationToken);
        if (updated == 0)
        {
            return false;
        }

        // The row is already written. Tell the tracker so a later SaveChanges of this entity does not write its older
        // snapshot over a newer step that a parallel request stored in the meantime.
        var entry = _dbContext.Entry(user).Property(u => u.TotpLastUsedStep);
        entry.CurrentValue = step;
        entry.OriginalValue = step;
        entry.IsModified = false;
        return true;
    }

    private async Task<bool> TryAcceptRecoveryCodeAsync(
        UserEntity user, string code, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (code.Length != RecoveryCodeLength)
        {
            return false;
        }

        var hash = AuthService.HashToken(code);
        var used = await _dbContext.UserRecoveryCodes
            .Where(c => c.UserId == user.Id && c.CodeHash == hash && c.UsedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.UsedAt, now), cancellationToken);
        return used == 1;
    }

    /// <summary>Drops the old codes, adds <see cref="RecoveryCodeCount"/> new ones (saved here, inside the caller's transaction) and returns them for display.</summary>
    private async Task<List<string>> ReplaceRecoveryCodesAsync(Guid userId, CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();
        await _dbContext.UserRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);

        var shown = new List<string>(RecoveryCodeCount);
        for (var i = 0; i < RecoveryCodeCount; i++)
        {
            var raw = new string(RandomNumberGenerator.GetItems<char>(RecoveryAlphabet, RecoveryCodeLength));
            _dbContext.UserRecoveryCodes.Add(new UserRecoveryCodeEntity
            {
                UserId = userId,
                CodeHash = AuthService.HashToken(raw),
                CreatedAt = now,
            });
            shown.Add($"{raw[..5]}-{raw[5..]}");
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        return shown;
    }

    /// <summary>Strips the spaces and dashes people type or paste into codes and upper-cases them.</summary>
    private static string NormalizeCode(string? code) =>
        new((code ?? string.Empty).Where(c => !char.IsWhiteSpace(c) && c != '-').Select(char.ToUpperInvariant).ToArray());

    private static bool IsAuthenticatorCode(string normalized) =>
        normalized.Length == Totp.Digits && normalized.All(char.IsAsciiDigit);
}
