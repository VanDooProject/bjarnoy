namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>Timing of the due schedulers; the defaults are the production values.</summary>
public sealed class DueSchedulerOptions
{
    public const string SectionName = "DueSchedulers";

    /// <summary>Whether the hosted loops run. Tests that drive <c>ProcessWorldAsync</c> by hand turn it off.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>The longest a scheduler sleeps: it re-reads the world list and the clocks at least this often.</summary>
    public TimeSpan WakeCap { get; set; } = TimeSpan.FromSeconds(30);

    /// <summary>How often a world's index is rebuilt from the database, whatever was nudged (index hygiene, not a client poll).</summary>
    public TimeSpan ReconcileInterval { get; set; } = TimeSpan.FromMinutes(10);

    /// <summary>The shortest time between two full scans of a world that nudges asked for (the reconcile scan is not counted against it).</summary>
    public TimeSpan NudgeScanInterval { get; set; } = TimeSpan.FromSeconds(10);

    /// <summary>The most items of one world processed in one iteration.</summary>
    public int MaxItemsPerWorld { get; set; } = 200;

    /// <summary>The first wait after an item failed, conflicted or did not go away; doubled per attempt.</summary>
    public TimeSpan MinBackoff { get; set; } = TimeSpan.FromSeconds(5);

    /// <summary>The longest wait after repeated failures.</summary>
    public TimeSpan MaxBackoff { get; set; } = TimeSpan.FromMinutes(5);
}
