using System.Collections.Concurrent;
using Bjarnoy.Infrastructure.Push;

namespace Bjarnoy.TestSupport;

/// <summary>An <see cref="IEventBus"/> that remembers what was published and still delivers it, for tests that assert on it.</summary>
public sealed class RecordingEventBus : IEventBus
{
    private readonly InProcessEventBus _inner = new();
    private readonly ConcurrentQueue<PushEvent> _published = new();

    /// <summary>Everything published since the last <see cref="Clear"/>, in order.</summary>
    public IReadOnlyList<PushEvent> Published => [.. _published];

    public void Clear() => _published.Clear();

    public void Publish(PushEvent pushEvent)
    {
        _published.Enqueue(pushEvent);
        _inner.Publish(pushEvent);
    }

    public IEventSubscription Subscribe(Guid worldId, string ownerId) => _inner.Subscribe(worldId, ownerId);

    /// <summary>The kinds published to <paramref name="ownerId"/> (directly, not as a broadcast) in <paramref name="worldId"/>.</summary>
    public IReadOnlyList<PushKind> KindsFor(Guid worldId, string ownerId) =>
        [.. _published.Where(e => e.WorldId == worldId && e.OwnerId == ownerId).Select(e => e.Kind).Distinct()];

    /// <summary>The kinds broadcast to the whole of <paramref name="worldId"/>.</summary>
    public IReadOnlyList<PushKind> BroadcastsIn(Guid worldId) =>
        [.. _published.Where(e => e.WorldId == worldId && e.OwnerId is null).Select(e => e.Kind).Distinct()];
}
