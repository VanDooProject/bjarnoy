using Bjarnoy.Domain.Buildings;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.Players;

/// <summary>What world code needs to know about an account: names, premium state and whether it is locked or banned. Never the account entity itself.</summary>
public sealed record PlayerInfo(
    Guid UserId, string UserName, string? DisplayName, bool IsSystem, bool IsPremium, DateTimeOffset? PremiumUntil, int ExtraQueueSlots, UserStatus Status)
{
    /// <summary>The name shown to other players: the display name, else the user name.</summary>
    public string Name => DisplayName ?? UserName;

    /// <summary>Same rule as <see cref="UserEntity.IsPremiumAt(DateTimeOffset)"/>.</summary>
    public bool IsPremiumAt(DateTimeOffset now) => UserEntity.IsPremiumAt(IsPremium, PremiumUntil, now);

    /// <summary>The waiting-queue cap this account gives <paramref name="settlement"/>: <see cref="Settlement.MaxWaitingOrdersFor"/>.</summary>
    public int MaxWaitingOrdersFor(Settlement settlement, DateTimeOffset now) =>
        settlement.MaxWaitingOrdersFor(IsPremiumAt(now), ExtraQueueSlots);
}

/// <summary>
/// The only way world-side code reads account data. Accounts live in the account database, world rows
/// only carry user ids, so world code loads ids from its own rows and resolves them here in one batch.
/// </summary>
/// <remarks>
/// Scoped to the request: each account is read at most once per request (the ban check in front of an order and the
/// order's own queue cap share one read), and read again after a write race re-runs the request.
/// </remarks>
public interface IPlayerDirectory
{
    /// <summary>One query for all <paramref name="userIds"/>; ids that are not accounts are absent from the result.</summary>
    Task<IReadOnlyDictionary<Guid, PlayerInfo>> GetAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken);

    Task<PlayerInfo?> FindAsync(Guid userId, CancellationToken cancellationToken);

    /// <summary>True when every distinct id in <paramref name="userIds"/> is an account.</summary>
    Task<bool> AllExistAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken);

    /// <summary>
    /// Extends the account's time-limited premium by <paramref name="days"/> (stacking on an unexpired grant, else from
    /// <paramref name="now"/>) and saves it on the account side. Inside a unit of work that save commits with the
    /// account's transaction, after the world's.
    /// </summary>
    Task AddPremiumDaysAsync(Guid userId, int days, DateTimeOffset now, CancellationToken cancellationToken);
}
