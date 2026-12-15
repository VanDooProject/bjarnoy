using System.Runtime.CompilerServices;
using System.Threading.Channels;
using Bjarnoy.Infrastructure.Scheduling;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// The bus of a single node: subscriptions live in this process. Each has a bounded queue; a subscriber that stops
/// reading never blocks a publisher, it just gets one <see cref="PushKind.Resync"/> in place of what it missed.
/// </summary>
/// <remarks>
/// Two things happen here so that every publisher gets them: the due schedulers are nudged (<see cref="DueNudges"/>), and the
/// world broadcasts that clients answer with a large refetch are throttled per (world, kind), an island broadcast per (world, island, kind), and the <see cref="PushKind.ForeignArmies"/>
/// events per (world, owner): the first goes out at once, the ones that follow inside the window are folded into a single trailing
/// one at its end (<see cref="ThrottleFor"/>, <see cref="OwnerThrottleFor"/>). Other events addressed to one owner are never throttled.
/// Behind the pg_notify bus this is the receiving side: every node runs what it hears through its own copy, which is why the throttle
/// sits here and not with the publisher. That bus counts <c>events_published</c> itself (<paramref name="countPublished"/> false), once
/// per event in the cluster rather than once per node.
/// </remarks>
public sealed class InProcessEventBus(TimeProvider? timeProvider = null, DueNudges? nudges = null, bool countPublished = true) : IEventBus
{
    /// <summary>Events a subscription queues before it falls back to a resync.</summary>
    public const int SubscriberCapacity = 64;

    /// <summary>At most one <see cref="PushKind.WorldSettlements"/> or <see cref="PushKind.Claims"/> broadcast per world (or per island, for an island broadcast) in this window.</summary>
    public static readonly TimeSpan WorldSettlementsWindow = TimeSpan.FromSeconds(5);

    /// <summary>
    /// At most one <see cref="PushKind.Trade"/> broadcast per world in this window. Every offer posted, taken or withdrawn and every
    /// Longhouse that appears or changes level (the trade range) broadcasts it, and each one makes every player in the world read the
    /// board and both of their own lists: with 100 players the load benchmark saw about 19,000 of them in one run
    /// (<c>docs/tech/performance.md</c>). The parties' own trade events are addressed to them and not throttled.
    /// </summary>
    public static readonly TimeSpan TradeWindow = TimeSpan.FromSeconds(5);

    /// <summary>At most one <see cref="PushKind.Camps"/> broadcast per world (or per island, for an island broadcast) in this window.</summary>
    public static readonly TimeSpan CampsWindow = TimeSpan.FromSeconds(30);

    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, List<Subscription>> _byWorld = [];
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly DueNudges? _nudges = nudges;
    private readonly Dictionary<(Guid World, string? Owner, Guid? Island, PushKind Kind), Throttle> _throttles = [];

    /// <summary>The throttle window of a world broadcast of <paramref name="kind"/>, or null when it is not throttled.</summary>
    public static TimeSpan? ThrottleFor(PushKind kind) => kind switch
    {
        PushKind.WorldSettlements or PushKind.Claims => WorldSettlementsWindow,
        PushKind.Camps => CampsWindow,
        PushKind.Trade => TradeWindow,
        _ => null,
    };

    /// <summary>
    /// At most one <see cref="PushKind.ForeignArmies"/> event per (world, owner) in this window: every one makes the client read the armies
    /// (the cost grows with the world's armies), and an army crossing edges announces itself to everybody who sees it.
    /// </summary>
    public static readonly TimeSpan ForeignArmiesWindow = TimeSpan.FromSeconds(1);

    /// <summary>The throttle window of an event addressed to one owner, or null when such events of <paramref name="kind"/> are not throttled.</summary>
    public static TimeSpan? OwnerThrottleFor(PushKind kind) => kind == PushKind.ForeignArmies ? ForeignArmiesWindow : null;

    public void Publish(PushEvent pushEvent)
    {
        ArgumentNullException.ThrowIfNull(pushEvent);

        if (countPublished)
        {
            PushMetrics.EventPublished(pushEvent.Kind);
        }

        // The schedulers hear of every event, throttled or not, unless the publisher is a scheduler itself.
        if (pushEvent.Nudge)
        {
            _nudges?.Notify(pushEvent);
        }

        if ((pushEvent.OwnerId is null ? ThrottleFor(pushEvent.Kind) : OwnerThrottleFor(pushEvent.Kind)) is { } window)
        {
            PublishThrottled(pushEvent, window);
            return;
        }

        Deliver(pushEvent);
    }

    private void PublishThrottled(PushEvent pushEvent, TimeSpan window)
    {
        var key = (pushEvent.WorldId, pushEvent.OwnerId, ThrottleIsland(pushEvent), pushEvent.Kind);
        lock (_gate)
        {
            var now = _time.GetUtcNow();
            if (!_throttles.TryGetValue(key, out var throttle))
            {
                _throttles[key] = throttle = new Throttle();
            }

            if (throttle.Pending is not null)
            {
                // Folded into the trailing broadcast that is already scheduled.
                return;
            }

            if (throttle.LastSentAt is { } last && now - last < window)
            {
                var due = window - (now - last);
                throttle.Pending = pushEvent;
                throttle.Timer = _time.CreateTimer(_ => Trailing(key), null, due, Timeout.InfiniteTimeSpan);
                return;
            }

            throttle.LastSentAt = now;
        }

        Deliver(pushEvent);
    }

