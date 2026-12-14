namespace Bjarnoy.Infrastructure.Push;

/// <summary>Which bus carries the push events.</summary>
public enum PushBusMode
{
    /// <summary>Publisher and subscribers share a process; delivery is synchronous.</summary>
    InProcess,

    /// <summary>Events cross nodes through PostgreSQL <c>pg_notify</c> (<see cref="PgNotifyEventBus"/>).</summary>
    PgNotify,
}

/// <summary>The <c>Push</c> configuration section.</summary>
public sealed class PushBusOptions
{
    public const string SectionName = "Push";

    /// <summary>The default channel name; one for the whole deployment, the world id travels in the payload.</summary>
    public const string DefaultChannel = "bjarnoy_push";

    /// <summary>The bus in use. Production runs <see cref="PushBusMode.PgNotify"/>.</summary>
    public PushBusMode Bus { get; set; } = PushBusMode.InProcess;

    /// <summary>The <c>LISTEN</c>/<c>NOTIFY</c> channel (a plain lower-case identifier).</summary>
    public string Channel { get; set; } = DefaultChannel;
}
