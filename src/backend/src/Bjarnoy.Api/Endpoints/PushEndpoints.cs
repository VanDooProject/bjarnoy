using System.IdentityModel.Tokens.Jwt;
using System.Net.ServerSentEvents;
using System.Runtime.CompilerServices;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Hosting;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// The push stream: a server-sent event stream per (world, realm) that says <em>what</em> changed and nothing else.
/// The client refetches through the ordinary read endpoints, so visibility rules stay in one place. See
/// <c>docs/plans/push-channel.md</c> and "Push stream" in <c>docs/tech/backend.md</c>.
/// </summary>
public static class PushEndpoints
{
    /// <summary>Silence after which a <c>ping</c> goes out: Cloudflare's proxy read timeout is 125 s.</summary>
    public static readonly TimeSpan PingInterval = TimeSpan.FromSeconds(25);

    /// <summary>Streams one (world, realm) may hold open; the oldest is closed when one more opens.</summary>
    public const int MaxStreamsPerRealm = 5;

    public static IEndpointRouteBuilder MapPushEndpoints(this IEndpointRouteBuilder app, ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        app.MapGroup("/api/v1/worlds")
            .WithApiVersionSet(versionSet)
            .WithTags("Push")
            .WithApiKeyFeature(ApiKeyFeature.Settlements)
            .MapGet("/{worldId:guid}/events", OpenStream)
            .WithName("OpenWorldEventStream")
            .WithSummary(
                "Server-sent events naming what changed for the caller's realm (settlement, armies, foreignArmies, reports, renown, " +
                "trade, worldSettlements, camps, resync). The first event is always resync; ping events keep the connection alive.")
            .RequireCallerRealm();

        return app;
    }

    private static async Task<IResult> OpenStream(
        Guid worldId,
        HttpContext httpContext,
        WorldService worlds,
        RealmDirectory realms,
        IEventBus bus,
        PushStreamRegistry registry,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return ReportInbox.MissingOwnerId();
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return ReportInbox.NotOwner();
        }

        if (await worlds.GetWorldAsync(worldId, cancellationToken) is null)
        {
            return TypedResults.NotFound(WorldEndpoints.WorldNotFoundProblem());
        }

        var endsAt = TokenExpiry(httpContext);
        var stream = new PushStream(worldId, realm.OwnerId!, bus, registry, time, endsAt);
        return new PushStreamResult(stream.RunAsync(cancellationToken));
    }

    /// <summary>The <c>exp</c> of the JWT the request carries, or null (no token, or an API key).</summary>
    private static DateTimeOffset? TokenExpiry(HttpContext httpContext)
    {
        var exp = httpContext.User.FindFirst(JwtRegisteredClaimNames.Exp)?.Value;
        return long.TryParse(exp, out var seconds) ? DateTimeOffset.FromUnixTimeSeconds(seconds) : null;
    }

    /// <summary>The events one open stream sends.</summary>
    private sealed class PushStream(
        Guid worldId, string ownerId, IEventBus bus, PushStreamRegistry registry, TimeProvider time, DateTimeOffset? endsAt)
    {
        public async IAsyncEnumerable<SseItem<string>> RunAsync([EnumeratorCancellation] CancellationToken requestAborted)
        {
            // Closes when the realm opens one stream too many, the token runs out, or the client leaves.
            using var closed = CancellationTokenSource.CreateLinkedTokenSource(requestAborted);
            using var registration = registry.Register(worldId, ownerId, closed);

            // The token's own lifetime: past it the next request would be refused, so the stream ends and the client
            // reconnects with a fresh one (api/eventStream.ts refreshes the token on the 401).
            using var expiry = endsAt is { } deadline
                ? new CancellationTokenSource(Max(deadline - time.GetUtcNow(), TimeSpan.Zero), time)
                : new CancellationTokenSource();
            using var ended = CancellationTokenSource.CreateLinkedTokenSource(closed.Token, expiry.Token);

            using var subscription = bus.Subscribe(worldId, ownerId);

            // A stream is a fresh start: the client refetches everything it shows.
            yield return Event(PushKind.Resync);

            var token = ended.Token;
            await using var events = subscription.ReadAllAsync(token).GetAsyncEnumerator(token);
            Task<bool>? next = null;
            try
            {
                while (!token.IsCancellationRequested)
                {
                    next ??= MoveNextAsync(events);
                    using var quiet = CancellationTokenSource.CreateLinkedTokenSource(token);
                    var ping = Task.Delay(PingInterval, time, quiet.Token);

                    var finished = await Task.WhenAny(next, ping).ConfigureAwait(false);
                    if (finished == ping)
                    {
                        if (token.IsCancellationRequested)
                        {
                            yield break;
                        }

                        yield return new SseItem<string>(string.Empty, "ping");
                        continue;
                    }

                    await quiet.CancelAsync().ConfigureAwait(false);
                    if (!await next.ConfigureAwait(false))
                    {
                        yield break;
                    }

                    next = null;
                    yield return Event(events.Current.Kind);
                }
            }
            finally
            {
                // The enumerator must not be disposed while a MoveNextAsync is still pending.
                await closed.CancelAsync().ConfigureAwait(false);
                if (next is not null)
                {
                    await next.ConfigureAwait(false);
                }
            }
        }

        /// <summary><c>MoveNextAsync</c> that ends quietly when the stream is closed instead of throwing.</summary>
        private static async Task<bool> MoveNextAsync(IAsyncEnumerator<PushEvent> events)
        {
            try
            {
                return await events.MoveNextAsync().ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return false;
            }
        }

        private static TimeSpan Max(TimeSpan a, TimeSpan b) => a > b ? a : b;

        private static SseItem<string> Event(PushKind kind) => new(string.Empty, PushKindNames.ToWire(kind));
    }

    /// <summary>
    /// <c>TypedResults.ServerSentEvents</c> with the headers a proxy needs: it writes <c>Cache-Control: no-cache,no-store</c>,
    /// so <c>no-transform</c> (no re-encoding of the stream by an intermediary) and <c>X-Accel-Buffering</c> are set when
    /// the response starts, after it did.
    /// </summary>
    private sealed class PushStreamResult(IAsyncEnumerable<SseItem<string>> items) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.OnStarting(static state =>
            {
                var response = (HttpResponse)state;
                response.Headers.CacheControl = "no-cache, no-transform";
                response.Headers["X-Accel-Buffering"] = "no";
                return Task.CompletedTask;
            }, httpContext.Response);

            return TypedResults.ServerSentEvents(items).ExecuteAsync(httpContext);
        }
    }
}
