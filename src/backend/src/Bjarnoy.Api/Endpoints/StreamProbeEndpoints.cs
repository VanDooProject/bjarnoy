using System.Runtime.CompilerServices;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Microsoft.AspNetCore.Http.HttpResults;
using System.Net.ServerSentEvents;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Phase 0 probe of the push channel plan: holds a server-sent event stream open through Cloudflare and
/// Traefik, with a <c>: ping</c> comment every 25 s and a timestamped <c>tick</c> event every
/// <c>tickSeconds</c>, so a client can measure delivery latency and spot proxy buffering.
/// Throwaway: only deployed on a PR preview, never merged.
/// </summary>
public static class StreamProbeEndpoints
{
    public static IEndpointRouteBuilder MapStreamProbeEndpoints(this IEndpointRouteBuilder app, ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        app.MapGet("/api/v1/stream-probe", Probe)
            .WithApiVersionSet(versionSet)
            .WithTags("Probe")
            .AllowAnonymous()
            .ApiKeyPublic();

        return app;
    }

    private static ServerSentEventsResult<string> Probe(
        HttpContext http, TimeProvider time, int? minutes, int? tickSeconds, CancellationToken ct)
    {
        http.Response.Headers.CacheControl = "no-cache, no-transform";
        http.Response.Headers["X-Accel-Buffering"] = "no";
        var duration = TimeSpan.FromMinutes(Math.Clamp(minutes ?? 12, 1, 20));
        var tick = TimeSpan.FromSeconds(Math.Clamp(tickSeconds ?? 60, 1, 300));
        return TypedResults.ServerSentEvents(Events(time, duration, tick, ct));
    }

    private static async IAsyncEnumerable<SseItem<string>> Events(
        TimeProvider time, TimeSpan duration, TimeSpan tick, [EnumeratorCancellation] CancellationToken ct)
    {
        var start = time.GetUtcNow();
        var nextTick = start;
        var nextPing = start + TimeSpan.FromSeconds(25);
        yield return new SseItem<string>(start.ToUnixTimeMilliseconds().ToString(), "hello");
        while (time.GetUtcNow() - start < duration && !ct.IsCancellationRequested)
        {
            nextTick += tick;
            while (nextPing < nextTick)
            {
                await Task.Delay(Max(nextPing - time.GetUtcNow()), time, ct);
                // An SSE comment line; the client ignores it, proxies see traffic.
                yield return new SseItem<string>(string.Empty, "ping") { };
                nextPing += TimeSpan.FromSeconds(25);
            }
            await Task.Delay(Max(nextTick - time.GetUtcNow()), time, ct);
            yield return new SseItem<string>(time.GetUtcNow().ToUnixTimeMilliseconds().ToString(), "tick");
        }
        yield return new SseItem<string>(time.GetUtcNow().ToUnixTimeMilliseconds().ToString(), "bye");
    }

    private static TimeSpan Max(TimeSpan t) => t < TimeSpan.Zero ? TimeSpan.Zero : t;
}
