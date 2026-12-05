namespace Bjarnoy.Infrastructure.Entities;

public static class ExternalLoginIntent
{
    public const string Login = "login";
    public const string Link = "link";
}

/// <summary>
/// An identity at an external provider (Discord, ...) tied to an account. Unique per
/// (<see cref="Provider"/>, <see cref="ProviderUserId"/>) and per (<see cref="UserId"/>, <see cref="Provider"/>).
/// </summary>
public class UserExternalLoginEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    public required string Provider { get; set; }

    public required string ProviderUserId { get; set; }

    public required string DisplayName { get; set; }

    public DateTimeOffset LinkedAt { get; set; }
}

/// <summary>One pending provider round trip (start → callback). Single use, short lived.</summary>
public class ExternalLoginStateEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    /// <summary><see cref="Services.AuthService.HashToken"/> of the raw state sent to the provider.</summary>
    public required string StateHash { get; set; }

    public required string Provider { get; set; }

    /// <summary><see cref="ExternalLoginIntent"/>.</summary>
    public required string Intent { get; set; }

    /// <summary>The logged-in account a link is for; null for a login.</summary>
    public Guid? UserId { get; set; }

    public string? ExistingOwnerId { get; set; }

    public required string ReturnUrl { get; set; }

    public required string CodeVerifier { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }
}

/// <summary>
/// A verified provider identity waiting to be exchanged by <c>POST /auth/external/complete</c>. Single use;
/// outlives the callback long enough for a new player to type a jarl name.
/// </summary>
public class ExternalLoginCodeEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public required string CodeHash { get; set; }

    public required string Provider { get; set; }

    public required string ProviderUserId { get; set; }

    public required string DisplayName { get; set; }

    public required string Intent { get; set; }

    public Guid? UserId { get; set; }

    public string? ExistingOwnerId { get; set; }

    public required string ReturnUrl { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset? ConsumedAt { get; set; }
}
