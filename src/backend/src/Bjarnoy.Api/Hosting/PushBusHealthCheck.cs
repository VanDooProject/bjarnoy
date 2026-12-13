using Bjarnoy.Infrastructure.Push;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace Bjarnoy.Api.Hosting;

/// <summary>
/// The push bus (<c>Push:Bus=PgNotify</c>) is Degraded, not Unhealthy, while its listener has been down for more than
/// <see cref="DownGrace"/>: the node still serves, only its streams lag behind until the reconnect resyncs them. Not tagged
/// <c>live</c>, so a database outage does not get the process restarted.
/// </summary>
public sealed class PushBusHealthCheck(PushBusState state) : IHealthCheck
{
    public static readonly TimeSpan DownGrace = TimeSpan.FromSeconds(30);

    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default) =>
        Task.FromResult(state.DownFor is { } down && down > DownGrace
            ? HealthCheckResult.Degraded($"The push listener has been disconnected for {(int)down.TotalSeconds} s.")
            : HealthCheckResult.Healthy());
}