    /// <summary>The island that keys the throttle: an island broadcast folds per island, everything else per (world, owner).</summary>
    private static Guid? ThrottleIsland(PushEvent pushEvent) => pushEvent.OwnerId is null ? pushEvent.IslandId : null;

    private void Trailing((Guid World, string? Owner, Guid? Island, PushKind Kind) key)
    {
        PushEvent? toSend;
        lock (_gate)
        {
            if (!_throttles.TryGetValue(key, out var throttle) || throttle.Pending is null)
            {
                return;
            }

            toSend = throttle.Pending;
            throttle.Pending = null;
            throttle.Timer?.Dispose();
            throttle.Timer = null;
            throttle.LastSentAt = _time.GetUtcNow();
        }

        Deliver(toSend);
    }

    /// <summary>
    /// Offers every open subscription a <see cref="PushKind.Resync"/> at once, bypassing the throttle: for when this node may have
    /// missed events (the listener of the pg_notify bus lost its connection).
    /// </summary>
    public void ResyncAll()
    {
        Subscription[] targets;
        lock (_gate)
        {
            targets = [.. _byWorld.Values.SelectMany(list => list)];
        }

        foreach (var target in targets)
        {
            target.Offer(new PushEvent(target.WorldId, target.OwnerId, PushKind.Resync));
        }
    }

    private void Deliver(PushEvent pushEvent)
    {
        Subscription[] targets;
        lock (_gate)
        {
            if (!_byWorld.TryGetValue(pushEvent.WorldId, out var list))
            {
                return;
            }

            targets = [.. list.Where(s => s.Receives(pushEvent))];
        }

        if (targets.Length == 0)
        {
            return;
        }

        PushMetrics.EventDelivered(pushEvent.Kind);

        foreach (var target in targets)
        {
            target.Offer(pushEvent);
        }
    }

    public IEventSubscription Subscribe(Guid worldId, string ownerId, IReadOnlySet<Guid> islands, IReadOnlySet<Guid>? pendingIslands = null)
    {
        ArgumentException.ThrowIfNullOrEmpty(ownerId);
        ArgumentNullException.ThrowIfNull(islands);

        var subscription = new Subscription(this, worldId, ownerId, islands, pendingIslands);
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

    private sealed class Throttle
    {
        public DateTimeOffset? LastSentAt { get; set; }

        public PushEvent? Pending { get; set; }

        public ITimer? Timer { get; set; }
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

        // Guards _islands, _pending and _held: Receives runs on publisher threads, ResolvePending on the stream's.
        private readonly Lock _state = new();
        private readonly HashSet<Guid> _islands;
        private HashSet<Guid>? _pending;
        private readonly List<PushEvent> _held = [];

        public Subscription(InProcessEventBus bus, Guid worldId, string ownerId, IReadOnlySet<Guid> islands, IReadOnlySet<Guid>? pendingIslands)
        {
            _bus = bus;
            WorldId = worldId;
            OwnerId = ownerId;
            _islands = [.. islands];
            if (pendingIslands is { Count: > 0 })
            {
                _pending = [.. pendingIslands.Where(island => !_islands.Contains(island))];
            }
        }

        /// <summary>
        /// An owner event reaches its owner; a world broadcast everyone; an island broadcast (no owner, an island) only those
        /// holding the island.
        /// </summary>
        public bool Receives(PushEvent pushEvent)
        {
            if (pushEvent.OwnerId is { } owner)
            {
                return string.Equals(OwnerId, owner, StringComparison.Ordinal);
            }

            if (pushEvent.IslandId is not { } island)
            {
                return true;
            }

            lock (_state)
            {
                return _islands.Contains(island) || (_pending?.Contains(island) ?? false);
            }
        }

        public Guid WorldId { get; }

        public string OwnerId { get; }

        public void Offer(PushEvent pushEvent)
        {
            // Reserve a place first, atomically: two publishers cannot both take the last one. The channel has one slot
            // more than the capacity, so the overflow marker always finds room. A held event keeps its place too.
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

            lock (_state)
            {
                if (pushEvent.OwnerId is null && pushEvent.IslandId is { } island && _pending?.Contains(island) == true)
                {
                    _held.Add(pushEvent);
                    return;
                }

                // Inside the lock so that a resolve cannot release held events after a newer one.
                if (!_channel.Writer.TryWrite(pushEvent))
                {
                    Interlocked.Decrement(ref _queued);
                }
            }
        }

        public void ResolvePending(IReadOnlySet<Guid> validated)
        {
            ArgumentNullException.ThrowIfNull(validated);

            lock (_state)
            {
                if (_pending is null)
                {
                    return;
                }

                _pending = null;
                _islands.UnionWith(validated);
                var held = _held.ToArray();
                _held.Clear();
                foreach (var pushEvent in held)
                {
                    if (pushEvent.IslandId is { } island && validated.Contains(island) && _channel.Writer.TryWrite(pushEvent))
                    {
                        continue;
                    }

                    // Dropped (an island the subscriber may not have, or a closed channel): give its place back.
                    Interlocked.Decrement(ref _queued);
                }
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

            lock (_state)
            {
                _pending = null;
                _held.Clear();
            }

            _channel.Writer.TryComplete();
            _bus.Remove(this);
        }
    }
}
