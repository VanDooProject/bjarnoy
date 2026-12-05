namespace Bjarnoy.Infrastructure.Entities;

/// <summary>One of an account's recovery codes. Stored hashed, single use.</summary>
public class UserRecoveryCodeEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    /// <summary><see cref="Services.AuthService.HashToken"/> of the normalized code.</summary>
    public required string CodeHash { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>Set with a conditional update, so of two parallel uses of one code only one wins.</summary>
    public DateTimeOffset? UsedAt { get; set; }
}

/// <summary>
/// The second step of a password login for an account with two-factor on: handed out after the password checked out,
/// exchanged for a session together with a code. Single use, short lived, burned after too many wrong codes.
/// </summary>
public class TwoFactorChallengeEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    /// <summary><see cref="Services.AuthService.HashToken"/> of the raw challenge.</summary>
    public required string ChallengeHash { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public int FailedAttempts { get; set; }

    /// <summary>Set with a conditional update, so of two parallel completions only one wins.</summary>
    public DateTimeOffset? ConsumedAt { get; set; }
}

/// <summary>A wrong two-factor code, kept to cap wrong guesses per account in a time window.</summary>
public class TwoFactorFailureEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid UserId { get; set; }

    /// <summary>
    /// Unix seconds, not a <see cref="DateTimeOffset"/>: the window is compared in SQL, which SQLite cannot do on a
    /// DateTimeOffset column.
    /// </summary>
    public long AtUnixSeconds { get; set; }
}
