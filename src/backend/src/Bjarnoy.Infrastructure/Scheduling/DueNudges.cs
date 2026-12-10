using Bjarnoy.Infrastructure.Push;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// What a due scheduler is told when something it may have indexed changed: <see cref="FullWorld"/> for a world broadcast (or a
/// resync), otherwise the realms (<see cref="Owners"/>) whose own events were published.
/// </summary>
public sealed record DueNudge(Guid WorldId, bool FullWorld, IReadOnlySet<string> Owners);

/// <summary>
/// The wake-up line between the event bus and the due schedulers (<c>docs/tech/backend.md</c>, "Due schedulers"). The bus calls
/// <see cref="Notify"/> for every event it publishes; every scheduler holds its own <see cref="DueNudgeSubscription"/>, which
/// coalesces what arrived while the scheduler was busy: one entry per world, an owner set, or "the whole world".
/// </summary>
public sealed class DueNudges
{
    private readonly Lock _gate = new();
    private readonly List<DueNudgeSubscription> _subscriptions = [];

    /// <summary>Whether an event of this kind can change what a scheduler has indexed (the others are about reading, not due times).</summary>
    public static bool Nudges(PushKind kind) => kind is not (PushKind.Reports or PushKind.Renown or PushKind.ForeignArmies);

    public DueNudgeSubscription Subscribe()
    {
        var subscription = new DueNudgeSubscription(this);
        lock (_gate)
        {
            _subscriptions.Add(subscription);
        }

        return subscription;
    }

    /// <summary>An owner event rescans that owner, a broadcast (or a resync) the whole world.</summary>
    public void Notify(PushEvent pushEvent)
    {
        ArgumentNullException.ThrowIfNull(pushEvent);
        if (!Nudges(pushEvent.Kind))
        {
            return;
        }

        DueNudgeSubscription[] targets;
        lock (_gate)
        {
            if (_subscriptions.Count == 0)
            {
                return;
            }

            targets = [.. _subscriptions];
        }

        var full = pushEvent.OwnerId is null || pushEvent.Kind == PushKind.Resync;
        foreach (var target in targets)
        {
            target.Offer(pushEvent.WorldId, full ? null : pushEvent.OwnerId);
        }
    }

    internal void Remove(DueNudgeSubscription subscription)
    {
        lock (_gate)
        {
            _subscriptions.Remove(subscription);
        }
    }
}

/// <summary>One scheduler's view of <see cref="DueNudges"/>. Disposing it unsubscribes.</summary>
public sealed class DueNudgeSubscription : IDisposable
{
    private readonly DueNudges _owner;
    private readonly Lock _gate = new();
    private readonly SemaphoreSlim _signal = new(0, int.MaxValue);
    private readonly Dictionary<Guid, (bool Full, HashSet<string> Owners)> _pending = [];

    internal DueNudgeSubscription(DueNudges owner) => _owner = owner;

    /// <summary>Completes when something is pending (immediately when it already is).</summary>
    public async Task WaitAsync(CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (_pending.Count > 0)
            {
                return;
            }
        }

        await _signal.WaitAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Takes what is pending, coalesced per world.</summary>
    public IReadOnlyList<DueNudge> Drain()
    {
        lock (_gate)
        {
            var drained = _pending.Select(p => new DueNudge(p.Key, p.Value.Full, p.Value.Owners)).ToList();
            _pending.Clear();
            return drained;
        }
    }

    internal void Offer(Guid worldId, string? ownerId)
    {
        bool wasEmpty;
        lock (_gate)
        {
            wasEmpty = _pending.Count == 0;
            if (!_pending.TryGetValue(worldId, out var entry))
            {
                entry = (false, []);
            }

            if (ownerId is null)
            {
                entry.Full = true;
                entry.Owners.Clear();
            }
            else if (!entry.Full)
            {
                entry.Owners.Add(ownerId);
            }

            _pending[worldId] = entry;
        }

        if (wasEmpty)
        {
            try
            {
                _signal.Release();
            }
            catch (ObjectDisposedException)
            {
                // The scheduler stopped between the notification and the wake-up.
            }
        }
    }

    public void Dispose()
    {
        _owner.Remove(this);
        _signal.Dispose();
    }
}
