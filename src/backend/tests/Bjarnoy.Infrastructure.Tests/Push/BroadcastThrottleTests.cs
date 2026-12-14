using Bjarnoy.Infrastructure.Push;
using Microsoft.Extensions.Time.Testing;

namespace Bjarnoy.Infrastructure.Tests.Push;

/// <summary>The bus folds the broadcasts that clients answer with a large refetch (world settlements, camps, trade) per world.</summary>
public sealed class BroadcastThrottleTests
{
    private static readonly Guid World = Guid.CreateVersion7();
    private static readonly Guid OtherWorld = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<List<PushEvent>> DrainAsync(IEventSubscription subscription)
    {
        subscription.Close();
        var taken = new List<PushEvent>();
        await foreach (var e in subscription.ReadAllAsync(Ct))
        {
            taken.Add(e);
        }

        return taken;
    }

    [Fact]
    public async Task The_first_broadcast_goes_out_at_once_and_a_burst_inside_the_window_becomes_one_trailing_broadcast()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var subscription = bus.Subscribe(World, "a", new HashSet<Guid>());

        for (var i = 0; i < 5; i++)
        {
            bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));
            time.Advance(TimeSpan.FromSeconds(0.5));
        }

        time.Advance(InProcessEventBus.WorldSettlementsWindow);

        var received = await DrainAsync(subscription);
        Assert.Equal([PushKind.WorldSettlements, PushKind.WorldSettlements], received.Select(e => e.Kind));
    }

    [Fact]
    public async Task A_lone_broadcast_is_not_repeated_and_the_next_window_starts_after_the_trailing_one()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var subscription = bus.Subscribe(World, "a", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));
        time.Advance(InProcessEventBus.WorldSettlementsWindow);
        time.Advance(InProcessEventBus.WorldSettlementsWindow);
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));

        Assert.Equal(2, (await DrainAsync(subscription)).Count);
    }

    [Fact]
    public async Task Camps_are_throttled_to_one_per_thirty_seconds_and_worlds_and_kinds_do_not_share_a_window()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var here = bus.Subscribe(World, "a", new HashSet<Guid>());
        using var elsewhere = bus.Subscribe(OtherWorld, "a", new HashSet<Guid>());
        using var probe = bus.Subscribe(World, "probe", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, null, PushKind.Camps));
        bus.Publish(new PushEvent(World, null, PushKind.Camps));
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));
        bus.Publish(new PushEvent(OtherWorld, null, PushKind.Camps));
        time.Advance(TimeSpan.FromSeconds(29));

        // Still held back: the trailing camps broadcast is due at 30 s.
        Assert.Equal([PushKind.Camps, PushKind.WorldSettlements], (await DrainAsync(probe)).Select(e => e.Kind));

        time.Advance(TimeSpan.FromSeconds(1));
        var received = await DrainAsync(here);
        Assert.Equal(
            [PushKind.Camps, PushKind.WorldSettlements, PushKind.Camps],
            received.Select(e => e.Kind));
        Assert.Single(await DrainAsync(elsewhere));
    }

    [Fact]
    public async Task Owner_events_and_other_broadcasts_are_never_throttled()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var subscription = bus.Subscribe(World, "a", new HashSet<Guid>());

        for (var i = 0; i < 3; i++)
        {
            bus.Publish(new PushEvent(World, "a", PushKind.WorldSettlements));
            bus.Publish(new PushEvent(World, "a", PushKind.Trade));
            bus.Publish(new PushEvent(World, null, PushKind.Reports));
        }

        Assert.Equal(9, (await DrainAsync(subscription)).Count);
    }

    [Fact]
    public async Task Trade_broadcasts_are_folded_per_world_and_the_parties_own_trade_events_are_not()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var party = bus.Subscribe(World, "a", new HashSet<Guid>());
        using var bystander = bus.Subscribe(World, "b", new HashSet<Guid>());

        // A burst of board changes: the first broadcast at once, the rest as one at the end of the window. The party's own
        // trade event goes out every time.
        for (var i = 0; i < 10; i++)
        {
            bus.Publish(new PushEvent(World, null, PushKind.Trade));
            bus.Publish(new PushEvent(World, "a", PushKind.Trade));
            time.Advance(TimeSpan.FromSeconds(0.2));
        }

        Assert.Single(await DrainAsync(bystander));
        time.Advance(InProcessEventBus.TradeWindow);
        Assert.Equal(1 + 10 + 1, (await DrainAsync(party)).Count);
    }

    [Fact]
    public async Task Foreign_armies_events_of_one_owner_go_out_once_a_second_with_a_trailing_one_and_owners_do_not_share_a_window()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var a = bus.Subscribe(World, "a", new HashSet<Guid>());
        using var b = bus.Subscribe(World, "b", new HashSet<Guid>());

        // First immediate; the burst inside the window folds into one trailing event at its end.
        for (var i = 0; i < 5; i++)
        {
            bus.Publish(new PushEvent(World, "a", PushKind.ForeignArmies));
        }

        bus.Publish(new PushEvent(World, "b", PushKind.ForeignArmies));
        time.Advance(TimeSpan.FromSeconds(0.9));
        bus.Publish(new PushEvent(World, "a", PushKind.Armies));

        // The folded burst has not come out yet; the other owner's single event never gets a trailing one.
        time.Advance(InProcessEventBus.ForeignArmiesWindow - TimeSpan.FromSeconds(0.9));

        Assert.Equal([PushKind.ForeignArmies, PushKind.Armies, PushKind.ForeignArmies], (await DrainAsync(a)).Select(e => e.Kind));
        Assert.Single(await DrainAsync(b));
    }

    [Fact]
    public async Task The_trailing_foreign_armies_event_arrives_at_the_end_of_the_window_and_a_later_one_is_immediate_again()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var subscription = bus.Subscribe(World, "a", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, "a", PushKind.ForeignArmies));
        bus.Publish(new PushEvent(World, "a", PushKind.ForeignArmies));
        time.Advance(InProcessEventBus.ForeignArmiesWindow);
        time.Advance(TimeSpan.FromSeconds(5));
        bus.Publish(new PushEvent(World, "a", PushKind.ForeignArmies));

        Assert.Equal(3, (await DrainAsync(subscription)).Count);
    }

    private static readonly Guid IslandA = Guid.CreateVersion7();
    private static readonly Guid IslandB = Guid.CreateVersion7();

    [Fact]
    public async Task An_island_broadcast_reaches_only_the_subscriptions_holding_the_island_while_owner_events_and_world_broadcasts_are_unaffected()
    {
        var bus = new InProcessEventBus();
        using var onA = bus.Subscribe(World, "a", new HashSet<Guid> { IslandA });
        using var onB = bus.Subscribe(World, "b", new HashSet<Guid> { IslandB });
        using var none = bus.Subscribe(World, "c", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandA));
        bus.Publish(new PushEvent(World, null, PushKind.Trade));
        bus.Publish(new PushEvent(World, "c", PushKind.Reports, IslandId: IslandA));

        Assert.Equal([PushKind.WorldSettlements, PushKind.Trade], (await DrainAsync(onA)).Select(e => e.Kind));
        Assert.Equal([PushKind.Trade], (await DrainAsync(onB)).Select(e => e.Kind));
        Assert.Equal([PushKind.Trade, PushKind.Reports], (await DrainAsync(none)).Select(e => e.Kind));
    }

    [Fact]
    public async Task Island_broadcasts_fold_per_island_and_two_islands_do_not_share_a_window()
    {
        var time = new FakeTimeProvider();
        var bus = new InProcessEventBus(time);
        using var both = bus.Subscribe(World, "a", new HashSet<Guid> { IslandA, IslandB });

        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandA));
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandB));
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandA));
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandA));
        time.Advance(InProcessEventBus.WorldSettlementsWindow);

        var received = await DrainAsync(both);
        Assert.Equal([IslandA, IslandB, IslandA], received.Select(e => e.IslandId!.Value));
    }

    [Fact]
    public async Task An_island_broadcast_does_not_share_a_window_with_the_world_broadcast()
    {
        var bus = new InProcessEventBus(new FakeTimeProvider());
        using var subscription = bus.Subscribe(World, "a", new HashSet<Guid> { IslandA });

        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));
        bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: IslandA));

        Assert.Equal([null, IslandA], (await DrainAsync(subscription)).Select(e => e.IslandId));
    }
}
