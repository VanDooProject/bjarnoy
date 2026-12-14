using System.Diagnostics.Metrics;
using Bjarnoy.Infrastructure.Push;

namespace Bjarnoy.Infrastructure.Tests.Push;

public sealed class InProcessEventBusTests
{
    private static readonly Guid World = Guid.CreateVersion7();
    private static readonly Guid OtherWorld = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<List<PushEvent>> TakeAsync(IEventSubscription subscription, int count)
    {
        var taken = new List<PushEvent>();
        await foreach (var e in subscription.ReadAllAsync(Ct))
        {
            taken.Add(e);
            if (taken.Count == count)
            {
                break;
            }
        }

        return taken;
    }

    /// <summary>Counts <c>events_delivered</c> measurements made on the calling thread (delivery is synchronous, other tests run in parallel).</summary>
    private static int DeliveredOnThisThread(Action act)
    {
        var thread = Environment.CurrentManagedThreadId;
        var count = 0;
        using var listener = new MeterListener();
        listener.InstrumentPublished = (instrument, l) =>
        {
            if (instrument.Meter.Name == PushMetrics.MeterName && instrument.Name == "bjarnoy.push.events_delivered")
            {
                l.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<long>((_, value, _, _) =>
        {
            if (Environment.CurrentManagedThreadId == thread)
            {
                count += (int)value;
            }
        });
        listener.Start();
        act();
        return count;
    }

    [Fact]
    public void An_event_is_counted_as_delivered_only_when_a_local_subscription_receives_it()
    {
        var bus = new InProcessEventBus();
        using var ulf = bus.Subscribe(World, "ulf", new HashSet<Guid>());

        var nobodyInWorld = DeliveredOnThisThread(() => bus.Publish(new PushEvent(OtherWorld, null, PushKind.Camps)));
        var otherOwner = DeliveredOnThisThread(() => bus.Publish(new PushEvent(World, "sigrid", PushKind.Settlement)));
        var received = DeliveredOnThisThread(() => bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement)));

        Assert.Equal(0, nobodyInWorld);
        Assert.Equal(0, otherOwner);
        Assert.Equal(1, received);
    }

    [Fact]
    public async Task Resync_all_reaches_every_subscription_of_every_world()
    {
        var bus = new InProcessEventBus();
        using var one = bus.Subscribe(World, "a", new HashSet<Guid>());
        using var two = bus.Subscribe(OtherWorld, "b", new HashSet<Guid>());

        bus.ResyncAll();

        Assert.Equal([new PushEvent(World, "a", PushKind.Resync)], await TakeAsync(one, 1));
        Assert.Equal([new PushEvent(OtherWorld, "b", PushKind.Resync)], await TakeAsync(two, 1));
    }

    [Fact]
    public async Task An_event_reaches_only_the_subscription_of_its_world_and_owner()
    {
        var bus = new InProcessEventBus();
        using var mine = bus.Subscribe(World, "mine", new HashSet<Guid>());
        using var other = bus.Subscribe(World, "other", new HashSet<Guid>());
        using var elsewhere = bus.Subscribe(OtherWorld, "mine", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, "mine", PushKind.Settlement));
        bus.Publish(new PushEvent(World, "mine", PushKind.Armies));
        mine.Close();
        other.Close();
        elsewhere.Close();

