using System.Runtime.CompilerServices;
using System.Threading.Channels;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// The bus of a single node: subscriptions live in this process. Each has a bounded queue; a subscriber that stops
/// reading never blocks a publisher, it just gets one <see cref="PushKind.Resync"/> in place of what it missed.
/// </summary>
public sealed class InProcessEventBus : IEventBus
{
    /// <summary>Events a subscription queues before it falls back to a resync.</summary>
    public const int SubscriberCapacity = 64;

    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, List<Subscription>> _byWorld = [];

    public void Publish(PushEvent pushEvent)
    {
        ArgumentNullException.ThrowIfNull(pushEvent);

        Subscription[] targets;
        lock (_gate)
        {
            if (!_byWorld.TryGetValue(pushEvent.WorldId, out var list))
            {
                PushMetrics.EventPublished(pushEvent.Kind);
                return;
            }

            targets = [.. list.Where(s => pushEvent.OwnerId is null || string.Equals(s.OwnerId, pushEvent.OwnerId, StringComparison.Ordinal))];
        }

        PushMetrics.EventPublished(pushEvent.Kind);
        foreach (var target in targets)
        {
            target.Offer(pushEvent);
        }
    }

    public IEventSubscription Subscribe(Guid worldId, string ownerId)
    {
        ArgumentException.ThrowIfNullOrEmpty(ownerId);

        var subscription = new Subscription(this, worldId, ownerId);
        lock (_gate)
        {
            if (!_byWorld.TryGetValue(worldId, out var list))
            {
                _byWorld[worldId] = list = [];
            }

            list.Add(subscription);
        }

        PushMetrics.StreamOpened();
        return subscription;
    }

    private void Remove(Subscription subscription)
    {
        lock (_gate)
        {
            if (_byWorld.TryGetValue(subscription.WorldId, out var list) && list.Remove(subscription) && list.Count == 0)
            {
                _byWorld.Remove(subscription.WorldId);
            }
        }

        PushMetrics.StreamClosed();
    }

    private sealed class Subscription : IEventSubscription
    {
        /// <summary>Queued in place of dropped events; recognised by reference.</summary>
        private static readonly PushEvent OverflowMarker = new(Guid.Empty, null, PushKind.Resync);

        private readonly InProcessEventBus _bus;

        // One slot beyond the capacity holds the overflow marker, so writing it can never fail.
        private readonly Channel<PushEvent> _channel = Channel.CreateBounded<PushEvent>(
            new BoundedChannelOptions(SubscriberCapacity + 1)
            {
                SingleReader = true,
                FullMode = BoundedChannelFullMode.Wait,
            });

        private int _queued;
        private int _overflowed;
        private int _disposed;

        public Subscription(InProcessEventBus bus, Guid worldId, string ownerId)
        {
            _bus = bus;
            WorldId = worldId;
            OwnerId = ownerId;
        }

        public Guid WorldId { get; }

        public string OwnerId { get; }

        public void Offer(PushEvent pushEvent)
        {
            // Reserve a place first, atomically: two publishers cannot both take the last one. The channel has one slot
            // more than the capacity, so the overflow marker always finds room.
            if (Interlocked.Increment(ref _queued) > SubscriberCapacity)
            {
                Interlocked.Decrement(ref _queued);
                PushMetrics.EventDropped();
                if (Interlocked.Exchange(ref _overflowed, 1) == 0 && !_channel.Writer.TryWrite(OverflowMarker))
                {
                    // Only a completed channel refuses the write; the next overflow must be able to try again.
                    Volatile.Write(ref _overflowed, 0);
                }

                return;
            }

            if (!_channel.Writer.TryWrite(pushEvent))
            {
                Interlocked.Decrement(ref _queued);
            }
        }

        public async IAsyncEnumerable<PushEvent> ReadAllAsync([EnumeratorCancellation] CancellationToken cancellationToken)
        {
            var reader = _channel.Reader;
            while (await reader.WaitToReadAsync(cancellationToken).ConfigureAwait(false))
            {
                while (reader.TryRead(out var item))
                {
                    if (ReferenceEquals(item, OverflowMarker))
                    {
                        Volatile.Write(ref _overflowed, 0);
                        yield return new PushEvent(WorldId, OwnerId, PushKind.Resync);
                    }
                    else
                    {
                        Interlocked.Decrement(ref _queued);
                        yield return item;
                    }
                }
            }
        }

        public void Close() => _channel.Writer.TryComplete();

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 1)
            {
                return;
            }

            _channel.Writer.TryComplete();
            _bus.Remove(this);
        }
    }
}
