namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// Provider facts the account rules depend on. itch.io's access token cannot be bound to our app (its API returns no
/// client id), so anyone's itch token proves only "this is some itch account", never "this was issued to us": an itch
/// login of a known identity therefore needs a second factor (the account's password or a TOTP code), and an account
/// with itch linked must always keep one.
/// </summary>
public static class ExternalLoginRules
{
    public const string ItchProviderId = "itch";

    /// <summary>The providers above; a list so a database query can use it.</summary>
    public static readonly IReadOnlyList<string> SecondFactorProviders = [ItchProviderId];

    public static bool RequiresSecondFactor(string provider) =>
        SecondFactorProviders.Contains(provider, StringComparer.OrdinalIgnoreCase);
}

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

    /// <summary>
    /// Hash of the random nonce handed to the browser that started the flow (and kept by it). Whoever completes the
    /// flow must present the same nonce, so a callback approved in another browser cannot be completed by the attacker.
    /// </summary>
    public required string BrowserNonceHash { get; set; }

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

    /// <summary>Carried over from <see cref="ExternalLoginStateEntity.BrowserNonceHash"/>.</summary>
    public required string BrowserNonceHash { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    /// <summary>A concurrency token: of two parallel completions only one can set it, the other fails its UPDATE.</summary>
    public DateTimeOffset? ConsumedAt { get; set; }

    /// <summary>Wrong second-factor inputs spent on this code; at <c>MaxSecondFactorFailures</c> the code is burned.</summary>
    public int FailedAttempts { get; set; }
}
