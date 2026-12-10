using Bjarnoy.Infrastructure.Scheduling;

namespace Bjarnoy.Infrastructure.Tests.Scheduling;

public sealed class ArmyDueCacheTests
{
    private static readonly Guid World = Guid.CreateVersion7();

    private static (Guid Id, Guid Version) Army() => (Guid.CreateVersion7(), Guid.NewGuid());

    [Fact]
    public void A_meeting_is_kept_for_the_pair_in_either_order_while_both_armies_are_as_they_were()
    {
        var cache = new ArmyDueCache();
        var a = Army();
        var b = Army();
        var meeting = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

        cache.Set(World, a, b, meeting);

        Assert.True(cache.TryGet(World, a, b, out var forward));
        Assert.Equal(meeting, forward);
        Assert.True(cache.TryGet(World, b, a, out var backward));
        Assert.Equal(meeting, backward);
    }

    [Fact]
    public void No_meeting_is_a_kept_answer_too()
    {
        var cache = new ArmyDueCache();
        var a = Army();
        var b = Army();

        cache.Set(World, a, b, null);

        Assert.True(cache.TryGet(World, a, b, out var at));
        Assert.Null(at);
    }

    [Fact]
    public void A_pair_is_asked_again_only_when_either_army_was_written()
    {
        var cache = new ArmyDueCache();
        var a = Army();
        var b = Army();
        var c = Army();
        cache.Set(World, a, b, null);
        cache.Set(World, a, c, null);

        var changed = (a.Id, Version: Guid.NewGuid());

        Assert.False(cache.TryGet(World, changed, b, out _));
        Assert.False(cache.TryGet(World, changed, c, out _));
        Assert.True(cache.TryGet(World, a, b, out _));
        Assert.False(cache.TryGet(Guid.CreateVersion7(), a, b, out _));
    }

    [Fact]
    public void A_full_scan_drops_the_pairs_of_armies_that_are_gone()
    {
        var cache = new ArmyDueCache();
        var a = Army();
        var b = Army();
        var c = Army();
        cache.Set(World, a, b, null);
        cache.Set(World, b, c, null);

        cache.Prune(World, new HashSet<Guid> { a.Id, b.Id });

        Assert.Equal(1, cache.Count);
        Assert.True(cache.TryGet(World, a, b, out _));
        Assert.False(cache.TryGet(World, b, c, out _));
    }
}
