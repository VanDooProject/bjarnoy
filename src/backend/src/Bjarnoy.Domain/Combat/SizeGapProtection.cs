namespace Bjarnoy.Domain.Combat;

/// <summary>
/// Size-gap protection (<c>docs/design/economy.md</c> section 10, "Keeping snowballing in check"): a player cannot send an Attack or a
/// Raid at a small account's only settlement while their own highest Longhouse is far above it. Pure rule; the service gathers the
/// numbers (<c>ArmyService.ResolveTargetSettlementAsync</c>).
/// </summary>
public static class SizeGapProtection
{
    /// <summary>The attacker's highest Longhouse level minus the target's must be more than this for the target to be protected. A starting value to tune.</summary>
    public const int MaxLonghouseGap = 5;

    /// <summary>How long after the target attacked the attacker's account its protection stays lifted (revenge), in real hours (not scaled by world speed). A starting value to tune.</summary>
    public static readonly TimeSpan RevengeWindow = TimeSpan.FromHours(48);

    /// <summary>How long an owner can be away before they lose the protection, in real days (not scaled by world speed). A starting value to tune.</summary>
    public static readonly TimeSpan InactivityLimit = TimeSpan.FromDays(7);

    /// <summary>
    /// Whether the target settlement is protected from the attacker.
    /// </summary>
    /// <param name="targetOwnerSettlementCount">How many settlements the target's owner has in the world; only an owner with exactly one is protected.</param>
    /// <param name="attackerHighestLonghouseLevel">The highest Longhouse level over all the attacker's settlements in the world.</param>
    /// <param name="targetLonghouseLevel">The target settlement's Longhouse level.</param>
    /// <param name="targetAttackedAttackerWithinRevengeWindow">Whether the target settlement attacked the attacker's account within <see cref="RevengeWindow"/>.</param>
    /// <param name="targetOwnerActiveWithinInactivityLimit">Whether the target's owner was active within <see cref="InactivityLimit"/>.</param>
    public static bool IsProtected(
        int targetOwnerSettlementCount,
        int attackerHighestLonghouseLevel,
        int targetLonghouseLevel,
        bool targetAttackedAttackerWithinRevengeWindow,
        bool targetOwnerActiveWithinInactivityLimit) =>
        targetOwnerSettlementCount == 1
        && attackerHighestLonghouseLevel - targetLonghouseLevel > MaxLonghouseGap
        && !targetAttackedAttackerWithinRevengeWindow
        && targetOwnerActiveWithinInactivityLimit;
}
