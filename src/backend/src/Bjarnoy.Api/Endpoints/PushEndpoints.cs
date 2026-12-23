using System.Globalization;
using System.IdentityModel.Tokens.Jwt;
using System.Net.ServerSentEvents;
using System.Runtime.CompilerServices;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.Hosting;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;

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

    /// <summary>Streams one (world, realm) may hold open; one more is refused with a 429.</summary>
    public const int MaxStreamsPerRealm = 5;

    /// <summary>Streams one client address may hold open across all realms; one more is refused with a 429.</summary>
    public const int MaxStreamsPerAddress = 32;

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
                "trade, worldSettlements, claims, camps, world, resync). The first event is always resync; ping events keep the connection alive. " +
                "resync and ping carry the server's time (unix ms) as their data. Optional islands (comma-separated island ids, at most 256; more " +
                "or a malformed id is a 400) subscribes the stream to the island-scoped worldSettlements, claims and camps events of those of them the caller has seen, " +
                "and always of the islands of the caller's own settlements; the set is fixed when the stream opens, so a client reopens it when its set changes.")
            .RequireCallerRealm();

        return app;
    }

    private static async Task<IResult> OpenStream(
        Guid worldId,
        string? islands,
        HttpContext httpContext,
        WorldService worlds,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        IEventBus bus,
        PushStreamRegistry registry,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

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

        // A token that has run out (within the validation's clock skew) is refused up front: the client refreshes it and
        // reconnects, instead of getting a stream that ends at once.
        var endsAt = CredentialExpiry(httpContext);
        if (endsAt is { } deadline && deadline <= time.GetUtcNow())
        {
            return TypedResults.Unauthorized();
        }

        // The islands of the caller's own settlements (their changes are always its business) subscribe at once; the requested ones
        // the caller has seen join once the stream is open, so the first resync does not wait for the explored-area reads.
        var own = new HashSet<Guid>(await settlements.GetOwnIslandIdsAsync(
            worldId, realm.OwnerId, RivalVisibility.CallerUserId(httpContext.User), cancellationToken));
        var ownerId = realm.OwnerId!;
        Func<CancellationToken, Task<IReadOnlySet<Guid>>>? seen = requested is { Count: > 0 }
            ? async token => await exploredArea.GetAsync(worldId, ownerId, persist: false, token) is { } area
                ? await IslandScope.VisibleAsync(requested, area, exploredArea, token)
                : new HashSet<Guid>()
            : null;

        var address = httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var registration = registry.TryRegister(worldId, realm.OwnerId!, address);
        if (registration is null)
        {
            return TypedResults.Json(new AuthErrorResponse("too_many_streams"), statusCode: StatusCodes.Status429TooManyRequests);
        }

        var stream = new PushStream(worldId, ownerId, own, requested, seen, bus, time, endsAt);
        return new PushStreamResult(stream.RunAsync(cancellationToken), registration);
    }

    /// <summary>
    /// When the credential of the request runs out: the <c>exp</c> of its JWT, or the expiry of its API key; null when
    /// it carries neither. (A revoked API key is not noticed by a stream already open.)
    /// </summary>
    private static DateTimeOffset? CredentialExpiry(HttpContext httpContext)
    {
        var user = httpContext.User;
        var exp = user.FindFirst(JwtRegisteredClaimNames.Exp)?.Value;
        if (!long.TryParse(exp, out var seconds))
        {
            exp = user.FindFirst(ApiKeyClaims.ApiKeyExpires)?.Value;
            if (!long.TryParse(exp, out seconds))
            {
                return null;
            }
        }

        return DateTimeOffset.FromUnixTimeSeconds(seconds);
    }

    /// <summary>The events one open stream sends.</summary>
    private sealed class PushStream(
        Guid worldId, string ownerId, IReadOnlySet<Guid> ownIslands, IReadOnlySet<Guid>? requested,
        Func<CancellationToken, Task<IReadOnlySet<Guid>>>? seenCheck, IEventBus bus, TimeProvider time, DateTimeOffset? endsAt)
    {
        public async IAsyncEnumerable<SseItem<string>> RunAsync([EnumeratorCancellation] CancellationToken requestAborted)
        {
            // Closes when the client leaves or the credential runs out; nothing else cancels it.
            using var closed = CancellationTokenSource.CreateLinkedTokenSource(requestAborted);

            // The credential's own lifetime: past it the next request would be refused, so the stream ends and the client
            // reconnects (api/eventStream.ts refreshes the token on the 401).
            using var expiry = endsAt is { } deadline
                ? new CancellationTokenSource(Max(deadline - time.GetUtcNow(), TimeSpan.Zero), time)
                : new CancellationTokenSource();
            using var ended = CancellationTokenSource.CreateLinkedTokenSource(closed.Token, expiry.Token);

            using var subscription = bus.Subscribe(worldId, ownerId, ownIslands, requested);
            var token = ended.Token;

            // Which requested islands the caller has seen runs beside the stream (it is the only user of the request's scoped
            // DbContext from here on); their island events are held by the subscription until it is done, and dropped if it fails.
            var check = seenCheck is null ? Task.CompletedTask : ResolveAsync(subscription, seenCheck, token);

            // A stream is a fresh start: the client refetches everything it shows.
            yield return Event(PushKind.Resync);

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

                        yield return new SseItem<string>(NowMs(), "ping");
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

                // The scoped services die with the request: the check must be over by then.
                await check.ConfigureAwait(false);
            }
        }

        /// <summary>Runs the seen-islands check and settles the subscription with it; any failure settles it with nothing.</summary>
        private static async Task ResolveAsync(
            IEventSubscription subscription, Func<CancellationToken, Task<IReadOnlySet<Guid>>> seenCheck, CancellationToken token)
        {
            IReadOnlySet<Guid> validated;
            try
            {
                validated = await Task.Run(() => seenCheck(token), CancellationToken.None).ConfigureAwait(false);
            }
#pragma warning disable CA1031 // A failed check must never take the stream down; the player just gets no foreign-island events.
            catch (Exception)
#pragma warning restore CA1031
            {
                validated = new HashSet<Guid>();
            }

            subscription.ResolvePending(validated);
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

        /// <summary>
        /// The server's wall clock (unix ms) that <c>resync</c> and <c>ping</c> carry, so the client can project server instants
        /// (an army's departure and arrival) with the server's clock instead of its own.
        /// </summary>
        private string NowMs() => time.GetUtcNow().ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture);

        private SseItem<string> Event(PushKind kind) =>
            new(kind == PushKind.Resync ? NowMs() : string.Empty, PushKindNames.ToWire(kind));
    }

    /// <summary>
    /// <c>TypedResults.ServerSentEvents</c> with the headers a proxy needs: it writes <c>Cache-Control: no-cache,no-store</c>,
    /// so <c>no-transform</c> (no re-encoding of the stream by an intermediary) and <c>X-Accel-Buffering</c> are set when
    /// the response starts, after it did.
    /// </summary>
    private sealed class PushStreamResult(IAsyncEnumerable<SseItem<string>> items, IDisposable registration) : IResult
    {
        public async Task ExecuteAsync(HttpContext httpContext)
        {
            // The registration counts the stream against its limits for as long as the response runs, whether or not
            // the items are ever enumerated.
            using var held = registration;
            httpContext.Response.OnStarting(static state =>
            {
                var response = (HttpResponse)state;
                response.Headers.CacheControl = "no-cache, no-transform";
                response.Headers["X-Accel-Buffering"] = "no";
                return Task.CompletedTask;
            }, httpContext.Response);

            await TypedResults.ServerSentEvents(items).ExecuteAsync(httpContext).ConfigureAwait(false);
        }
    }
}
