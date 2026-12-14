using System.Security.Claims;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace Bjarnoy.Api.Endpoints;

public static class SettlementEndpoints
{
    public static IEndpointRouteBuilder MapSettlementEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var worlds = app.MapGroup("/api/v1/worlds")
            .WithApiVersionSet(versionSet)
            .WithTags("Settlements")
            .WithApiKeyFeature(ApiKeyFeature.Settlements);

        worlds.MapPost("/{worldId:guid}/settlements", Found)
            .WithName("FoundSettlement")
            .WithSummary("Founds a settlement on one of an island's start positions.")
            // Mutating: a Locked/Banned authenticated caller is refused, but
            // anonymous play is unaffected — see ActiveUserEndpointFilter.
            // No SettlementOwnershipEndpointFilter here: founding is what
            // *establishes* ownership (OwnerId/OwnerName in the request
            // body), so there is nothing to own yet at this point — see
            // QueueBuild/TrainUnits below for where that filter applies.
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        worlds.MapGet("/{worldId:guid}/settlements", ListForWorld)
            .WithName("ListWorldSettlements")
            .WithSummary(
                "Lists this caller's own settlements plus every rival settlement they have explored. " +
                "Optional islands (comma-separated island ids, at most 256; more or a malformed id is a 400) narrows the rivals to those islands the caller has seen; absent means every seen island. Own settlements are always listed.")
            .RequireCallerRealm();

        var settlements = app.MapGroup("/api/v1/settlements")
            .WithApiVersionSet(versionSet)
            .WithTags("Settlements")
            .WithApiKeyFeature(ApiKeyFeature.Settlements);

        settlements.MapGet("/{settlementId:guid}", Get)
            .WithName("GetSettlement")
            .WithSummary("Fetches a settlement as of now, completing anything its queue owed.")
            // Full read (stock/rates/queues/garrison/runes) — owner only. A
            // rival is offered GetView below instead, fog-gated and without
            // any of that.
            .RequireSettlementOwner()
            .WithConcurrencyRetry();

