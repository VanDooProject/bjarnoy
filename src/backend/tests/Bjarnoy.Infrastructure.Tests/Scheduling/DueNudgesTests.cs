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
        nudges.Notify(new PushEvent(World, null, PushKind.WorldSettlements));
        nudges.Notify(new PushEvent(World, "c", PushKind.Settlement));
        var full = Assert.Single(subscription.Drain());
        Assert.True(full.FullWorld);
        Assert.Empty(full.Owners);
    }

    [Fact]
    public void A_resync_rescans_the_whole_world_and_reading_only_events_wake_nobody()
    {
        var nudges = new DueNudges();
        using var subscription = nudges.Subscribe();

        nudges.Notify(new PushEvent(World, "a", PushKind.Reports));
        nudges.Notify(new PushEvent(World, "a", PushKind.Renown));
        nudges.Notify(new PushEvent(World, "a", PushKind.ForeignArmies));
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
}
