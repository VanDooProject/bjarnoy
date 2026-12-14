namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// The settlement scheduler's logic for tests and tools: scans a world and settles everything due in it now, without the
/// hosted loop (<see cref="DueScheduler{TSource}"/>) being involved.
/// </summary>
public sealed class SettlementDueService(DueEngine<SettlementDueSource> engine)
{
    /// <summary>Settles every due item of <paramref name="worldId"/> at the world's game time now (nothing in a paused world).</summary>
    /// <returns>How many items were settled.</returns>
    public Task<int> ProcessWorldAsync(Guid worldId, CancellationToken cancellationToken = default) =>
        engine.ProcessWorldAsync(worldId, cancellationToken);
}
