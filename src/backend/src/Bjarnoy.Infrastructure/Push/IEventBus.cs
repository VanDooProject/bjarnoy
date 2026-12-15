namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Fan-out of <see cref="PushEvent"/>s to the open event streams. Nothing here assumes the publisher and the
/// subscriber share a process: <see cref="InProcessEventBus"/> does, <see cref="PgNotifyEventBus"/> crosses nodes through
/// PostgreSQL (<c>Push:Bus</c>), and there <see cref="Publish"/> only sends, local subscribers hear the event when it comes back.
/// </summary>
public interface IEventBus
{
    /// <summary>Hands the event to every matching subscription; never blocks and never throws for a slow subscriber.</summary>
    void Publish(PushEvent pushEvent);

    /// <summary>
    /// Opens a subscription for one realm of one world; it also receives the world's broadcast events and the island broadcasts
    /// of <paramref name="islands"/>. Island broadcasts of <paramref name="pendingIslands"/> (islands still being checked) are held back
    /// until <see cref="IEventSubscription.ResolvePending"/> says which of them the subscriber may have.
    /// </summary>
    IEventSubscription Subscribe(Guid worldId, string ownerId, IReadOnlySet<Guid> islands, IReadOnlySet<Guid>? pendingIslands = null);
}

/// <summary>One open stream's view of the bus. Disposing it unsubscribes.</summary>
public interface IEventSubscription : IDisposable
{
    /// <summary>
    /// The events for this subscription, in publish order. When the subscriber fell too far behind, the dropped events
    /// are replaced by one <see cref="PushKind.Resync"/>. Ends when the subscription is closed.
    /// </summary>
    IAsyncEnumerable<PushEvent> ReadAllAsync(CancellationToken cancellationToken);

    /// <summary>
    /// Settles the pending islands: those in <paramref name="validated"/> join the subscription's islands and their held island
    /// broadcasts are delivered in order; the held events of the others are dropped, and those islands stay unsubscribed. An empty set
    /// (the check failed) drops everything held. Calling it again does nothing.
    /// </summary>
    void ResolvePending(IReadOnlySet<Guid> validated);

    /// <summary>Ends <see cref="ReadAllAsync"/> after the queued events were read.</summary>
    void Close();
}
