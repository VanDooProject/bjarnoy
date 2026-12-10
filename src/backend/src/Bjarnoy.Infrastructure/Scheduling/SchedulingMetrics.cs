using System.Collections.Concurrent;
using System.Diagnostics.Metrics;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>Metrics of the due schedulers, under the meter <see cref="MeterName"/>; every series is tagged <c>scheduler</c>.</summary>
public static class SchedulingMetrics
{
    public const string MeterName = "Bjarnoy.Scheduling";

    private static readonly Meter Meter = new(MeterName);
    private static readonly ConcurrentDictionary<string, int> PendingByScheduler = new(StringComparer.Ordinal);

    private static readonly Counter<long> Settled =
        Meter.CreateCounter<long>("bjarnoy.due.settled", description: "Due items a scheduler settled, by kind.");

    private static readonly Histogram<double> Lag =
        Meter.CreateHistogram<double>("bjarnoy.due.lag", unit: "s", description: "Game seconds between an item's due instant and its being settled.");

    private static readonly Counter<long> Conflicts =
        Meter.CreateCounter<long>("bjarnoy.due.conflicts", description: "Items that lost a write race beyond the unit of work's retries.");

    private static readonly Counter<long> Failures =
        Meter.CreateCounter<long>("bjarnoy.due.failures", description: "Items, scans or worlds that failed with an error.");

    private static readonly Counter<long> Stuck =
        Meter.CreateCounter<long>("bjarnoy.due.stuck", description: "Items still due after they were settled: predictor and settle disagree.");

    private static readonly Histogram<double> ScanDuration =
        Meter.CreateHistogram<double>("bjarnoy.due.scan_duration", unit: "s", description: "Time of a scan for due items, by scope (full or owner).");

    private static readonly Counter<long> Wakeups =
        Meter.CreateCounter<long>("bjarnoy.due.wakeups", description: "Why a scheduler woke: due (an item's time), cap (the sleep limit), nudge (an event).");

    private static readonly Counter<long> SightPublishedCounter =
        Meter.CreateCounter<long>("bjarnoy.sight.published", description: "Push events the sight items published, by kind (sight, seen, explore, vision).");

    // Kept alive by the static field: a gauge that is garbage-collected stops reporting.
    private static readonly ObservableGauge<int> PendingGauge = Meter.CreateObservableGauge(
        "bjarnoy.due.pending",
        () => PendingByScheduler.Select(p => new Measurement<int>(p.Value, new KeyValuePair<string, object?>("scheduler", p.Key))),
        description: "Items indexed and waiting to become due.");

    internal static void ItemSettled(string scheduler, string kind, TimeSpan lag)
    {
        Settled.Add(1, Tag(scheduler), new KeyValuePair<string, object?>("kind", kind));
        Lag.Record(Math.Max(0, lag.TotalSeconds), Tag(scheduler), new KeyValuePair<string, object?>("kind", kind));
    }

    internal static void SightPublished(string kind, int events) =>
        SightPublishedCounter.Add(events, new KeyValuePair<string, object?>("kind", kind));

    internal static void Conflict(string scheduler, string kind) =>
        Conflicts.Add(1, Tag(scheduler), new KeyValuePair<string, object?>("kind", kind));

    internal static void Failure(string scheduler, string kind) =>
        Failures.Add(1, Tag(scheduler), new KeyValuePair<string, object?>("kind", kind));

    internal static void ItemStuck(string scheduler, string kind) =>
        Stuck.Add(1, Tag(scheduler), new KeyValuePair<string, object?>("kind", kind));

    internal static void Scanned(string scheduler, string scope, TimeSpan elapsed) =>
        ScanDuration.Record(elapsed.TotalSeconds, Tag(scheduler), new KeyValuePair<string, object?>("scope", scope));

    internal static void Woke(string scheduler, DueWakeReason reason) =>
        Wakeups.Add(1, Tag(scheduler), new KeyValuePair<string, object?>("reason", reason.ToString().ToLowerInvariant()));

    internal static void SetPending(string scheduler, int count) => PendingByScheduler[scheduler] = count;

    private static KeyValuePair<string, object?> Tag(string scheduler) => new("scheduler", scheduler);
}

/// <summary>Why a scheduler's wait ended.</summary>
public enum DueWakeReason
{
    /// <summary>An item's due instant.</summary>
    Due,

    /// <summary>The sleep limit.</summary>
    Cap,

    /// <summary>An event was published.</summary>
    Nudge,
}
