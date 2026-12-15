using Bjarnoy.Domain.Combat;

namespace Bjarnoy.Domain.Tests.Combat;

/// <summary>Size-gap protection (<c>docs/design/economy.md</c> section 10): who may not be attacked by a much larger player.</summary>
public class SizeGapProtectionTests
{
    private static bool Protected(
        int ownerSettlements = 1, int attackerHighest = 10, int target = 5, bool revenge = false, bool active = true) =>
        SizeGapProtection.IsProtected(ownerSettlements, attackerHighest, target, revenge, active);

    [Fact]
    public void A_gap_of_exactly_the_limit_is_not_protected() => Assert.False(Protected(attackerHighest: 10, target: 5));

    [Fact]
    public void A_gap_above_the_limit_is_protected() => Assert.True(Protected(attackerHighest: 11, target: 5));

    [Fact]
    public void The_attackers_highest_longhouse_is_what_counts_not_the_sending_settlement() =>
        Assert.True(Protected(attackerHighest: 12, target: 5));

    [Fact]
    public void A_target_whose_owner_has_two_settlements_is_not_protected() =>
        Assert.False(Protected(ownerSettlements: 2, attackerHighest: 20, target: 1));

    [Fact]
    public void A_target_that_attacked_within_the_revenge_window_is_not_protected() =>
        Assert.False(Protected(attackerHighest: 20, target: 1, revenge: true));

    [Fact]
    public void A_target_whose_owner_was_away_too_long_is_not_protected() =>
        Assert.False(Protected(attackerHighest: 20, target: 1, active: false));

    [Fact]
    public void The_windows_are_48_real_hours_and_7_real_days()
    {
        Assert.Equal(TimeSpan.FromHours(48), SizeGapProtection.RevengeWindow);
        Assert.Equal(TimeSpan.FromDays(7), SizeGapProtection.InactivityLimit);
        Assert.Equal(5, SizeGapProtection.MaxLonghouseGap);
    }
}