        settlements.MapGet("/{settlementId:guid}/view", GetView)
            .WithName("GetSettlementView")
            .WithSummary("A fog-gated read of any settlement whose ground the caller has explored.")
            .RequireCallerRealm()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/builds", QueueBuild)
            .WithName("QueueBuild")
            .WithSummary("Queues a building, charging its cost immediately.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/razes", RazeBuilding)
            .WithName("RazeBuilding")
            .WithSummary("Queues razing one level of a building: free, takes construction slots, pays back a third of the level's cost.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/builds/{orderId:guid}/cancel", CancelBuild)
            .WithName("CancelBuild")
            .WithSummary("Cancels a still-queued build order, refunding its cost.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/units/{orderId:guid}/cancel", CancelTraining)
            .WithName("CancelTraining")
            .WithSummary("Cancels an order of a building's training queue; the units not trained yet are refunded at 50 %.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/units", TrainUnits)
            .WithName("TrainUnits")
            .WithSummary("Queues training a batch of units, charging their cost immediately.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/feast", HoldFeast)
            .WithName("HoldFeast")
            .WithSummary("Starts a Town Square feast, charging its cost immediately; it grants renown when it ends.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPut("/{settlementId:guid}/name", Rename)
            .WithName("RenameSettlement")
            .WithSummary("Renames a settlement: free, any time, names need not be unique.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/quests/{questId}/claim", ClaimQuest)
            .WithName("ClaimQuest")
            .WithSummary("Claims a completed onboarding quest's resource reward, once per settlement.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/runes/{runeId:guid}/slot", SlotRune)
            .WithName("SlotRune")
            .WithSummary("Slots an unslotted rune into the shrine standing on a hex.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        settlements.MapPost("/{settlementId:guid}/runes/{runeId:guid}/unslot", UnslotRune)
            .WithName("UnslotRune")
            .WithSummary("Returns a slotted rune to storage.")
            .AddEndpointFilter<ActiveUserEndpointFilter>()
            .RequireSettlementOwner()
            .AddEndpointFilter<UserActivityEndpointFilter>()
            .WithConcurrencyRetry();

        app.MapGet("/api/v1/buildings", Catalogue)
            .WithApiVersionSet(versionSet)
            .WithTags("Settlements")
            .WithName("GetBuildingCatalogue")
            .WithSummary("The build options: costs, durations, and the terrain each may stand on.")
            .ApiKeyPublic();

        app.MapGet("/api/v1/units", UnitsCatalogue)
            .WithApiVersionSet(versionSet)
            .WithTags("Settlements")
            .WithName("GetUnitCatalogue")
            .WithSummary("The unit roster: stats, training costs, and prerequisites.")
            .ApiKeyPublic();

        return app;
    }

    private static async Task<Results<Created<SettlementResponse>, NotFound<ProblemDetails>,
        Conflict<ProblemDetails>, BadRequest<ProblemDetails>>> Found(
        Guid worldId,
        FoundSettlementRequest request,
        HttpContext httpContext,
        SettlementService settlements,
        WorldDbContext db,
        IPlayerDirectory players,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        // A caller founding while already logged in should own the new
        // settlement outright, not land it in the Abandoned/unclaimed limbo
        // meant for players who have no account yet — see
        // SettlementService.FoundAsync's callerUserId remarks.
        var user = httpContext.User;
        var idClaim = user.Identity?.IsAuthenticated == true
            ? user.FindFirstValue(ClaimTypes.NameIdentifier)
            : null;
        Guid? callerUserId = Guid.TryParse(idClaim, out var parsedUserId) ? parsedUserId : null;

        var result = await settlements.FoundAsync(
            worldId,
            request.IslandId,
            new HexCoord(request.Q, request.R),
            request.Name,
            request.OwnerName,
            // A key acting as an anonymous settlement founds as exactly that identity, whatever the body says.
            ApiKeyContext.From(httpContext)?.ActingAnonymousOwnerId ?? request.OwnerId,
            callerUserId,
            cancellationToken);

        if (result.Accepted)
        {
            var found = await settlements.GetAsync(result.Settlement!.Id, cancellationToken);
            var (entity, clock) = found!.Value;

            return TypedResults.Created(
                $"/api/v1/settlements/{entity.Id}",
                await SettlementResponse.ForOwnerAsync(db, players, entity, clock, clock.ToGameTime(time.GetUtcNow()), cancellationToken));
        }

        var problem = Problem(result.Rejection);
        return result.Rejection switch
        {
            FoundingRejection.WorldNotFound or FoundingRejection.IslandNotFound =>
                TypedResults.NotFound(problem),
            FoundingRejection.PlotTaken or FoundingRejection.TooCloseToNeighbour
                or FoundingRejection.WorldFull or FoundingRejection.WorldPaused
                or FoundingRejection.NotAStartPosition or FoundingRejection.AlreadyFounded
                or FoundingRejection.WorldNotActive or FoundingRejection.JoinsClosed
                or FoundingRejection.NotStartedYet or FoundingRejection.PlotReserved =>
                TypedResults.Conflict(problem),
            _ => TypedResults.BadRequest(problem),
        };
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound<ProblemDetails>>> Get(
        Guid settlementId,
        SettlementService settlements,
        WorldDbContext db,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var session = await settlements.GetGroupAsync(settlementId, cancellationToken);
        if (session is null)
        {
            return TypedResults.NotFound(SettlementNotFoundProblem());
        }

        return TypedResults.Ok(SettlementResponse.Build(session, settlementId, session.Clock, session.Clock.ToGameTime(time.GetUtcNow())));
    }

    /// <summary>
    /// The rival-safe counterpart to <see cref="Get"/>: identity, position and
    /// buildings only, and only once the caller sees the settlement's centre hex, the hex of one of its standing buildings or a hex of
    /// the claim disc of its Longhouse or a tower (<see cref="RivalVisibility"/>); the buildings returned are the ones on visible hexes plus
    /// its towers and Longhouse whose claim disc reaches visible ground — see <see cref="SettlementViewResponse"/>.
    /// Resolves the caller's realm the same way the per-world reads in
    /// <see cref="WorldEndpoints"/> do (<see cref="CallerRealmResolver"/>): no
    /// realm at all is refused rather than answered with an empty view, since
    /// (unlike <c>ListForWorld</c>) a single settlement id is already a
    /// specific ask, not a passive listing an anonymous landing-page visitor
    /// happens to poll.
    /// </summary>
    private static async Task<IResult> GetView(
        Guid settlementId,
        HttpContext httpContext,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var found = await settlements.GetAsync(settlementId, cancellationToken);
        if (found is null)
        {
            return TypedResults.NotFound(SettlementNotFoundProblem());
        }

        var (entity, _) = found.Value;

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, entity.WorldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            // MissingHeader/Refused: nothing to check explored ground
            // against — same 403 the fog-chunks/plot-suggestion reads answer
            // with for the same two outcomes.
            return NotOwnerRefusal();
        }

        var area = await exploredArea.GetAsync(entity.WorldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            // The world resolved a moment ago but is gone by the time this
            // read actually ran — same "stopped existing under us" case
            // WorldEndpoints' reads recover from.
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var isOwnSettlement = string.Equals(entity.OwnerId, realm.OwnerId, StringComparison.Ordinal);
        IReadOnlyList<PlacedBuildingEntity> visibleBuildings;
        if (isOwnSettlement)
        {
            visibleBuildings = entity.Buildings;
        }
        else
        {
            var entityRealm = await PlayerRealms.ForStoredSettlementAsync(
                db, entity.Id, await PlayerRealms.GameNowAsync(db, entity.WorldId, time.GetUtcNow(), cancellationToken), cancellationToken);
            var sights = await RivalVisibility.ForAsync(
                exploredArea, area, [entity], _ => false, withLabels: false,
                new Dictionary<Guid, ConnectedRealm> { [entity.Id] = entityRealm! }, cancellationToken);
            if (sights.Count == 0)
            {
                // Never reveal that a settlement with nothing in sight even exists.
                return TypedResults.NotFound(SettlementNotFoundProblem());
            }

            visibleBuildings = sights[0].VisibleBuildings;
        }

        IReadOnlyList<PlacedBuildingResponse> buildings =
            [.. visibleBuildings.Select(b => PlacedBuildingResponse.From(b.ToPlacedBuilding()))];

        var realmLabel = await LinkedRealmNames.ForSettlementAsync(db, entity, time.GetUtcNow(), cancellationToken);

        return TypedResults.Ok(new SettlementViewResponse(
            entity.Id,
            realmLabel.Name,
            entity.OwnerName,
            entity.CentreQ,
            entity.CentreR,
            entity.ToDomain().LonghouseLevel,
            entity.IslandId,
            buildings));
    }

    /// <summary>
    /// Fog-gated per <c>docs/design/map-fog-v2.md</c>: a caller with no
    /// resolvable realm at all (an anonymous landing-page visitor — the
    /// frontend polls this before founding) just sees nothing, same
    /// reasoning <see cref="WorldEndpoints.GetMembership"/> gives for
    /// treating <see cref="CallerRealmOutcome.Refused"/> as "no realm here"
    /// rather than a 403/400 — this is a passive listing, not a specific
    /// ask. Otherwise: the caller's own settlements (every realm they hold,
    /// not just their primary one — settler-convoy foundings can leave a
    /// player with several) plus every rival settlement whose centre hex or any
    /// standing building's hex is in their visible area, or has a visible hex inside the claim disc of its Longhouse or one of its
    /// towers (<see cref="ExploredAreaService"/>, <see cref="RivalVisibility"/>) — what their own fog mask/world map already shows them.
    /// A listed rival's summary is complete; its <c>LabelQ</c>/<c>LabelR</c> say which visible hex to label it on.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<SettlementSummary>>, ValidationProblem>> ListForWorld(
        Guid worldId,
        string? islands,
        HttpContext httpContext,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<SettlementSummary>>([]);
        }

        var area = await exploredArea.GetAsync(worldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            return TypedResults.Ok<IReadOnlyList<SettlementSummary>>([]);
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);

        // The caller's own settlements, plus the others on the seen islands asked for (own ones among them are not read twice).
        var onIslands = await IslandScope.VisibleAsync(requested, area, exploredArea, cancellationToken);
        var own = await settlements.GetOwnForWorldAsync(worldId, realm.OwnerId, callerUserId, cancellationToken);
        var ownIds = own.Select(s => s.Id).ToHashSet();
        var entities = new List<SettlementEntity>([.. own, .. (await settlements.GetOnIslandsAsync(worldId, onIslands, cancellationToken)).Where(s => !ownIds.Contains(s.Id))]);
        entities.Sort((a, b) => a.Id.CompareTo(b.Id));

        bool IsMine(SettlementEntity s) => RivalVisibility.IsMine(s, realm.OwnerId!, callerUserId);

        var giants = await WorldGiants.IndexAsync(db, worldId, cancellationToken);
        var resolved = await PlayerRealms.ResolveWorldAsync(
            db, worldId, await PlayerRealms.GameNowAsync(db, worldId, time.GetUtcNow(), cancellationToken), giants, cancellationToken: cancellationToken);
        var sights = await RivalVisibility.ForAsync(exploredArea, area, entities, IsMine, withLabels: true, resolved.Realms, cancellationToken);
        var labelHexOf = sights.ToDictionary(sight => sight.Settlement.Id, sight => sight.LabelHex!.Value);

        // Every visible longhouse stays (the map draws them), each under its linked realm's name.
        var labels = LinkedRealmNames.For(entities, resolved, giants);

        var relationOf = await SettlementRelations.ForCallerAsync(db, worldId, callerUserId, IsMine, cancellationToken);

        IReadOnlyList<SettlementSummary> response =
        [
            .. entities
                .Where(s => IsMine(s) || labelHexOf.ContainsKey(s.Id))
                .Select(s => SettlementSummary.From(
                    s, IsMine(s), labels[s.Id], relationOf(s),
                    IsMine(s) ? new HexCoord(s.CentreQ, s.CentreR) : labelHexOf[s.Id])),
        ];

        return TypedResults.Ok(response);
    }

