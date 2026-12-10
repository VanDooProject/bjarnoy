using System.Diagnostics.Metrics;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>Metrics of the push channel, under the meter <see cref="MeterName"/>.</summary>
public static class PushMetrics
{
    public const string MeterName = "Bjarnoy.Push";

    private static readonly Meter Meter = new(MeterName);

    private static int _openStreams;
    private static int _sendQueue;
    private static int _listenersConnected;

    private static readonly Counter<long> Published =
        Meter.CreateCounter<long>("bjarnoy.push.events_published", description: "Push events handed to the bus.");

    private static readonly Counter<long> Dropped =
        Meter.CreateCounter<long>("bjarnoy.push.events_dropped", description: "Events replaced by a resync because a subscriber fell behind.");

    private static readonly Counter<long> Delivered =
        Meter.CreateCounter<long>("bjarnoy.push.events_delivered", description: "Events this node's bus handed to at least one local subscription (after the throttle); an event nobody here listens for is not counted.");

    private static readonly Counter<long> NotifySent =
        Meter.CreateCounter<long>("bjarnoy.push.notify_sent", description: "NOTIFY payloads sent.");

    private static readonly Counter<long> NotifyBytes =
        Meter.CreateCounter<long>("bjarnoy.push.notify_bytes", unit: "By", description: "Bytes of the NOTIFY payloads sent.");

    private static readonly Counter<long> NotifyFailures =
        Meter.CreateCounter<long>("bjarnoy.push.notify_failures", description: "Sends of NOTIFY payloads that failed.");

    private static readonly Counter<long> EventsLost =
        Meter.CreateCounter<long>("bjarnoy.push.events_lost", description: "Events dropped because the send queue was full (replaced by a resync).");

    private static readonly Counter<long> ListenerReconnects =
        Meter.CreateCounter<long>("bjarnoy.push.listener_reconnects", description: "Times the listener connected again after a failure.");

    private static readonly Counter<long> NotifyReceived =
        Meter.CreateCounter<long>("bjarnoy.push.notify_received", description: "NOTIFY payloads received.");

    private static readonly Counter<long> PayloadRejected =
        Meter.CreateCounter<long>("bjarnoy.push.payload_rejected", description: "Received payloads that could not be read.");

    private static readonly Histogram<double> NotifyLag =
        Meter.CreateHistogram<double>("bjarnoy.push.notify_lag", unit: "ms", description: "Time from the sender's stamp to receiving the NOTIFY.");

    // Kept alive by the static field: a gauge that is garbage-collected stops reporting.
    private static readonly ObservableGauge<int> OpenStreamsGauge =
        Meter.CreateObservableGauge("bjarnoy.push.open_streams", () => Volatile.Read(ref _openStreams), description: "Event streams currently subscribed.");

    private static readonly ObservableGauge<int> SendQueueGauge =
        Meter.CreateObservableGauge("bjarnoy.push.send_queue", () => Volatile.Read(ref _sendQueue), description: "Events waiting to be sent as NOTIFY.");

    private static readonly ObservableGauge<int> ListenerConnectedGauge =
        Meter.CreateObservableGauge("bjarnoy.push.listener_connected", () => Volatile.Read(ref _listenersConnected), description: "Listener connections currently up.");

    public static int OpenStreams => Volatile.Read(ref _openStreams);

    internal static void StreamOpened() => Interlocked.Increment(ref _openStreams);

    internal static void StreamClosed() => Interlocked.Decrement(ref _openStreams);

    internal static void EventPublished(PushKind kind) =>
        Published.Add(1, new KeyValuePair<string, object?>("kind", PushKindNames.ToWire(kind)));

    internal static void EventDropped() => Dropped.Add(1);

    internal static void EventDelivered(PushKind kind) =>
        Delivered.Add(1, new KeyValuePair<string, object?>("kind", PushKindNames.ToWire(kind)));

    internal static void SetSendQueue(int length) => Volatile.Write(ref _sendQueue, length);

    internal static void ListenerUp() => Interlocked.Increment(ref _listenersConnected);

    internal static void ListenerDown() => Interlocked.Decrement(ref _listenersConnected);

    internal static void Sent(int bytes)
    {
        NotifySent.Add(1);
        NotifyBytes.Add(bytes);
    }

    internal static void SendFailed() => NotifyFailures.Add(1);

    internal static void Lost(int events) => EventsLost.Add(events);

    internal static void Reconnected() => ListenerReconnects.Add(1);

    internal static void Received(bool self, double lagMs)
    {
        var origin = new KeyValuePair<string, object?>("origin", self ? "self" : "other");
        NotifyReceived.Add(1);
        NotifyLag.Record(lagMs, origin);
    }

    internal static void Rejected() => PayloadRejected.Add(1);
}
