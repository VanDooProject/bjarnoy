using Bjarnoy.Domain.Buildings;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.Players;

/// <summary>What world code needs to know about an account: names and premium state. Never the account entity itself.</summary>
public sealed record PlayerInfo(Guid UserId, string UserName, string? DisplayName, bool IsSystem, bool IsPremium, DateTimeOffset? PremiumUntil, int ExtraQueueSlots)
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
public interface IPlayerDirectory
{
    /// <summary>One query for all <paramref name="userIds"/>; ids that are not accounts are absent from the result.</summary>
    Task<IReadOnlyDictionary<Guid, PlayerInfo>> GetAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken);

    Task<PlayerInfo?> FindAsync(Guid userId, CancellationToken cancellationToken);

    /// <summary>True when every distinct id in <paramref name="userIds"/> is an account.</summary>
    Task<bool> AllExistAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken);

    /// <summary>
    /// Extends the account's time-limited premium by <paramref name="days"/> (stacking on an unexpired grant, else from
    /// <paramref name="now"/>). Only stages the change on the shared scoped context: it is persisted by the caller's next
    /// <c>SaveChangesAsync</c>, so a caller's own save stays one atomic unit.
    /// </summary>
    Task AddPremiumDaysAsync(Guid userId, int days, DateTimeOffset now, CancellationToken cancellationToken);
}