    private static async Task<Results<Accepted<BuildOrderResponse>, NotFound,
        Conflict<ProblemDetails>, BadRequest<ProblemDetails>>> QueueBuild(
        Guid settlementId,
        QueueBuildRequest request,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (!TryParseBuilding(request.Building, out var type))
        {
            return TypedResults.BadRequest(new ProblemDetails
            {
                Title = "Unknown building.",
                Detail = $"'{request.Building}' is not a building. "
                    + $"Valid: {string.Join(", ", BuildingCatalogue.AllTypes.Select(t => t.ToWireName()))}.",
                Status = StatusCodes.Status400BadRequest,
            });
        }

        var result = await settlements.QueueBuildAsync(
            settlementId, type, new HexCoord(request.Q, request.R), cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        if (result.Accepted)
        {
            var order = result.Order!;
            var definition = BuildingCatalogue.Get(order.Type, order.LevelInWork);
            var totalSeconds = order.IsWaiting
                ? order.BaseDuration.TotalSeconds
                : (order.CompletesAt!.Value - order.StartedAt!.Value).TotalSeconds;

            return TypedResults.Accepted(
                $"/api/v1/settlements/{settlementId}",
                new BuildOrderResponse(
                    order.Id, order.Coord.Q, order.Coord.R, order.Type.ToWireName(),
                    order.TargetLevel,
                    order.IsWaiting ? "waiting" : "building",
                    definition.SlotCost,
                    order.CompletesAt,
                    order.IsWaiting ? null : totalSeconds,
                    totalSeconds,
                    order.Kind.ToWireName()));
        }

        var problem = new ProblemDetails
        {
            Title = "The build was refused.",
            Detail = Describe(result.Rejection, result.MissingPrerequisite),
            Status = StatusCodes.Status409Conflict,
        };
        // Machine-readable, same pattern as founding's Problem(...) — the
        // frontend needs to tell NoFreeSlot (premium upsell) apart from
        // AlreadyQueuedOnHex/QueueFull without parsing Detail text.
        problem.Extensions["rejection"] = result.Rejection.ToString();
        if (result.MissingPrerequisite is { } missing)
        {
            // Same reasoning: a client that wants to link to (or highlight) the
            // building that is missing shouldn't have to parse Detail's prose.
            problem.Extensions["requiredBuilding"] = missing.Type.ToWireName();
            problem.Extensions["requiredLevel"] = missing.Level;
        }

        return result.Rejection == BuildRejection.UnknownBuildingLevel
            ? TypedResults.NotFound()
            : TypedResults.Conflict(problem);
    }

    private static async Task<Results<Accepted<BuildOrderResponse>, NotFound, Conflict<ProblemDetails>>> RazeBuilding(
        Guid settlementId,
        RazeBuildingRequest request,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await settlements.RazeBuildingLevelAsync(
            settlementId, new HexCoord(request.Q, request.R), cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        if (result.Accepted)
        {
            var order = result.Order!;
            var definition = BuildingCatalogue.Get(order.Type, order.LevelInWork);
            var totalSeconds = order.IsWaiting
                ? order.BaseDuration.TotalSeconds
                : (order.CompletesAt!.Value - order.StartedAt!.Value).TotalSeconds;

            return TypedResults.Accepted(
                $"/api/v1/settlements/{settlementId}",
                new BuildOrderResponse(
                    order.Id, order.Coord.Q, order.Coord.R, order.Type.ToWireName(),
                    order.TargetLevel,
                    order.IsWaiting ? "waiting" : "building",
                    definition.SlotCost,
                    order.CompletesAt,
                    order.IsWaiting ? null : totalSeconds,
                    totalSeconds,
                    order.Kind.ToWireName()));
        }

        var problem = new ProblemDetails
        {
            Title = "The raze was refused.",
            Detail = Describe(result.Rejection),
            Status = StatusCodes.Status409Conflict,
        };
        problem.Extensions["rejection"] = result.Rejection.ToString();

        // UnknownBuildingLevel is how the service reports a settlement that does not exist.
        return result.Rejection == BuildRejection.UnknownBuildingLevel
            ? TypedResults.NotFound()
            : TypedResults.Conflict(problem);
    }

    private static async Task<Results<NoContent, NotFound, Conflict<ProblemDetails>>> CancelBuild(
        Guid settlementId,
        Guid orderId,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        var result = await settlements.CancelBuildAsync(settlementId, orderId, cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        // OrderNotFound is CancelBuildRejection's only other value — either
        // the order was never there, or it already completed and left the
        // queue (SettleTo ran first — see CancelBuildAsync).
        return result.Accepted ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<Results<NoContent, NotFound, Conflict<ProblemDetails>>> CancelTraining(
        Guid settlementId,
        Guid orderId,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        var result = await settlements.CancelTrainingAsync(settlementId, orderId, cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        return result.Accepted ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<Results<Accepted<TrainUnitsResponse>, NotFound,
        Conflict<ProblemDetails>, BadRequest<ProblemDetails>>> TrainUnits(
        Guid settlementId,
        TrainUnitsRequest request,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (!TryParseUnit(request.Unit, out var type))
        {
            return TypedResults.BadRequest(new ProblemDetails
            {
                Title = "Unknown unit.",
                Detail = $"'{request.Unit}' is not a unit. "
                    + $"Valid: {string.Join(", ", UnitCatalogue.AllTypes.Select(t => t.ToWireName()))}.",
                Status = StatusCodes.Status400BadRequest,
            });
        }

        if (!TryParseSplit(request.Split, out var split))
        {
            return TypedResults.BadRequest(new ProblemDetails
            {
                Title = "Unknown split.",
                Detail = $"'{request.Split}' is not a split. Valid: here, evenly, fastest.",
                Status = StatusCodes.Status400BadRequest,
            });
        }

        var result = await settlements.TrainUnitsAsync(
            settlementId, type, request.Count, new HexCoord(request.Q, request.R), split, cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        if (result.Accepted)
        {
            return TypedResults.Accepted(
                $"/api/v1/settlements/{settlementId}",
                new TrainUnitsResponse([.. result.Orders!.Select(o => TrainingOrderResponse.From(o, result.Clock!.Value, result.Now))]));
        }

        var problem = new ProblemDetails
        {
            Title = "The training request was refused.",
            Detail = DescribeTrain(result.Rejection),
            Status = StatusCodes.Status409Conflict,
        };
        problem.Extensions["rejection"] = result.Rejection.ToString();

        return TypedResults.Conflict(problem);
    }

    private static async Task<Results<Accepted<FeastResponse>, NotFound, Conflict<ProblemDetails>>> HoldFeast(
        Guid settlementId,
        SettlementService settlements,
        CancellationToken cancellationToken)
    {
        var result = await settlements.StartFeastAsync(settlementId, cancellationToken);

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        if (result.Accepted)
        {
            var feast = result.Feast!;
            return TypedResults.Accepted(
                $"/api/v1/settlements/{settlementId}",
                new FeastResponse(feast.StartedAt, feast.EndsAt, (feast.EndsAt - feast.StartedAt).TotalSeconds, feast.RenownGain));
        }

        var problem = new ProblemDetails
        {
            Title = "The feast was refused.",
            Detail = DescribeFeast(result.Rejection),
            Status = StatusCodes.Status409Conflict,
        };
        problem.Extensions["rejection"] = result.Rejection.ToString();

        return TypedResults.Conflict(problem);
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound, Conflict<ProblemDetails>, ValidationProblem>> Rename(
        Guid settlementId,
        RenameSettlementRequest request,
        SettlementService settlements,
        WorldDbContext db,
        IPlayerDirectory players,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        // The attribute length checks run on the raw text; the real rule is on the trimmed name.
        var name = request.Name.Trim();
        if (name.Length is < 2 or > 100)
        {
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(request.Name)] = ["The name must be 2 to 100 characters long once trimmed."],
            });
        }

        var result = await settlements.RenameAsync(settlementId, name, cancellationToken);

        if (result.SettlementNotFound)
        {
            return TypedResults.NotFound();
        }

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        var clock = result.Clock!.Value;
        return TypedResults.Ok(
            await SettlementResponse.ForOwnerAsync(db, players, result.Settlement!, clock, clock.ToGameTime(time.GetUtcNow()), cancellationToken));
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound, Conflict<ProblemDetails>>> ClaimQuest(
        Guid settlementId,
        string questId,
        SettlementService settlements,
        WorldDbContext db,
        IPlayerDirectory players,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var result = await settlements.ClaimQuestAsync(settlementId, questId, cancellationToken);

        if (result.SettlementNotFound)
        {
            return TypedResults.NotFound();
        }

        if (result.WorldPaused)
        {
            return TypedResults.Conflict(WorldPausedProblem());
        }

        if (!result.Accepted)
        {
            var problem = new ProblemDetails
            {
                Title = "The quest reward was refused.",
                Detail = DescribeQuest(result.Rejection),
                Status = StatusCodes.Status409Conflict,
            };
            problem.Extensions["rejection"] = result.Rejection.ToString();

            return TypedResults.Conflict(problem);
        }

        var clock = result.Clock!.Value;
        return TypedResults.Ok(
            await SettlementResponse.ForOwnerAsync(db, players, result.Settlement!, clock, clock.ToGameTime(time.GetUtcNow()), cancellationToken));
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound, Conflict<ProblemDetails>>> SlotRune(
        Guid settlementId,
        Guid runeId,
        SlotRuneRequest request,
        SettlementService settlements,
        WorldDbContext db,
        IPlayerDirectory players,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await settlements.SlotRuneAsync(
            settlementId, runeId, new HexCoord(request.Q, request.R), cancellationToken);

        return await RuneResultToResponse(result, db, players, time, cancellationToken);
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound, Conflict<ProblemDetails>>> UnslotRune(
        Guid settlementId,
        Guid runeId,
        SettlementService settlements,
        WorldDbContext db,
        IPlayerDirectory players,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var result = await settlements.UnslotRuneAsync(settlementId, runeId, cancellationToken);

        return await RuneResultToResponse(result, db, players, time, cancellationToken);
    }

    private static async Task<Results<Ok<SettlementResponse>, NotFound, Conflict<ProblemDetails>>> RuneResultToResponse(
        RuneResult result, WorldDbContext db, IPlayerDirectory players, TimeProvider time, CancellationToken cancellationToken)
    {
        if (result.Outcome == RuneOutcome.SettlementNotFound)
        {
            return TypedResults.NotFound();
        }

        if (!result.Accepted)
        {
            return TypedResults.Conflict(new ProblemDetails
            {
                Title = "The rune action was refused.",
                Detail = DescribeRune(result.Outcome),
                Status = StatusCodes.Status409Conflict,
            });
        }

        var clock = result.Clock!.Value;
        return TypedResults.Ok(
            await SettlementResponse.ForOwnerAsync(db, players, result.Settlement!, clock, clock.ToGameTime(time.GetUtcNow()), cancellationToken));
    }

    private static string DescribeRune(RuneOutcome outcome) => outcome switch
    {
        RuneOutcome.RuneNotFound => "This settlement holds no such rune.",
        RuneOutcome.RuneAlreadySlotted => "That rune is already slotted; unslot it first.",
        RuneOutcome.RuneNotSlotted => "That rune is not slotted.",
        RuneOutcome.NoShrineOnHex => "No shrine stands on that hex.",
        RuneOutcome.ShrineSlotsFull => "That shrine has no free rune slots.",
        _ => "The rune action was refused.",
    };

    private static Ok<IReadOnlyList<BuildingDefinitionResponse>> Catalogue(int? level)
    {
        var levels = level is { } requested
            ? [requested]
            : Enumerable.Range(1, BuildingCatalogue.HighestMaxLevel).ToArray();

        IReadOnlyList<BuildingDefinitionResponse> response =
        [
            .. from type in BuildingCatalogue.AllTypes
               from l in levels
               let definition = BuildingCatalogue.TryGet(type, l)
               where definition is not null
               select BuildingDefinitionResponse.From(definition),
        ];

        return TypedResults.Ok(response);
    }

    private static Ok<IReadOnlyList<UnitDefinitionResponse>> UnitsCatalogue()
    {
        IReadOnlyList<UnitDefinitionResponse> response =
        [
            .. UnitCatalogue.AllTypes.Select(t => UnitDefinitionResponse.From(UnitCatalogue.Get(t))),
        ];

        return TypedResults.Ok(response);
    }

    private static bool TryParseBuilding(string value, out BuildingType type)
    {
        foreach (var candidate in BuildingCatalogue.AllTypes)
        {
            if (string.Equals(candidate.ToWireName(), value, StringComparison.OrdinalIgnoreCase)
                || string.Equals(candidate.ToString(), value, StringComparison.OrdinalIgnoreCase))
            {
                type = candidate;
                return true;
            }
        }

        type = default;
        return false;
    }

    private static bool TryParseUnit(string value, out UnitType type)
    {
        foreach (var candidate in UnitCatalogue.AllTypes)
        {
            if (string.Equals(candidate.ToWireName(), value, StringComparison.OrdinalIgnoreCase)
                || string.Equals(candidate.ToString(), value, StringComparison.OrdinalIgnoreCase))
            {
                type = candidate;
                return true;
            }
        }

        type = default;
        return false;
    }

    /// <summary>
    /// <see cref="Get"/>'s 404 when no settlement exists by that id — unlike
    /// a bare 404, this lets the client tell "your stored settlement is
    /// gone for good" apart from a transient failure and drop the stale id
    /// instead of retrying it forever (e.g. after its world got reseeded
    /// out from under it) — see `stores/world.ts`'s
    /// `recoverFromMissingSettlement`.
    /// </summary>
    private static ProblemDetails SettlementNotFoundProblem()
    {
        var problem = new ProblemDetails
        {
            Title = "No such settlement.",
            Detail = "This settlement does not exist, or no longer does.",
            Status = StatusCodes.Status404NotFound,
        };
        problem.Extensions["error"] = "settlement_not_found";
        return problem;
    }

    /// <summary>
    /// <see cref="GetView"/>'s 403 when <see cref="CallerRealmResolver"/>
    /// resolves neither a JWT realm nor a usable <c>X-Owner-Id</c> header, or
    /// refuses one naming someone else's already-claimed realm — the same
    /// body <see cref="OwnershipGate"/> and <see cref="WorldEndpoints"/>'s
    /// fog-chunks/plot-suggestion reads use for the same outcomes.
    /// </summary>
    private static IResult NotOwnerRefusal() =>
        Results.Json(new AuthErrorResponse("not_owner"), statusCode: StatusCodes.Status403Forbidden);

    /// <summary>
    /// <see cref="GetView"/>'s 404 when the settlement's own world stopped
    /// existing between resolving it and reading its explored area — same
    /// machine-readable body as <see cref="WorldEndpoints.WorldNotFoundProblem"/>
    /// (private there, so duplicated rather than shared across files).
    /// </summary>
    private static ProblemDetails WorldNotFoundProblem()
    {
        var problem = new ProblemDetails
        {
            Title = "No such world.",
            Detail = "This world does not exist, or no longer does.",
            Status = StatusCodes.Status404NotFound,
        };
        problem.Extensions["error"] = "world_not_found";
        return problem;
    }

    private static ProblemDetails WorldPausedProblem()
    {
        var problem = new ProblemDetails
        {
            Title = "The world is not accepting commands.",
            Detail = "It is paused, locked or under maintenance.",
            Status = StatusCodes.Status409Conflict,
        };
        problem.Extensions["rejection"] = "WorldPaused";
        return problem;
    }

    private static ProblemDetails Problem(FoundingRejection rejection)
    {
        var problem = new ProblemDetails
        {
            Title = "The settlement could not be founded.",
            Detail = rejection switch
            {
                FoundingRejection.WorldNotFound => "No such world.",
                FoundingRejection.IslandNotFound => "No such island in this world.",
                FoundingRejection.WorldPaused => "The world is not accepting commands.",
                FoundingRejection.NotAStartPosition =>
                    "That hex is not one of the island's start positions.",
                FoundingRejection.PlotTaken => "Someone already founded there.",
                FoundingRejection.TooCloseToNeighbour =>
                    $"Settlements must be at least {SettlementService.MinimumSpacing} hexes apart.",
                FoundingRejection.WorldFull => "The world is full.",
                FoundingRejection.AlreadyFounded =>
                    "You already have a settlement in this world. Ships and carts will let you found another one later.",
                FoundingRejection.WorldNotActive => "This world is not active.",
                FoundingRejection.JoinsClosed => "This world is no longer accepting new players.",
                FoundingRejection.NotStartedYet => "This world has not started yet.",
                FoundingRejection.PlotReserved =>
                    "Another settler is about to found there — pick one of the other highlighted plots.",
                _ => "Refused.",
            },
            Status = StatusCodes.Status409Conflict,
        };

        // All of these rejections share the same 409 status, but the
        // frontend needs to tell them apart: AlreadyFounded means "you have
        // a settlement, go there", while PlotTaken/TooCloseToNeighbour mean
        // "someone beat you to that plot, pick another" — very different
        // reactions to the same HTTP status. Matching on `Detail` text would
        // be fragile, so expose the enum itself.
        problem.Extensions["rejection"] = rejection.ToString();
        return problem;
    }

    private static string Describe(
        BuildRejection rejection,
        BuildingPrerequisite? missingPrerequisite = null) => rejection switch
    {
        // Named when the caller knows which prerequisite failed; the bare
        // sentence stays for anything that reports the rejection without one.
        BuildRejection.RequiredBuildingTooLow when missingPrerequisite is { } missing =>
            $"Needs a {missing.Type.ToWireName()} at level {missing.Level} first.",
        BuildRejection.TerrainNotAllowed => "That building cannot stand on that terrain.",
        BuildRejection.HexNotInSettlement => "That hex is outside the settlement's borders.",
        BuildRejection.HexOccupiedByGiant => "That hex is part of a giant feature and can never be built on.",
        BuildRejection.HexOccupiedByCamp => "A wildlife camp stands on that hex and it cannot be built on.",
        BuildRejection.HexOccupiedByEndgameSite => "An Utgard wall or a jötun watchtower stands on that hex and it cannot be built on.",
        BuildRejection.HexOccupied => "Another building already stands there.",
        BuildRejection.NotEnoughResources =>
            "Not enough resources (some may be reserved for queued construction).",
        BuildRejection.LonghouseTooLow => "The longhouse is not high enough level yet.",
        BuildRejection.QueueFull => "The waiting queue is full.",
        BuildRejection.AlreadyQueuedOnHex => "That hex is already at its construction-order limit.",
        BuildRejection.MaxLevelReached => "That building is already at its maximum level.",
        BuildRejection.LevelSkipped => "Levels must be built in order.",
        BuildRejection.LonghousePlacementNotAllowed =>
            "A settlement gets its longhouse from founding, not from the build queue.",
        BuildRejection.RequiredBuildingTooLow => "A required building is not high enough level yet.",
        BuildRejection.TowerLimitReached =>
            "You already hold as many towers as your longhouse level allows. Upgrade the longhouse to raise the limit.",
        BuildRejection.GreatStorehouseNeedsStorageHouses =>
            "Max out more storage houses first: each Great Storehouse needs one more Storage House at level 25 than you have Great Storehouses.",
        BuildRejection.ShrineGodAlreadyOnIsland => "That god already has a shrine on this island.",
        BuildRejection.SettlementAlreadyHasShrine => "This settlement already has a shrine.",
        BuildRejection.PalisadeWouldBranch =>
            "A wall never branches: that hex would leave a wall hex with three or more wall neighbours.",
        BuildRejection.GateNotOnStraight =>
            "A gate only stands between two opposite wall hexes, so the wall stays straight through it.",
        BuildRejection.NewPlacementDisabled => "That building can no longer be built; existing ones keep working.",
        BuildRejection.BridgeNeedsWideRiver =>
            "A bridge only spans a wide river crossing: streams can be waded and other river tiles take no bridge.",
        BuildRejection.NoBuildingOnHex => "There is no building to raze on that hex.",
        BuildRejection.LonghouseCannotBeRazed => "The longhouse cannot be razed.",
        BuildRejection.NoFreeSlot =>
            "Every construction slot is busy. Premium settlements can queue extra builds to wait for a free slot.",
        BuildRejection.QueueLockedWithoutPremium =>
            "Your waiting builds stay in the queue and start as slots free up, but without Premium you can't add new ones until all of them have started.",
        _ => "Refused.",
    };

    private static string DescribeQuest(QuestRejection rejection) => rejection switch
    {
        QuestRejection.UnknownQuest => "There is no such quest.",
        QuestRejection.AlreadyClaimed => "This quest's reward was already claimed.",
        QuestRejection.NotCompleted => "This quest is not completed yet.",
        QuestRejection.NotFirstSettlement => "Quests are only available on your first settlement.",
        _ => "Refused.",
    };

    private static string DescribeFeast(FeastRejection rejection) => rejection switch
    {
        FeastRejection.NoTownSquare => "A feast needs a standing Town Square.",
        FeastRejection.AlreadyRunning => "A feast is already running in this settlement.",
        FeastRejection.NotEnoughResources =>
            "Not enough resources (some may be reserved for queued construction).",
        _ => "Refused.",
    };

    private static string DescribeTrain(TrainRejection rejection) => rejection switch
    {
        TrainRejection.UnitNotAvailable =>
            "That unit isn't available yet — check its required longhouse level and training building.",
        TrainRejection.TrainingQueueFull =>
            $"The training queue is full (max {Settlement.MaxTrainingPartsPerBuilding} orders per building).",
        TrainRejection.NotEnoughResources =>
            "Not enough resources (some may be reserved for queued construction).",
        TrainRejection.InvalidCount => "Count must be at least 1.",
        TrainRejection.SettlementNotCoastal => "Ships can only be trained at a settlement that claims a shoreline hex.",
        TrainRejection.BuildingOutsideRealm =>
            "The building that trains this unit stands outside your realm and has no function until your realm reaches it again.",
        TrainRejection.WrongBuilding => "There is no building that trains this unit on that hex.",
        TrainRejection.PremiumRequired => "Splitting an order for the fastest finish needs premium.",
        TrainRejection.BuildingLevelTooLow => "This building is too low a level to train that unit.",
        _ => "Refused.",
    };

    private static bool TryParseSplit(string? value, out TrainingSplit split)
    {
        (var valid, split) = value switch
        {
            null or "" or "here" => (true, TrainingSplit.Here),
            "evenly" => (true, TrainingSplit.Evenly),
            "fastest" => (true, TrainingSplit.Fastest),
            _ => (false, TrainingSplit.Here),
        };
        return valid;
    }
}
