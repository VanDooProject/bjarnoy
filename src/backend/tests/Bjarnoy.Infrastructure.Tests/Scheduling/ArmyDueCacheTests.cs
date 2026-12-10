using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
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

    [Fact]
    public void A_settle_that_changed_nothing_is_remembered_only_while_the_army_is_as_it_was()
    {
        var cache = new ArmyDueCache();
        var a = Army();
        var at = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

        cache.MarkUnchanged(World, a.Id, a.Version, at);

        Assert.Equal(at, cache.UnchangedAt(World, a.Id, a.Version));
        Assert.Null(cache.UnchangedAt(World, a.Id, Guid.NewGuid()));
        Assert.Null(cache.UnchangedAt(Guid.CreateVersion7(), a.Id, a.Version));

        cache.Prune(World, new HashSet<Guid>());
        Assert.Null(cache.UnchangedAt(World, a.Id, a.Version));
    }
}

public sealed class ArmyDueRouteBoxTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private static Army Marching(Guid? home, Guid? gathering = null)
    {
        HexCoord[] path = [new(0, 0), new(1, 0), new(2, 0)];
        double[] hours = [0, 1, 2];
        var movement = Movement.Create(T0, path, hours, hours, [.. path.Reverse()], hours, hours, 100, 1);
        return new Army
        {
            Id = Guid.CreateVersion7(),
            SettlementId = home,
            HomeSpot = new HexCoord(0, 0),
            Stacks = [new UnitStack(UnitType.Spearman, 3)],
            Location = new ArmyLocation.InTransit(movement),
            Provisions = 100,
            Mission = ArmyMission.Move,
            GatheringId = gathering,
        };
    }

    [Fact]
    public void An_army_with_a_home_is_out_until_the_end_of_its_way_home()
    {
        var army = Marching(Guid.CreateVersion7());

        var box = ArmyDueSource.RouteBox.Of(army);

        Assert.True(box.Until < DateTimeOffset.MaxValue);
        Assert.Equal(((ArmyLocation.InTransit)army.Location).Movement.ReturnArrivesAt, box.Until);
    }

    [Fact]
    public void An_army_without_a_home_or_in_a_gathering_stays_on_the_last_hex_of_its_path_for_good()
    {
        var homeless = ArmyDueSource.RouteBox.Of(Marching(null));
        var gathering = ArmyDueSource.RouteBox.Of(Marching(Guid.CreateVersion7(), Guid.CreateVersion7()));

        Assert.Equal(DateTimeOffset.MaxValue, homeless.Until);
        Assert.Equal(DateTimeOffset.MaxValue, gathering.Until);
    }
}
