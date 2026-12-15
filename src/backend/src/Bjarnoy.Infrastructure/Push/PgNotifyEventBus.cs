namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// The bus of a deployment with several nodes: <see cref="Publish"/> sends a NOTIFY and does nothing else; every node, the
/// publisher included, hears it through <see cref="PgNotifyListener"/> and runs it through its own <see cref="InProcessEventBus"/>,
/// which nudges the schedulers, throttles and delivers to the streams of that node. One path for local and remote subscribers,
/// so every node sees the same events in the same order.
/// </summary>
public sealed class PgNotifyEventBus(InProcessEventBus local, PgNotifySender sender) : IEventBus
{
    public void Publish(PushEvent pushEvent)
    {
        ArgumentNullException.ThrowIfNull(pushEvent);
        PushMetrics.EventPublished(pushEvent.Kind);
        sender.Enqueue(pushEvent);
    }

    public IEventSubscription Subscribe(Guid worldId, string ownerId, IReadOnlySet<Guid> islands, IReadOnlySet<Guid>? pendingIslands = null) =>
        local.Subscribe(worldId, ownerId, islands, pendingIslands);
}
