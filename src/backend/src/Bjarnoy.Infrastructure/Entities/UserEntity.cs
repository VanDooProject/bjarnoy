namespace Bjarnoy.Infrastructure.Entities;

public enum UserRole
{
    Player = 0,
    Admin = 1,
}

/// <summary>
/// A user's standing. <see cref="Locked"/> may still log in but is refused any
/// mutating game action; <see cref="Banned"/> is refused login outright.
/// </summary>
public enum UserStatus
{
    Active = 0,
    Locked = 1,
    Banned = 2,
}

/// <summary>
/// A player account: the auth foundation this repo did not have before — see
/// <c>docs/tech/backend.md</c>, "Not in here yet".
/// </summary>
/// <remarks>
/// Before this, a settlement's owner was just a client-generated localStorage
/// id (<see cref="SettlementEntity.OwnerId"/>). <see cref="SettlementEntity.UserId"/>
/// is the real, relational ownership column this account gets: one user can
/// own several settlements (<see cref="Settlements"/>), and registering with
/// the local id already on the client claims whatever settlements it founded
/// — see <c>AuthService.RegisterAsync</c>. The old string columns stay as-is
/// for settlements nobody has claimed yet.
/// </remarks>
public class UserEntity
{
    /// <summary>UUIDv7, so primary keys are time-ordered and index well.</summary>
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public required string UserName { get; set; }

    /// <summary>
    /// <see cref="UserName"/> lower-cased, for a case-insensitive unique index —
    /// PostgreSQL has no case-insensitive collation by default, so uniqueness is
    /// enforced on this column instead.
    /// </summary>
    public required string NormalizedUserName { get; set; }

    /// <summary>
    /// PBKDF2 hash from <see cref="Microsoft.AspNetCore.Identity.PasswordHasher{TUser}"/>. Null for an account
    /// created through an external login that has not set a password; password login then fails like a wrong password.
    /// </summary>
    public string? PasswordHash { get; set; }

    public UserRole Role { get; set; } = UserRole.Player;

    public UserStatus Status { get; set; } = UserStatus.Active;

    /// <summary>
    /// Gates the premium fight simulator (issue #40 phase 7,
    /// <c>SimulatorEndpoints</c>/<c>PremiumUserEndpointFilter</c>). No
    /// payments/subscription system exists here — this is deliberately just
    /// the minimal real flag; a real subscription flow would set/clear it,
    /// but that flow itself is out of scope.
    /// </summary>
    public bool IsPremium { get; set; }

    /// <summary>
    /// Time-limited premium (e.g. the register quest's 14 days): premium until this real-time instant.
    /// <see cref="IsPremium"/> stays the permanent grant; use <see cref="IsPremiumAt"/> to check both.
    /// </summary>
    public DateTimeOffset? PremiumUntil { get; set; }

    /// <summary>
    /// Admin-set paid add-on: extra places in the waiting build queue of every settlement the account owns. Counts with and
    /// without premium (see <c>Settlement.MaxWaitingOrdersFor</c>).
    /// </summary>
    public int ExtraQueueSlots { get; set; }

    /// <summary>Whether the account is premium at <paramref name="now"/>: the permanent flag or an unexpired <see cref="PremiumUntil"/>.</summary>
    public bool IsPremiumAt(DateTimeOffset now) => IsPremiumAt(IsPremium, PremiumUntil, now);

    /// <summary>The one premium rule, shared with <c>PlayerInfo</c>: permanent flag or an unexpired <paramref name="premiumUntil"/>.</summary>
    public static bool IsPremiumAt(bool isPremium, DateTimeOffset? premiumUntil, DateTimeOffset now) =>
        isPremium || (premiumUntil is { } until && until > now);

    public string? DisplayName { get; set; }

    /// <summary>
    /// The TOTP secret, encrypted with ASP.NET Data Protection. Set by 2FA setup; the account is only protected once
    /// <see cref="TotpEnabledAt"/> is set too (until then the secret is pending and a new setup replaces it).
    /// </summary>
    public string? TotpSecretEncrypted { get; set; }

    /// <summary>When the owner confirmed a code and switched two-factor on; null while off or still pending.</summary>
    public DateTimeOffset? TotpEnabledAt { get; set; }

    /// <summary>
    /// The newest TOTP time step already accepted. A code is only taken for a later step, so a code cannot be replayed.
    /// Stored with a conditional update, so of two parallel uses of one code only one wins.
    /// </summary>
    public long? TotpLastUsedStep { get; set; }

    /// <summary>
    /// Renown ("culture points" — issue #55 §3): accrues per building level
    /// per hour, summed across every settlement this account owns, never
    /// decays, and is only ever spent implicitly by gating how many
    /// settlements the account may found next (see
    /// <c>Bjarnoy.Domain.Settlers.RenownThresholds</c>). Only true as of
    /// <see cref="RenownSettledAt"/> — see
    /// <c>Bjarnoy.Domain.Settlers.RenownAccount.SettleTo</c> and
    /// <c>RenownService</c>, which roll it forward lazily, the same
    /// "SettleTo on read" shape <see cref="SettlementEntity"/>'s resource pool
    /// uses.
    /// </summary>
    public double RenownTotal { get; set; }

