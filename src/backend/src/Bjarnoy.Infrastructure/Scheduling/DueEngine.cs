using Bjarnoy.Domain.Economy;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>The outcome of one <see cref="DueEngine{TSource}.IterateAsync"/>: how long to sleep, and why that long.</summary>
public sealed record DueIteration(TimeSpan Delay, DueWakeReason Reason, int Processed);

/// <summary>
/// The algorithm of a due scheduler for one <typeparamref name="TSource"/>: an index of the due items of every world (rebuilt
/// by a scan, kept up to date by owner rescans), the settling of what is due, and the answer to "how long may I sleep".
/// <see cref="DueScheduler{TSource}"/> is only the loop around <see cref="IterateAsync"/>; tests call it, or
/// <see cref="ProcessWorldAsync"/>, directly.
/// </summary>
/// <remarks>
/// Time is the injected <see cref="TimeProvider"/> everywhere. Items are game instants: the world's clock turns them into wall
/// time, and a world whose clock freezes time (paused, maintenance) is skipped, a locked world is not (it still runs).
/// Each item is processed in its own scope, so it has its own database context and unit of work; a failing item or world never
/// stops the others.
/// </remarks>
public sealed class DueEngine<TSource>
    where TSource : class, IDueSource
{
    private readonly IServiceScopeFactory _scopes;
    private readonly DueNudgeSubscription _nudges;
    private readonly TimeProvider _time;
    private readonly DueSchedulerOptions _options;
    private readonly ILogger<DueEngine<TSource>> _logger;
    private readonly Dictionary<Guid, DueWorldState> _states = [];

    public DueEngine(
        IServiceScopeFactory scopes,
        DueNudges nudges,
        TimeProvider time,
        IOptions<DueSchedulerOptions> options,
        ILogger<DueEngine<TSource>> logger,
        string name,
        Func<PushKind, bool>? nudgeKinds = null,
        Func<PushKind, bool>? wholeWorldKinds = null)
    {
        _scopes = scopes;
        _nudges = nudges.Subscribe(nudgeKinds, wholeWorldKinds);
        _time = time;
        _options = options.Value;
        _logger = logger;
        Name = name;
    }

    /// <summary>The <c>scheduler</c> tag of this engine's metrics.</summary>
    public string Name { get; }

    /// <summary>The subscription the hosted loop waits on.</summary>
    internal DueNudgeSubscription Nudges => _nudges;

    /// <summary>One pass over every world: applies what was nudged, settles what is due, and says how long to sleep.</summary>
    public async Task<DueIteration> IterateAsync(CancellationToken cancellationToken)
    {
        var wall = _time.GetUtcNow();
        var worlds = await ListWorldsAsync(cancellationToken).ConfigureAwait(false);

        foreach (var gone in _states.Keys.Where(id => worlds.All(w => w.Id != id)).ToList())
        {
            _states.Remove(gone);
        }

        var nudges = _nudges.Drain(out var allWorlds).ToDictionary(n => n.WorldId);
        var delay = _options.WakeCap;
        var reason = DueWakeReason.Cap;
        var processed = 0;

        foreach (var world in worlds)
        {
            if (!_states.TryGetValue(world.Id, out var state))
            {
                _states[world.Id] = state = new DueWorldState();
            }

            if (allWorlds)
            {
                state.Apply(new DueNudge(world.Id, true, new HashSet<string>()));
            }
            else if (nudges.TryGetValue(world.Id, out var nudge))
            {
                state.Apply(nudge);
            }

            state.ReleaseDeferredScan(wall, _options.NudgeScanInterval);

            // Game time stands still: nothing becomes due. What was nudged waits in the state for the resume.
            if (world.Clock.FreezesTime)
            {
                continue;
            }

            try
            {
                processed += await RunWorldAsync(world, state, wall, cancellationToken).ConfigureAwait(false);

                var wait = state.WaitFor(world.Clock, _time.GetUtcNow());
                if (wait is { } w && w < delay)
                {
                    delay = w;
                    reason = DueWakeReason.Due;
                }

                // A rescan the nudges asked for is held back until the interval since the last full scan has passed.
                if (state.DeferredScanIn(_time.GetUtcNow(), _options.NudgeScanInterval) is { } held && held < delay)
                {
                    delay = held;
                    reason = DueWakeReason.Nudge;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
            {
                // The index of this world cannot be trusted any more: rebuild it from the database on the next pass.
                state.NeedsFullScan = true;
                SchedulingMetrics.Failure(Name, "world");
                _logger.LogError(ex, "Due scheduler {Scheduler} failed in world {WorldId}; will rebuild its index.", Name, world.Id);
            }
        }

        SchedulingMetrics.SetPending(Name, _states.Values.Sum(s => s.Items.Count));
        return new DueIteration(delay, reason, processed);
    }

    /// <summary>
    /// Scans <paramref name="worldId"/> from scratch and settles everything that is due now, once: what a test calls instead of
    /// waiting for the loop (and what a hosted scheduler's first pass is). A paused world does nothing.
    /// </summary>
    /// <returns>How many items were settled.</returns>
    public async Task<int> ProcessWorldAsync(Guid worldId, CancellationToken cancellationToken)
    {
        var world = (await ListWorldsAsync(cancellationToken).ConfigureAwait(false)).FirstOrDefault(w => w.Id == worldId);
        if (world is null || world.Clock.FreezesTime)
        {
            return 0;
        }

        var state = new DueWorldState();
        var settled = 0;

        // An item that settles leaves new ones behind (a completed order starts the next): go on until nothing is due.
        for (var pass = 0; pass < 100; pass++)
        {
            var before = settled;
            settled += await RunWorldAsync(world, state, _time.GetUtcNow(), cancellationToken).ConfigureAwait(false);
            if (settled == before || state.WaitFor(world.Clock, _time.GetUtcNow()) is not { } wait || wait > TimeSpan.Zero)
            {
                break;
            }
        }

        return settled;
    }

    private async Task<IReadOnlyList<DueWorld>> ListWorldsAsync(CancellationToken cancellationToken)
    {
        await using var scope = _scopes.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<IDueWorlds>().ListAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task<int> RunWorldAsync(DueWorld world, DueWorldState state, DateTimeOffset wall, CancellationToken cancellationToken)
    {
        var gameNow = world.Clock.ToGameTime(wall);

        // What the index already holds is settled first: a scan rebuilds it from the database, which for an item that only exists
        // in the index (a camp's next step is not stored anywhere) would drop it unannounced the moment it came due.
        var settled = await ProcessDueAsync(world, state, gameNow, wall, cancellationToken).ConfigureAwait(false);

        if (state.NeedsFullScan || wall - state.LastFullScan >= _options.ReconcileInterval)
        {
            var items = await ScanAsync(world.Id, null, gameNow, cancellationToken).ConfigureAwait(false);
            state.ReplaceAll(items, wall);
        }
        else
        {
            foreach (var owner in state.TakeOwnerScans())
            {
                var items = await ScanAsync(world.Id, owner, gameNow, cancellationToken).ConfigureAwait(false);
                state.ReplaceOwner(owner, items);
            }
        }

        return settled + await ProcessDueAsync(world, state, gameNow, wall, cancellationToken).ConfigureAwait(false);
    }

    private async Task<int> ProcessDueAsync(
        DueWorld world, DueWorldState state, DateTimeOffset gameNow, DateTimeOffset wall, CancellationToken cancellationToken)
    {
        var settled = 0;
        foreach (var item in state.Due(gameNow, wall, _options.MaxItemsPerWorld))
        {
            // An earlier item's rescan may have replaced or removed it, or backed it off.
            if (!state.Items.TryGetValue(item.Id, out var current) || current != item || state.IsBackedOff(item.Id, wall))
            {
                continue;
            }

            if (await ProcessItemAsync(world, state, item, gameNow, wall, cancellationToken).ConfigureAwait(false))
            {
                settled++;
            }
        }

        return settled;
    }

    private async Task<bool> ProcessItemAsync(
        DueWorld world, DueWorldState state, DueItem item, DateTimeOffset gameNow, DateTimeOffset wall, CancellationToken cancellationToken)
    {
        DueOutcome outcome;
        try
        {
            await using var scope = _scopes.CreateAsyncScope();
            var source = scope.ServiceProvider.GetRequiredService<TSource>();
            outcome = await source.ProcessAsync(world.Id, item, gameNow, cancellationToken).ConfigureAwait(false);
        }
        catch (ConcurrentUpdateException ex)
        {
            SchedulingMetrics.Conflict(Name, item.Kind);
            state.BackOff(item.Id, wall, _options);
            _logger.LogInformation(ex, "Due {Kind} {Key} in world {WorldId} lost a write race; will retry.", item.Kind, item.Key, world.Id);
            return false;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            SchedulingMetrics.Failure(Name, item.Kind);
            state.BackOff(item.Id, wall, _options);
            _logger.LogError(ex, "Due {Kind} {Key} in world {WorldId} failed; will retry.", item.Kind, item.Key, world.Id);
            return false;
        }

        if (outcome.Settled)
        {
            SchedulingMetrics.ItemSettled(Name, item.Kind, gameNow - item.DueAt);
        }

        // What follows the item: given by the source, else read back from the database for its owner (or the world).
        state.Remove(item.Id);
        try
        {
            if (outcome.Replacement is { } replacement)
            {
                state.Add(replacement);
            }
            else if (item.OwnerId is { } owner)
            {
                state.ReplaceOwner(owner, await ScanAsync(world.Id, owner, gameNow, cancellationToken).ConfigureAwait(false));
            }
            else
            {
                state.ReplaceAll(await ScanAsync(world.Id, null, gameNow, cancellationToken).ConfigureAwait(false), wall);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            state.NeedsFullScan = true;
            SchedulingMetrics.Failure(Name, item.Kind);
            _logger.LogError(ex, "Due {Kind} {Key} in world {WorldId}: rescan failed; will rebuild the index.", item.Kind, item.Key, world.Id);
            return outcome.Settled;
        }

        // The predictor and the settle disagree when the item is still due after it was settled: wait before trying again.
        if (state.Items.TryGetValue(item.Id, out var again) && again.DueAt <= gameNow)
        {
            SchedulingMetrics.ItemStuck(Name, item.Kind);
            state.BackOff(item.Id, wall, _options);
            _logger.LogWarning("Due {Kind} {Key} in world {WorldId} is still due after settling; backing off.", item.Kind, item.Key, world.Id);
        }
        else
        {
            state.ClearBackoff(item.Id);
        }

        return outcome.Settled;
    }

    private async Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        var started = _time.GetTimestamp();
        await using var scope = _scopes.CreateAsyncScope();
        var items = await scope.ServiceProvider.GetRequiredService<TSource>()
            .ScanAsync(worldId, ownerId, gameNow, cancellationToken).ConfigureAwait(false);
        SchedulingMetrics.Scanned(Name, ownerId is null ? "full" : "owner", _time.GetElapsedTime(started));
        return items;
    }
}

/// <summary>What the engine knows about one world: the indexed items, what is waiting to be rescanned, and the backoffs.</summary>
internal sealed class DueWorldState
{
    private readonly HashSet<string> _ownerScans = [];
    private readonly Dictionary<string, (int Attempts, DateTimeOffset Until)> _backoffs = [];

    public Dictionary<string, DueItem> Items { get; } = [];

    public bool NeedsFullScan { get; set; } = true;

    public DateTimeOffset LastFullScan { get; private set; }

    private bool _scanDeferred;

    public void Apply(DueNudge nudge)
    {
        if (nudge.FullWorld)
        {
            // Held back (and folded into one) while the last full scan is younger than the nudge interval: see ReleaseDeferredScan.
            _scanDeferred = true;
        }
        else if (!NeedsFullScan)
        {
            _ownerScans.UnionWith(nudge.Owners);
        }
    }

    /// <summary>Turns a nudged full scan into a due one when the last full scan is at least <paramref name="interval"/> old.</summary>
    public void ReleaseDeferredScan(DateTimeOffset wall, TimeSpan interval)
    {
        if (_scanDeferred && wall - LastFullScan >= interval)
        {
            _scanDeferred = false;
            NeedsFullScan = true;
            _ownerScans.Clear();
        }
    }

    /// <summary>How long until a held-back full scan may run, or <see langword="null"/> when none is held back.</summary>
    public TimeSpan? DeferredScanIn(DateTimeOffset wall, TimeSpan interval) =>
        _scanDeferred ? TimeSpan.FromTicks(Math.Max(0, (LastFullScan + interval - wall).Ticks)) : null;

    public IReadOnlyList<string> TakeOwnerScans()
    {
        var owners = _ownerScans.ToList();
        _ownerScans.Clear();
        return owners;
    }

    public void ReplaceAll(IReadOnlyList<DueItem> items, DateTimeOffset wall)
    {
        Items.Clear();
        Add(items);
        NeedsFullScan = false;
        LastFullScan = wall;
        _ownerScans.Clear();
        _scanDeferred = false;
        _backoffs.Keys.Where(k => !Items.ContainsKey(k)).ToList().ForEach(k => _backoffs.Remove(k));
    }

    public void ReplaceOwner(string owner, IReadOnlyList<DueItem> items)
    {
        foreach (var id in Items.Where(i => i.Value.OwnerId == owner).Select(i => i.Key).ToList())
        {
            Items.Remove(id);
        }

        Add(items);
    }

    public void Add(IEnumerable<DueItem> items)
    {
        foreach (var item in items)
        {
            Items[item.Id] = item;
        }
    }

    public void Remove(string id) => Items.Remove(id);

    public IReadOnlyList<DueItem> Due(DateTimeOffset gameNow, DateTimeOffset wall, int max) =>
    [
        .. Items.Values
            .Where(i => i.DueAt <= gameNow && !IsBackedOff(i.Id, wall))
            .OrderBy(i => i.DueAt).ThenBy(i => i.Kind, StringComparer.Ordinal).ThenBy(i => i.Key, StringComparer.Ordinal)
            .Take(max),
    ];

    public bool IsBackedOff(string id, DateTimeOffset wall) => _backoffs.TryGetValue(id, out var b) && b.Until > wall;

    public void BackOff(string id, DateTimeOffset wall, DueSchedulerOptions options)
    {
        var attempts = _backoffs.TryGetValue(id, out var b) ? b.Attempts + 1 : 1;
        var delay = TimeSpan.FromTicks(Math.Min(options.MaxBackoff.Ticks, options.MinBackoff.Ticks * (1L << Math.Min(attempts - 1, 20))));
        _backoffs[id] = (attempts, wall + delay);
    }

    public void ClearBackoff(string id) => _backoffs.Remove(id);

    /// <summary>
    /// How long until something is due, in wall time: zero when an item is due now (or was left over by the per-pass cap),
    /// <see langword="null"/> when nothing is indexed.
    /// </summary>
    public TimeSpan? WaitFor(GameClock clock, DateTimeOffset wall)
    {
        TimeSpan? best = null;
        foreach (var item in Items.Values)
        {
            if (clock.ToWallTime(item.DueAt) is not { } at)
            {
                return null;
            }

            if (_backoffs.TryGetValue(item.Id, out var b) && b.Until > at)
            {
                at = b.Until;
            }

            var wait = at - wall;
            if (wait < TimeSpan.Zero)
            {
                wait = TimeSpan.Zero;
            }

            if (best is null || wait < best)
            {
                best = wait;
            }
        }

        return best;
    }
}
