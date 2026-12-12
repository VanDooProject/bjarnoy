using Bjarnoy.Domain.Economy;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// One thing that becomes due at a game instant, as a <see cref="IDueSource"/> found it.
/// </summary>
/// <param name="Kind">What is due (<c>build</c>, <c>train</c>, ...): the metrics tag and the source's dispatch.</param>
/// <param name="Key">Identifies the item within its kind (an order, building or offer id).</param>
/// <param name="DueAt">The game instant it becomes due.</param>
/// <param name="OwnerId">The realm it belongs to (what an owner event rescans); <see langword="null"/> for world-level items.</param>
/// <param name="RefId">The settlement (or other row) the source settles to process it.</param>
public sealed record DueItem(string Kind, string Key, DateTimeOffset DueAt, string? OwnerId = null, Guid? RefId = null)
{
    /// <summary>The identity of the item inside a world's index.</summary>
    public string Id => $"{Kind}:{Key}";
}

/// <summary>What processing one due item did: whether it settled something, and the items that replace it.</summary>
/// <param name="Settled">Something was written or published. False when somebody else (a request) settled it first.</param>
/// <param name="Replacement">
/// The items the processed one is followed by, when the source can say so without a scan; <see langword="null"/> makes the
/// scheduler rescan the item's owner (or the whole world for a world-level item).
/// </param>
public sealed record DueOutcome(bool Settled, IReadOnlyList<DueItem>? Replacement = null);

/// <summary>A world as the scheduler needs to see it: its id and its clock.</summary>
public sealed record DueWorld(Guid Id, GameClock Clock);

/// <summary>
/// What a due scheduler schedules (<c>docs/tech/backend.md</c>, "Due schedulers"): finds the items that will become due and
/// settles one when its time has come. Resolved from a fresh scope for every call, so it may hold scoped services (the
/// database context) and keeps no state of its own.
/// </summary>
public interface IDueSource
{
    /// <summary>
    /// Every item of <paramref name="worldId"/> that will become due, or only the ones of <paramref name="ownerId"/> (never the
    /// world-level items then) when it is given. The cost of this is what an owner event or a nudge pays: keep it a handful of
    /// projection queries, no tracked entities. <paramref name="gameNow"/> is the instant the engine has settled up to (its own
    /// clock reading of this pass, not the one at the end of the scan): whatever falls after it is still ahead and must be found as an
    /// item, even when the scan itself runs later.
    /// </summary>
    Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId, DateTimeOffset gameNow, CancellationToken cancellationToken);

    /// <summary>
    /// Settles <paramref name="item"/> at <paramref name="gameNow"/> through the code the request paths use, so the two cannot
    /// disagree, and publishes what changed. Runs in its own unit of work; losing a write race to a request is not an error
    /// (the loser re-runs against fresh state and finds nothing due).
    /// </summary>
    Task<DueOutcome> ProcessAsync(Guid worldId, DueItem item, DateTimeOffset gameNow, CancellationToken cancellationToken);
}

/// <summary>The worlds a scheduler runs for.</summary>
public interface IDueWorlds
{
    Task<IReadOnlyList<DueWorld>> ListAsync(CancellationToken cancellationToken);
}
