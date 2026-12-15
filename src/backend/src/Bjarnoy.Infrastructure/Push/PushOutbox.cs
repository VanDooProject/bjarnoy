namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// The events a unit of work wants to publish, held back until what they announce is committed.
/// </summary>
/// <remarks>
/// <para>
/// One per <see cref="Persistence.BjarnoyDbContext"/> (the world and the account context each have their own), reached as <c>db.Outbox</c>, so a service adds its events next to
/// the change that causes them and nothing needs injecting (hosted services create their own scopes and get the same
/// behaviour). <see cref="PushOutboxInterceptor"/> moves the events along: <see cref="Add"/>ed events become
/// "saved" once the save that follows succeeded, and are published straight away, or after the unit of work's
/// commit when the request runs inside <see cref="Persistence.ConcurrentWriteExecutor"/>. A rolled back attempt drops
/// them; a failed save does not (a caller may save again after catching it, and the events belong to that later save),
/// and a context that is disposed with events still waiting takes them with it.
/// </para>
/// <para>
/// Call <see cref="Add"/> before the <c>SaveChanges</c> that persists the change. Over-publishing is harmless (an
/// invalidation costs the client a refetch); a missing event is the bug. The one thing never to publish for is a read
/// that only advances accumulation timestamps: the client refetches on the event, and that refetch would publish again.
/// </para>
/// </remarks>
public sealed class PushOutbox
{
    private readonly Lock _gate = new();
    private readonly HashSet<PushEvent> _pending = [];
    private readonly HashSet<PushEvent> _saved = [];

    /// <summary>Where published events go; set by <see cref="PushOutboxInterceptor"/>. Without a bus events are dropped.</summary>
    internal IEventBus? Bus { get; set; }

    /// <summary>Queues an invalidation for <paramref name="ownerId"/>, or for everyone in the world when it is null.</summary>
    /// <param name="worldId">The world.</param>
    /// <param name="ownerId">The realm, or <see langword="null"/> for everyone in the world.</param>
    /// <param name="kind">What changed.</param>
    /// <param name="nudge">
    /// Whether the due schedulers hear of it. Only a due scheduler announcing its own result passes false: it already holds the
    /// items that follow.
    /// </param>
    public void Add(Guid worldId, string? ownerId, PushKind kind, bool nudge = true) => Add(new PushEvent(worldId, ownerId, kind, nudge));

    private void Add(PushEvent pushEvent)
    {
        if (pushEvent.OwnerId is { Length: 0 })
        {
            return;
        }

        lock (_gate)
        {
            _pending.Add(pushEvent);
        }
    }

    /// <summary>Queues an invalidation for the world's every subscriber.</summary>
    public void AddBroadcast(Guid worldId, PushKind kind, bool nudge = true) => Add(worldId, null, kind, nudge);

    /// <summary>Queues an invalidation for the subscribers of the world that hold <paramref name="islandId"/>.</summary>
    public void AddIslandBroadcast(Guid worldId, Guid islandId, PushKind kind, bool nudge = true) =>
        Add(new PushEvent(worldId, null, kind, nudge, islandId));

    /// <summary>A save succeeded: what was added is now saved. Publishes it unless a commit is still to come.</summary>
    internal void OnSaved(bool commitPending)
    {
        PushEvent[] toPublish;
        lock (_gate)
        {
            _saved.UnionWith(_pending);
            _pending.Clear();
            if (commitPending)
            {
                return;
            }

            toPublish = [.. _saved];
            _saved.Clear();
        }

        Publish(toPublish);
    }

    /// <summary>For writes that bypass <c>SaveChanges</c> (<c>ExecuteUpdate</c>): publishes what was added, now.</summary>
    internal void PublishNow() => OnSaved(commitPending: false);

    /// <summary>The unit of work committed: publishes what its saves collected.</summary>
    internal void OnCommitted()
    {
        PushEvent[] toPublish;
        lock (_gate)
        {
            toPublish = [.. _saved];
            _saved.Clear();
        }

        Publish(toPublish);
    }

    /// <summary>The unit of work was rolled back: drops everything.</summary>
    internal void OnRolledBack()
    {
        lock (_gate)
        {
            _pending.Clear();
            _saved.Clear();
        }
    }

    private void Publish(PushEvent[] events)
    {
        var bus = Bus;
        if (bus is null)
        {
            return;
        }

        foreach (var pushEvent in events)
        {
            bus.Publish(pushEvent);
        }
    }
}