    public DateTimeOffset RenownSettledAt { get; set; }

    /// <summary>
    /// Free-text profile bio (issue #42). Whitespace and line breaks are
    /// significant — the frontend renders it with <c>white-space: pre</c> so
    /// ASCII art survives — which is why nothing here trims or normalizes it.
    /// It is stored and served as plain text; the frontend never interprets
    /// it as HTML (Vue's escaped interpolation, no <c>v-html</c>).
    /// </summary>
    public string? Bio { get; set; }

    /// <summary>
    /// The account's saved UI language (e.g. <c>"en"</c>, <c>"de"</c>) —
    /// see <c>src/frontend/src/i18n/locale.ts</c>'s <c>SupportedLocale</c>,
    /// which is the source of truth for the set of valid values. Null means
    /// no preference has been saved yet, so the frontend falls back to its
    /// usual client-side detection (<c>detectInitialLocale</c>).
    /// </summary>
    public string? PreferredLocale { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset? LastLoginAt { get; set; }

    /// <summary>Why the account is in its current <see cref="Status"/>, for moderators.</summary>
    public string? StatusReason { get; set; }

    public DateTimeOffset? StatusChangedAt { get; set; }

    /// <summary>
    /// True for a reserved, non-player account (<see cref="SystemUserIds"/>) —
    /// e.g. <c>"Abandoned"</c>, the owner every settlement without a real
    /// player falls back to now that <see cref="SettlementEntity.UserId"/> is
    /// required. A system user can never log in: <c>AuthService.LoginAsync</c>
    /// refuses it outright, regardless of <see cref="PasswordHash"/>.
    /// </summary>
    public bool IsSystem { get; set; }

    /// <summary>
    /// Stub for the guild this user belongs to — there is no guild system yet
    /// (no <c>GuildEntity</c>, no membership table), just this nullable id.
    /// The only consumer today is <c>ChatService</c>'s guild-scoped
    /// read-receipt check: "are sender and reader in the same guild", which a
    /// bare scalar column answers with no join. Always null until guilds
    /// exist, so that check is always false and read receipts stay hidden —
    /// graceful degradation rather than a half-built feature. When a real
    /// guild system lands, this column either becomes a real foreign key or
    /// is replaced by a membership lookup; either way <c>ChatService</c> is
    /// the one call site to update.
    /// </summary>
    public Guid? GuildId { get; set; }

    public List<RefreshTokenEntity> RefreshTokens { get; set; } = [];

    /// <summary>
    /// Settlements this user owns via <see cref="SettlementEntity.UserId"/> —
    /// one user, many settlements. Populated by claiming (at registration) or,
    /// in future, by founding while logged in; unrelated to the legacy
    /// <see cref="SettlementEntity.OwnerId"/> string a settlement may also carry.
    /// </summary>
    public List<SettlementEntity> Settlements { get; set; } = [];
}

/// <summary>
/// Fixed ids for the reserved system accounts seeded by the <c>AddUsers</c>
/// migration (see <c>GameDbContext.OnModelCreating</c>'s <c>HasData</c> for
/// <see cref="UserEntity"/>). Fixed rather than <c>Guid.CreateVersion7()</c>
/// because <c>HasData</c> needs literal, stable values baked into the
/// migration, and because other code (<c>SettlementService.FoundAsync</c>,
/// <c>AuthService.RegisterAsync</c>) needs to reference them without a
/// database round trip.
/// </summary>
public static class SystemUserIds
{
    /// <summary>
    /// Owns every settlement with no real player: anonymous/unclaimed play,
    /// and every settlement that existed before accounts did (backfilled by
    /// the <c>AddUsers</c> migration).
    /// </summary>
    public static readonly Guid Abandoned = new("00000000-0000-0000-0000-000000000001");

    /// <summary>Reserved for future barbarian-camp settlements. Unused for now.</summary>
    public static readonly Guid Barbarians = new("00000000-0000-0000-0000-000000000002");

    /// <summary>Reserved for a future end-game boss's settlement(s). Unused for now.</summary>
    public static readonly Guid Endboss = new("00000000-0000-0000-0000-000000000003");

    /// <summary>
    /// Every reserved system account. These three seeded users are exactly the rows with
    /// <see cref="UserEntity.IsSystem"/> set, so world-side queries filter on this id set instead of joining users.
    /// </summary>
    public static readonly IReadOnlyCollection<Guid> All = [Abandoned, Barbarians, Endboss];
}

/// <summary>
/// A server-side revocable rotating refresh token. Revoking on ban or logout
/// (or on rotation, since reuse of a rotated-out token is itself treated as
/// revoked) means a lock or ban takes effect within one refresh cycle rather
/// than only when the short-lived access token expires.
/// </summary>
public class RefreshTokenEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    /// <summary>SHA-256 of the raw token, hex-encoded. The raw token is never stored.</summary>
    public required string TokenHash { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
}
