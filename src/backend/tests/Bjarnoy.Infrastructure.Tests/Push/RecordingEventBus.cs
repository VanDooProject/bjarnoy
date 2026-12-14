using System.Collections.Concurrent;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;

namespace Bjarnoy.TestSupport;

/// <summary>An <see cref="IEventBus"/> that remembers what was published and still hands it to the bus it decorates, for tests that assert on it.</summary>
/// <remarks>
/// What is recorded is what was published, before the bus' broadcast throttle; subscribers see the throttled stream, as in
/// production.
/// </remarks>
public sealed class RecordingEventBus : IEventBus
{
    private readonly IEventBus _inner;
    private readonly ConcurrentQueue<PushEvent> _published = new();

    /// <summary>Decorates <paramref name="inner"/>, the bus the application registered.</summary>
    public RecordingEventBus(IEventBus inner) => _inner = inner;

    /// <summary>Decorates a new in-process bus.</summary>
    public RecordingEventBus(TimeProvider? timeProvider = null, DueNudges? nudges = null)
        : this(new InProcessEventBus(timeProvider, nudges))
    {
    }

    /// <summary>Everything published since the last <see cref="Clear"/>, in order.</summary>
    public IReadOnlyList<PushEvent> Published => [.. _published];

    public void Clear() => _published.Clear();

    public void Publish(PushEvent pushEvent)
    {
        _published.Enqueue(pushEvent);
        _inner.Publish(pushEvent);
    }

    public IEventSubscription Subscribe(Guid worldId, string ownerId, IReadOnlySet<Guid> islands, IReadOnlySet<Guid>? pendingIslands = null) =>
        _inner.Subscribe(worldId, ownerId, islands, pendingIslands);

    /// <summary>The kinds published to <paramref name="ownerId"/> (directly, not as a broadcast) in <paramref name="worldId"/>.</summary>
    public IReadOnlyList<PushKind> KindsFor(Guid worldId, string ownerId) =>
        [.. _published.Where(e => e.WorldId == worldId && e.OwnerId == ownerId).Select(e => e.Kind).Distinct()];

    /// <summary>The kinds broadcast to the whole of <paramref name="worldId"/>.</summary>
    public IReadOnlyList<PushKind> BroadcastsIn(Guid worldId) =>
        [.. _published.Where(e => e.WorldId == worldId && e.OwnerId is null && e.IslandId is null).Select(e => e.Kind).Distinct()];

    /// <summary>The kinds broadcast to the subscribers of <paramref name="islandId"/> (an island broadcast) in <paramref name="worldId"/>.</summary>
    public IReadOnlyList<PushKind> IslandBroadcastsIn(Guid worldId, Guid islandId) =>
        [.. _published.Where(e => e.WorldId == worldId && e.OwnerId is null && e.IslandId == islandId).Select(e => e.Kind).Distinct()];
}
