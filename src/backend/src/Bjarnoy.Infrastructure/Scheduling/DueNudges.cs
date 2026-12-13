using System.Threading.Channels;
using Bjarnoy.Infrastructure.Push;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// What a due scheduler is told when something it may have indexed changed: <see cref="FullWorld"/> for a resync or a broadcast that
/// moves what other realms see (trade, camps), otherwise the realms (<see cref="Owners"/>) whose own events were published.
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
    public static bool Nudges(PushKind kind) => kind is not (PushKind.Reports or PushKind.Renown or PushKind.ForeignArmies or PushKind.Fog);

    /// <summary>Whether a broadcast of this kind makes the schedulers rescan the whole world: what it announces is not one realm's.</summary>
    public static bool NudgesWholeWorld(PushKind kind) => kind is PushKind.Trade or PushKind.Camps or PushKind.Resync;

    /// <param name="accepts">
    /// Which kinds this scheduler indexes something for (all, when null): the army events say nothing about settlement due times.
    /// </param>
    /// <param name="wholeWorld">
    /// Which broadcasts make this scheduler rescan the whole world (<see cref="NudgesWholeWorld"/> when null): the army scheduler also
    /// needs the world settlements one, a wall completed by one player stands in the way of another player's army.
    /// </param>
    public DueNudgeSubscription Subscribe(Func<PushKind, bool>? accepts = null, Func<PushKind, bool>? wholeWorld = null)
    {
        var subscription = new DueNudgeSubscription(this, accepts, wholeWorld ?? NudgesWholeWorld);
        lock (_gate)
        {
            _subscriptions.Add(subscription);
        }

        return subscription;
    }

    /// <summary>
    /// An owner event rescans that owner, a resync or a trade or camps broadcast the whole world. The other broadcasts (a world
    /// settlements one) say nothing the owner events that go with them do not: they nudge nobody.
    /// </summary>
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

        foreach (var target in targets)
        {
            if (!target.Accepts(pushEvent.Kind))
            {
                continue;
            }

            var full = pushEvent.Kind == PushKind.Resync || (pushEvent.OwnerId is null && target.NudgesWholeWorld(pushEvent.Kind));
            if (full || pushEvent.OwnerId is not null)
            {
                target.Offer(pushEvent.WorldId, full ? null : pushEvent.OwnerId);
            }
        }
    }

    /// <summary>
    /// Every scheduler rescans every world: what a node does after its bus listener lost its connection and may have missed any
    /// event. Still held to the scan interval by the engine, like any whole-world nudge.
    /// </summary>
    public void NotifyAllWorlds()
    {
        DueNudgeSubscription[] targets;
        lock (_gate)
        {
            targets = [.. _subscriptions];
        }

        foreach (var target in targets)
        {
            target.OfferAllWorlds();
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

    // One auto-reset signal: set while something is pending, cleared by Drain, never counts how often it was set.
    private readonly Channel<bool> _signal = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite, SingleReader = true });

    private readonly Dictionary<Guid, (bool Full, HashSet<string> Owners)> _pending = [];
    private bool _allWorlds;
    private readonly Func<PushKind, bool>? _accepts;
    private readonly Func<PushKind, bool> _wholeWorld;

    internal DueNudgeSubscription(DueNudges owner, Func<PushKind, bool>? accepts, Func<PushKind, bool> wholeWorld)
    {
        _owner = owner;
        _accepts = accepts;
        _wholeWorld = wholeWorld;
    }

    internal bool NudgesWholeWorld(PushKind kind) => _wholeWorld(kind);

    internal bool Accepts(PushKind kind) => _accepts is null || _accepts(kind);

    /// <summary>Completes when something is pending (immediately when it already is).</summary>
    public async Task WaitAsync(CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (_pending.Count > 0 || _allWorlds)
            {
                return;
            }
        }

        await _signal.Reader.WaitToReadAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Takes what is pending, coalesced per world, and resets the signal.</summary>
    public IReadOnlyList<DueNudge> Drain() => Drain(out _);

    /// <summary>
    /// Takes what is pending, and whether <see cref="DueNudges.NotifyAllWorlds"/> asked for every world (the world entries then say
    /// nothing more than what is already included).
    /// </summary>
    public IReadOnlyList<DueNudge> Drain(out bool allWorlds)
    {
        lock (_gate)
        {
            allWorlds = _allWorlds;
            _allWorlds = false;
            var drained = _pending.Select(p => new DueNudge(p.Key, p.Value.Full, p.Value.Owners)).ToList();
            _pending.Clear();
            _signal.Reader.TryRead(out _);
            return drained;
        }
    }

    internal void OfferAllWorlds()
    {
        lock (_gate)
        {
            _allWorlds = true;
            _signal.Writer.TryWrite(true);
        }
    }

    internal void Offer(Guid worldId, string? ownerId)
    {
        lock (_gate)
        {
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
            _signal.Writer.TryWrite(true);
        }
    }

    public void Dispose()
    {
        _owner.Remove(this);
        _signal.Writer.TryComplete();
    }
}
