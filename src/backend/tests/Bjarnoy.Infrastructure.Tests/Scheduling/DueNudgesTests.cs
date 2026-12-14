using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;

namespace Bjarnoy.Infrastructure.Tests.Scheduling;

public sealed class DueNudgesTests
{
    private static readonly Guid World = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void An_owner_event_asks_for_an_owner_rescan_and_a_broadcast_for_the_whole_world()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        nudges.Notify(new PushEvent(World, "b", PushKind.Trade));
        var owners = Assert.Single(subscription.Drain());
        Assert.False(owners.FullWorld);
        Assert.Equal(["a", "b"], owners.Owners.Order());

        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        nudges.Notify(new PushEvent(World, null, PushKind.Camps));
        nudges.Notify(new PushEvent(World, "c", PushKind.Settlement));
        var full = Assert.Single(subscription.Drain());
        Assert.True(full.FullWorld);
        Assert.Empty(full.Owners);
    }

    [Fact]
    public async Task Notifying_all_worlds_wakes_the_scheduler_once_and_is_drained_with_it()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        nudges.NotifyAllWorlds();
        nudges.NotifyAllWorlds();

        await subscription.WaitAsync(Ct);
        Assert.Empty(subscription.Drain(out var allWorlds));
        Assert.True(allWorlds);
        subscription.Drain(out allWorlds);
        Assert.False(allWorlds);
    }

    [Fact]
    public void A_resync_rescans_the_whole_world_and_reading_only_events_wake_nobody()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        nudges.Notify(new PushEvent(World, "a", PushKind.Reports));
        nudges.Notify(new PushEvent(World, "a", PushKind.Renown));
        nudges.Notify(new PushEvent(World, "a", PushKind.ForeignArmies));
        nudges.Notify(new PushEvent(World, "a", PushKind.Fog));
        Assert.Empty(subscription.Drain());

        nudges.Notify(new PushEvent(World, "a", PushKind.Resync));
        Assert.True(Assert.Single(subscription.Drain()).FullWorld);
    }

    [Fact]
    public async Task Waiting_completes_when_something_arrives_and_every_subscription_gets_its_own_copy()
    {
        var nudges = new DueNudges();
        using var first = nudges.Subscribe();
        using var second = nudges.Subscribe();

        var waiting = first.WaitAsync(Ct);
        Assert.False(waiting.IsCompleted);

        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        await waiting.WaitAsync(TimeSpan.FromSeconds(5), Ct);

        Assert.Single(first.Drain());
        Assert.Single(second.Drain());
    }

    [Fact]
    public async Task A_disposed_subscription_is_no_longer_notified()
    {
        var nudges = new DueNudges();
        var subscription = nudges.Subscribe();
        subscription.Dispose();

        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));

        Assert.Empty(subscription.Drain());
        await Task.CompletedTask;
    }

    [Fact]
    public void A_world_settlements_broadcast_does_not_ask_for_a_scan_and_trade_and_camps_broadcasts_do()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        nudges.Notify(new PushEvent(World, null, PushKind.WorldSettlements));
        Assert.Empty(subscription.Drain());

        nudges.Notify(new PushEvent(World, null, PushKind.Trade));
        Assert.True(Assert.Single(subscription.Drain()).FullWorld);
        nudges.Notify(new PushEvent(World, null, PushKind.Camps));
        Assert.True(Assert.Single(subscription.Drain()).FullWorld);
    }

    [Fact]
    public void A_subscription_only_receives_the_kinds_it_accepts()
    {
        var nudges = new DueNudges();
        using var settlements = nudges.Subscribe(kind => kind != PushKind.Armies);
        using var all = nudges.Subscribe();

        nudges.Notify(new PushEvent(World, "a", PushKind.Armies));

        Assert.Empty(settlements.Drain());
        Assert.Single(all.Drain());
    }

    [Fact]
    public void An_event_a_scheduler_published_itself_does_not_nudge_through_the_bus()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();
        var bus = new InProcessEventBus(nudges: nudges);

        bus.Publish(new PushEvent(World, null, PushKind.Camps, Nudge: false));
        Assert.Empty(subscription.Drain());

        bus.Publish(new PushEvent(World, null, PushKind.Camps));
        Assert.Single(subscription.Drain());
    }

    [Fact]
    public async Task Wake_ups_do_not_pile_up_while_nobody_waits()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        // Each round is drained without anybody waiting: none of them may leave a wake-up behind for the next wait.
        for (var round = 0; round < 3; round++)
        {
            nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
            Assert.Single(subscription.Drain());
        }

        var waiting = subscription.WaitAsync(Ct);
        await Task.Delay(100, Ct);
        Assert.False(waiting.IsCompleted);

        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        await waiting.WaitAsync(TimeSpan.FromSeconds(5), Ct);
    }

    [Fact]
    public void The_army_scheduler_rescans_an_owner_for_the_armies_events_and_the_whole_world_for_what_may_move_a_wall_or_a_camp()
    {
        var nudges = new DueNudges();
        using var army = nudges.Subscribe(ArmyDueSource.Nudges, ArmyDueSource.NudgesWholeWorld);

        nudges.Notify(new PushEvent(World, "a", PushKind.Armies));
        nudges.Notify(new PushEvent(World, "b", PushKind.Armies));
        var owners = Assert.Single(army.Drain());
        Assert.False(owners.FullWorld);
        Assert.Equal(["a", "b"], owners.Owners.Order());

        // What the settlement scheduler lives on says nothing about armies: owner events of other kinds and the trade board wake nobody.
        nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        nudges.Notify(new PushEvent(World, null, PushKind.Trade));
        Assert.Empty(army.Drain());

        // A world settlements broadcast (a building that may be a wall) and a camps broadcast rescan the whole world, so does a resync.
        nudges.Notify(new PushEvent(World, null, PushKind.WorldSettlements));
        Assert.True(Assert.Single(army.Drain()).FullWorld);
        nudges.Notify(new PushEvent(World, null, PushKind.Camps));
        Assert.True(Assert.Single(army.Drain()).FullWorld);
        nudges.Notify(new PushEvent(World, "a", PushKind.Resync));
        Assert.True(Assert.Single(army.Drain()).FullWorld);
    }

    [Fact]
    public void The_settlement_scheduler_still_ignores_the_world_settlements_broadcast_the_army_scheduler_rescans_for()
    {
        var nudges = new DueNudges();
        using var settlements = nudges.Subscribe(SettlementDueSource.Nudges);
        using var army = nudges.Subscribe(ArmyDueSource.Nudges, ArmyDueSource.NudgesWholeWorld);

        nudges.Notify(new PushEvent(World, null, PushKind.WorldSettlements));

        Assert.Empty(settlements.Drain());
        Assert.True(Assert.Single(army.Drain()).FullWorld);
    }

    [Fact]
    public void An_island_broadcast_nudges_the_schedulers_exactly_like_the_world_broadcast_it_replaces()
    {
        var nudges = new DueNudges();
        using var settlements = nudges.Subscribe(SettlementDueSource.Nudges);
        using var army = nudges.Subscribe(ArmyDueSource.Nudges, ArmyDueSource.NudgesWholeWorld);

        nudges.Notify(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: Guid.CreateVersion7()));

        Assert.Empty(settlements.Drain());
        Assert.True(Assert.Single(army.Drain()).FullWorld);
    }
}
