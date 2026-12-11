using System.Diagnostics.Metrics;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>Metrics of the push channel, under the meter <see cref="MeterName"/>.</summary>
public static class PushMetrics
{
    public const string MeterName = "Bjarnoy.Push";

    private static readonly Meter Meter = new(MeterName);

    private static int _openStreams;

    private static readonly Counter<long> Published =
        Meter.CreateCounter<long>("bjarnoy.push.events_published", description: "Push events handed to the bus.");

    private static readonly Counter<long> Dropped =
        Meter.CreateCounter<long>("bjarnoy.push.events_dropped", description: "Events replaced by a resync because a subscriber fell behind.");

    // Kept alive by the static field: a gauge that is garbage-collected stops reporting.
    private static readonly ObservableGauge<int> OpenStreamsGauge =
        Meter.CreateObservableGauge("bjarnoy.push.open_streams", () => Volatile.Read(ref _openStreams), description: "Event streams currently subscribed.");

    public static int OpenStreams => Volatile.Read(ref _openStreams);

    internal static void StreamOpened() => Interlocked.Increment(ref _openStreams);

    internal static void StreamClosed() => Interlocked.Decrement(ref _openStreams);

    internal static void EventPublished(PushKind kind) =>
        Published.Add(1, new KeyValuePair<string, object?>("kind", PushKindNames.ToWire(kind)));

    internal static void EventDropped() => Dropped.Add(1);

    
}