        var received = await TakeAsync(mine, 2);
        Assert.Equal([PushKind.Settlement, PushKind.Armies], received.Select(e => e.Kind));
        Assert.Empty(await TakeAsync(other, 1));
        Assert.Empty(await TakeAsync(elsewhere, 1));
    }

    [Fact]
    public async Task A_broadcast_reaches_every_subscription_of_the_world_and_no_other()
    {
        var bus = new InProcessEventBus();
        using var first = bus.Subscribe(World, "first", new HashSet<Guid>());
        using var second = bus.Subscribe(World, "second", new HashSet<Guid>());
        using var elsewhere = bus.Subscribe(OtherWorld, "first", new HashSet<Guid>());

        bus.Publish(new PushEvent(World, null, PushKind.Camps));
        first.Close();
        second.Close();
        elsewhere.Close();

        Assert.Equal(PushKind.Camps, Assert.Single(await TakeAsync(first, 1)).Kind);
        Assert.Equal(PushKind.Camps, Assert.Single(await TakeAsync(second, 1)).Kind);
        Assert.Empty(await TakeAsync(elsewhere, 1));
    }

    [Fact]
    public async Task Disposing_a_subscription_unsubscribes_it_and_ends_its_stream()
    {
        var bus = new InProcessEventBus();
        var subscription = bus.Subscribe(World, "mine", new HashSet<Guid>());
        var before = PushMetrics.OpenStreams;

        subscription.Dispose();
        bus.Publish(new PushEvent(World, "mine", PushKind.Settlement));

        Assert.Equal(before - 1, PushMetrics.OpenStreams);
        Assert.Empty(await TakeAsync(subscription, 1));
    }

    [Fact]
    public async Task A_subscriber_that_falls_behind_gets_one_resync_instead_of_the_dropped_events_and_publishing_never_blocks()
    {
        var bus = new InProcessEventBus();
        using var slow = bus.Subscribe(World, "slow", new HashSet<Guid>());

        for (var i = 0; i < InProcessEventBus.SubscriberCapacity + 50; i++)
        {
            bus.Publish(new PushEvent(World, "slow", PushKind.Settlement));
        }

        slow.Close();
        var received = await TakeAsync(slow, int.MaxValue);

        Assert.Equal(InProcessEventBus.SubscriberCapacity + 1, received.Count);
        Assert.All(received.Take(InProcessEventBus.SubscriberCapacity), e => Assert.Equal(PushKind.Settlement, e.Kind));
        Assert.Equal(PushKind.Resync, received[^1].Kind);
    }

    [Fact]
    public async Task After_the_resync_a_subscriber_receives_events_again()
    {
        var bus = new InProcessEventBus();
        using var subscription = bus.Subscribe(World, "mine", new HashSet<Guid>());
        for (var i = 0; i < InProcessEventBus.SubscriberCapacity + 5; i++)
        {
            bus.Publish(new PushEvent(World, "mine", PushKind.Settlement));
        }

        var drained = await TakeAsync(subscription, InProcessEventBus.SubscriberCapacity + 1);
        Assert.Equal(PushKind.Resync, drained[^1].Kind);

        bus.Publish(new PushEvent(World, "mine", PushKind.Reports));
        Assert.Equal(PushKind.Reports, Assert.Single(await TakeAsync(subscription, 1)).Kind);
    }

    [Fact]
    public async Task Concurrent_publishers_never_queue_more_than_the_capacity_and_leave_exactly_one_resync()
    {
        var bus = new InProcessEventBus();
        using var slow = bus.Subscribe(World, "slow", new HashSet<Guid>());
        const int publishers = 8;
        const int perPublisher = 200;

        await Task.WhenAll(Enumerable.Range(0, publishers).Select(_ => Task.Run(() =>
        {
            for (var i = 0; i < perPublisher; i++)
            {
                bus.Publish(new PushEvent(World, "slow", PushKind.Settlement));
            }
        }, Ct)));

        slow.Close();
        var received = await TakeAsync(slow, int.MaxValue);

        Assert.Equal(InProcessEventBus.SubscriberCapacity, received.Count(e => e.Kind == PushKind.Settlement));
        Assert.Equal(PushKind.Resync, Assert.Single(received, e => e.Kind == PushKind.Resync).Kind);
    }

    private static readonly Guid IslandA = Guid.CreateVersion7();
    private static readonly Guid IslandB = Guid.CreateVersion7();
    private static readonly Guid IslandOwn = Guid.CreateVersion7();

    /// <summary>An unthrottled kind, so every event published is a separate one.</summary>
    private static PushEvent OnIsland(Guid island) => new(World, null, PushKind.Reports, IslandId: island);

    [Fact]
    public async Task Island_events_of_pending_islands_are_held_until_resolved_then_delivered_in_order_for_validated_ones_only()
    {
        var bus = new InProcessEventBus();
        using var subscription = bus.Subscribe(World, "ulf", new HashSet<Guid> { IslandOwn }, new HashSet<Guid> { IslandA, IslandB });

        bus.Publish(OnIsland(IslandA));
        bus.Publish(OnIsland(IslandB));
        bus.Publish(new PushEvent(World, null, PushKind.Camps));
        bus.Publish(OnIsland(IslandOwn));
        bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));

        // Own island, world broadcast and owner events are not held.
        var before = await TakeAsync(subscription, 3);
        Assert.Equal([PushKind.Camps, PushKind.Reports, PushKind.Settlement], before.Select(e => e.Kind));
        Assert.Equal(IslandOwn, before[1].IslandId);

        bus.Publish(OnIsland(IslandA));
        subscription.ResolvePending(new HashSet<Guid> { IslandA });
        bus.Publish(OnIsland(IslandB));
        bus.Publish(OnIsland(IslandA));
        bus.Publish(new PushEvent(World, null, PushKind.Trade));

        // A's two held events first, then the one published after the resolve and the marker; B's held event was dropped
        // and B's later one is not subscribed.
        var after = await TakeAsync(subscription, 4);
        Assert.Equal([PushKind.Reports, PushKind.Reports, PushKind.Reports, PushKind.Trade], after.Select(e => e.Kind));
        Assert.All(after.Take(3), e => Assert.Equal(IslandA, e.IslandId));
    }

    [Fact]
    public async Task Resolving_with_nothing_drops_the_held_events_and_leaves_only_the_own_islands()
    {
        var bus = new InProcessEventBus();
        using var subscription = bus.Subscribe(World, "ulf", new HashSet<Guid> { IslandOwn }, new HashSet<Guid> { IslandA });

        bus.Publish(OnIsland(IslandA));
        subscription.ResolvePending(new HashSet<Guid>());
        bus.Publish(OnIsland(IslandA));
        bus.Publish(OnIsland(IslandOwn));

        var received = await TakeAsync(subscription, 1);
        Assert.Equal(IslandOwn, received[0].IslandId);
    }

    [Fact]
    public async Task Held_events_count_toward_the_capacity_and_overflow_becomes_a_resync()
    {
        var bus = new InProcessEventBus();
        using var subscription = bus.Subscribe(World, "ulf", new HashSet<Guid>(), new HashSet<Guid> { IslandA });

        for (var i = 0; i < InProcessEventBus.SubscriberCapacity + 5; i++)
        {
            bus.Publish(OnIsland(IslandA));
        }

        subscription.ResolvePending(new HashSet<Guid> { IslandA });

        var received = await TakeAsync(subscription, InProcessEventBus.SubscriberCapacity + 1);
        Assert.Single(received, e => e.Kind == PushKind.Resync);
        Assert.Equal(InProcessEventBus.SubscriberCapacity, received.Count(e => e.Kind == PushKind.Reports));
    }

    [Fact]
    public async Task Closing_before_the_resolve_drops_the_held_events()
    {
        var bus = new InProcessEventBus();
        using var subscription = bus.Subscribe(World, "ulf", new HashSet<Guid>(), new HashSet<Guid> { IslandA });

        bus.Publish(OnIsland(IslandA));
        subscription.Close();
        subscription.ResolvePending(new HashSet<Guid> { IslandA });

        Assert.Empty(await subscription.ReadAllAsync(Ct).ToListAsync(Ct));
    }
}
