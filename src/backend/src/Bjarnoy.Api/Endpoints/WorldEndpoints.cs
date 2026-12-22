using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.Worlds;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.Services.PlotReservations;
using Bjarnoy.Infrastructure.World;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Api.Endpoints;

public static class WorldEndpoints
{
    public static IEndpointRouteBuilder MapWorldEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var worlds = app.MapGroup("/api/v1/worlds")
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Worlds")
            .WithApiKeyFeature(ApiKeyFeature.Worlds);

        worlds.MapGet("/", ListWorlds)
            .WithName("ListWorlds")
            .WithSummary("Lists every world on this server with the minimal public fields (WorldSummaryResponse).");

        // Registered ahead of "/{worldId:guid}" for readability, though the
        // ":guid" constraint on that route already keeps "joinable" from
        // ever matching it.
        worlds.MapGet("/joinable", ListJoinableWorlds)
            .WithName("ListJoinableWorlds")
            .WithSummary("Lists every world with the player-facing fields needed to pick one to join.");

        worlds.MapGet("/{worldId:guid}", GetWorld)
            .WithName("GetWorld")
            .WithSummary("Fetches a single world.");

        worlds.MapGet("/{worldId:guid}/membership", GetMembership)
            .WithName("GetWorldMembership")
            .WithSummary("Whether the requesting owner already has a settlement in this world.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/islands", GetIslands)
            .WithName("GetWorldIslands")
            .WithSummary("Lists the islands of a world (labels, giants, camps, walls, towers) without their terrain tiles and start positions; camps only for the islands the caller has seen part of.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/terrain-chunks", GetTerrainChunkManifest)
            .WithName("GetWorldTerrainChunks")
            .WithSummary("How many chunks the river and bog tiles of the world's islands are cut into, with each chunk's ETag.");

        worlds.MapGet("/{worldId:guid}/terrain-chunks/{chunk:int}", GetTerrainChunk)
            .WithName("GetWorldTerrainChunk")
            .WithSummary("The river and bog tiles of one chunk of the world's islands (gzip, cached, ETag).");

        worlds.MapGet("/{worldId:guid}/start-positions", GetStartPositions)
            .WithName("GetWorldStartPositions")
            .WithSummary("The founding plots of every island of the world (gzip, cached, ETag).");

        worlds.MapGet("/{worldId:guid}/camps", GetCamps)
            .WithName("GetWorldCamps")
            .WithSummary(
                "The live state (garrison, calm, clears, loot left) at the world's game time of every wildlife camp on an island the caller has seen part of, optionally for one island (islandId). " +
                "Optional islands (comma-separated island ids, at most 256; more or a malformed id is a 400) narrows it to those of them the caller has seen; absent means every seen island.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/foreign-armies", GetForeignArmies)
            .WithName("GetWorldForeignArmies")
            .WithSummary("The marching armies of other players inside the caller's sight, each with only the short stretch of its route ahead.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/walls", GetWalls)
            .WithName("GetWorldWalls")
            .WithSummary(
                "Every standing palisade/gate hex of rival settlements that lies on a hex the caller has explored (their own walls excluded). " +
                "Optional islands (comma-separated island ids, at most 256; more or a malformed id is a 400) narrows it to those of them the caller has seen; absent means every seen island.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/rival-buildings", GetRivalBuildings)
            .WithName("GetWorldRivalBuildings")
            .WithSummary(
                "Every building of rival settlements, standing or under construction, that lies on a hex the caller has explored, of any type (their own buildings excluded). " +
                "Optional islands (comma-separated island ids, at most 256; more or a malformed id is a 400) narrows it to those of them the caller has seen; absent means every seen island.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/claim-holders", GetClaimHolders)
            .WithName("GetWorldClaimHolders")
            .WithSummary("Who holds each hex the caller sees (the first-claim rule), as runs per holder settlement with the holder's linked realm id.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/own-buildings", GetOwnBuildings)
            .WithName("GetWorldOwnBuildings")
            .WithSummary("Every building of every settlement of the caller, standing or under construction, so a client can draw one it has not opened.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/own-build-orders", GetOwnBuildOrders)
            .WithName("GetWorldOwnBuildOrders")
            .WithSummary("The active build queue of each of the caller's realms (one row per realm, its oldest member), so a client can show the construction progress of a settlement it has not opened.")
            .RequireCallerRealm()
            .WithConcurrencyRetry();

        worlds.MapGet("/{worldId:guid}/tiles", GetTiles)
            .WithName("GetWorldTiles")
            .WithSummary("Returns the terrain of an axial rectangle of hexes.");

        worlds.MapGet("/{worldId:guid}/fog-chunks", GetFogChunks)
            .WithName("GetWorldFogChunks")
            .WithSummary(
                "The requesting player's fog-of-war mask for a rectangle of 64x64-texel chunks, " +
                "one RGBA8 PNG per chunk (map-fog-v2.md §2.2/§3).")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/fog-overview", GetFogOverview)
            .WithName("GetWorldFogOverview")
            .WithSummary(
                "The requesting player's whole-world coarse fog overview as one RGBA8 PNG " +
                "(map-fog-v2.md §3, Overview), sampled by the client where its chunk window has no data.")
            .RequireCallerRealm();

        worlds.MapGet("/{worldId:guid}/plot-suggestion", GetPlotSuggestion)
            .WithName("GetPlotSuggestion")
            .WithSummary("The plot this visitor is offered to found on, pinned across reloads.")
            .RequireCallerRealm();

        worlds.MapDelete("/{worldId:guid}/plot-suggestion", ReleasePlotSuggestion)
            .WithName("ReleasePlotSuggestion")
            .WithSummary("Releases this visitor's held plot suggestion (e.g. \"pick a different island\").")
            .RequireCallerRealm();

        return app;
    }

    /// <summary>
    /// The minimal public listing (<see cref="WorldSummaryResponse"/>) — world
    /// creation is admin-only now (<c>POST /api/v1/admin/worlds</c>), so this
    /// no longer needs to hand back <see cref="WorldResponse"/>'s full,
    /// map-reproducing shape (seed/radius/generation) to any anonymous
    /// caller. <see cref="GetWorld"/> below is still where a client fetches
    /// the full config for a world it has actually picked.
    /// </summary>
    private static async Task<Ok<IReadOnlyList<WorldSummaryResponse>>> ListWorlds(
        ClaimsPrincipal user,
        WorldService worlds,
        AdminPermissionService permissions,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        var isAdmin = await AdminWorldsAsync(user, permissions, cancellationToken);
        var entities = (await worlds.GetWorldsAsync(cancellationToken))
            .Where(w => isAdmin(w.Id) || (!w.Hidden && w.IsProvisioned))
            .ToList();
        var playerCounts = await worlds.GetPlayerCountsAsync(cancellationToken);
        var now = timeProvider.GetUtcNow();

        IReadOnlyList<WorldSummaryResponse> response =
        [
            .. entities.Select(w => WorldSummaryResponse.From(w, playerCounts.GetValueOrDefault(w.Id), now)),
        ];

        return TypedResults.Ok(response);
    }

    /// <summary>
    /// The player-facing listing for the "join another world" flow: anonymous
    /// (a player browsing worlds to join has no settlement, and so no owner
    /// id, yet), and deliberately narrower than <see cref="ListWorlds"/> —
    /// see <see cref="JoinableWorldResponse"/>. A world closed to new players
    /// stays in the list for a caller who already has a settlement there
    /// (resolved per world like <see cref="GetMembership"/>), so they can
    /// still switch back to it.
    /// </summary>
    private static async Task<Ok<IReadOnlyList<JoinableWorldResponse>>> ListJoinableWorlds(
        HttpContext httpContext,
        WorldService worlds,
        SettlementService settlements,
        RealmDirectory realms,
        AdminPermissionService permissions,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        var isAdmin = await AdminWorldsAsync(httpContext.User, permissions, cancellationToken);
        var entities = new List<WorldEntity>();
        foreach (var w in await worlds.GetWorldsAsync(cancellationToken))
        {
            if (isAdmin(w.Id)
                || (!w.Hidden && w.IsProvisioned
                    && (!w.JoinsClosed || await CallerHasSettlementAsync(httpContext, w.Id, settlements, realms, cancellationToken))))
            {
                entities.Add(w);
            }
        }

        var playerCounts = await worlds.GetPlayerCountsAsync(cancellationToken);
        var now = timeProvider.GetUtcNow();

        IReadOnlyList<JoinableWorldResponse> response =
        [
            .. entities.Select(w => JoinableWorldResponse.From(w, playerCounts.GetValueOrDefault(w.Id), now)),
        ];

        return TypedResults.Ok(response);
    }

    /// <summary>
    /// Whether the caller may see a hidden or not yet provisioned world: they hold <c>admin.worlds</c> (read) for that world.
    /// Anonymous callers hold nothing.
    /// </summary>
    private static async Task<Func<Guid, bool>> AdminWorldsAsync(
        ClaimsPrincipal user, AdminPermissionService permissions, CancellationToken cancellationToken)
    {
        if (user.GetUserId() is not { } id)
        {
            return _ => false;
        }

        var allowed = (await permissions.GetAsync(id, cancellationToken)).WorldsWith(ApiKeyFeature.AdminWorlds, ApiKeyAccess.Read);
        return worldId => allowed is null || allowed.Contains(worldId);
    }

    private static async Task<bool> CallerHasSettlementAsync(
        HttpContext httpContext,
        Guid worldId,
        SettlementService settlements,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        return realm.Outcome == CallerRealmOutcome.Resolved
            && await settlements.FindByOwnerAsync(worldId, realm.OwnerId!, cancellationToken) is not null;
    }

    /// <summary>
    /// The full, map-reproducing world config (seed, radius, generation,
    /// movement) — deliberately still public, unlike <see cref="ListWorlds"/>'s
    /// minimal summary above. The game client builds its map entirely
    /// client-side from this seed/generation pair (see
    /// <c>stores/world.ts</c>'s <c>bootstrapLiveWorld</c>), including
    /// anonymously: the landing page previews terrain before a visitor has
    /// founded anything, so there is no owner to gate this behind. And it
    /// would gate nothing anyway — <c>GET /worlds/{worldId}/tiles</c> already
    /// serves the exact same terrain to any caller on demand.
    /// </summary>
    private static async Task<Results<Ok<WorldResponse>, NotFound<ProblemDetails>>> GetWorld(
        Guid worldId,
        WorldService worlds,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var islandCount = await worlds.GetIslandCountAsync(worldId, cancellationToken);
        var playerCount = await worlds.GetPlayerCountAsync(worldId, cancellationToken);
        return TypedResults.Ok(WorldResponse.From(world, islandCount, playerCount, timeProvider.GetUtcNow()));
    }

    /// <summary>
    /// Purely a read: the "join another world" flow's per-world check before
    /// offering a plot, so it must never take a plot reservation or otherwise
    /// touch <see cref="PlotReservationService"/> the way
    /// <see cref="GetPlotSuggestion"/> does. Resolves which realm to answer
    /// for via <see cref="CallerRealmResolver"/> — a claimed player's JWT
    /// finds their realm even from a browser that never founded anything, and
    /// a <see cref="CallerRealmOutcome.Refused"/> header (someone else's
    /// already-claimed realm) is reported the same as no membership at all:
    /// this is a membership check, not an ownership proof, so it has nothing
    /// to refuse with a 403 over.
    /// </summary>
    private static async Task<Results<Ok<WorldMembershipResponse>, NotFound<ProblemDetails>, BadRequest<ProblemDetails>>>
        GetMembership(
            Guid worldId,
            HttpContext httpContext,
            WorldService worlds,
            SettlementService settlements,
            RealmDirectory realms,
            CancellationToken cancellationToken)
    {
        if (await worlds.GetWorldAsync(worldId, cancellationToken) is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return TypedResults.BadRequest(MissingOwnerIdProblem());
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return TypedResults.Ok(new WorldMembershipResponse(worldId, null, null));
        }

        var settlement = await settlements.FindByOwnerAsync(worldId, realm.OwnerId!, cancellationToken);

        return TypedResults.Ok(new WorldMembershipResponse(
            worldId, settlement?.Id.ToString(), settlement?.Name));
    }

    /// <summary>
    /// The islands of a world — labels, start positions and the rest are the same for everyone, but
    /// <see cref="IslandResponse.Camps"/> ships only for islands the caller has seen part of (<see cref="SeenIslandIdsAsync"/>);
    /// every other island answers an empty camp list.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<IslandResponse>>, NotFound<ProblemDetails>>> GetIslands(
        Guid worldId,
        HttpContext httpContext,
        WorldService worlds,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        PlotReservationService reservations,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var islands = await worlds.GetIslandSummariesAsync(worldId, cancellationToken);

        // Wasted islands are hidden — as far as this player-facing endpoint
        // is concerned, sea — until the world's endboss has actually
        // triggered. They carry no start positions anyway, but excluding
        // them outright also keeps them off the world map/labels before the
        // reveal, not just un-founded on.
        if (world.EndbossTriggeredAt is null)
        {
            islands = [.. islands.Where(i => !i.IsWasted)];
        }

        var seen = await SeenIslandIdsAsync(worldId, httpContext, exploredArea, realms, reservations, cancellationToken);
        IReadOnlyList<IslandResponse> response = [.. islands.Select(i => IslandResponse.From(i, seen.Contains(i.Id)))];

        return TypedResults.Ok(response);
    }

    /// <summary>The manifest of <see cref="GetTerrainChunk"/>: the chunk count and each chunk's ETag.</summary>
    private static async Task<Results<Ok<TerrainChunkManifestResponse>, NotFound<ProblemDetails>>> GetTerrainChunkManifest(
        Guid worldId,
        WorldService worlds,
        DbContextOptions<WorldDbContext> dbOptions,
        IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions> json,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var chunks = await IslandPayloads.TerrainAsync(dbOptions, json.Value.SerializerOptions, worldId, world.EndbossTriggeredAt is not null, cancellationToken);
        return TypedResults.Ok(chunks.Manifest());
    }

    /// <summary>One terrain chunk, served from the in-memory gzip bytes (see <see cref="IslandPayloads"/>).</summary>
    private static async Task<IResult> GetTerrainChunk(
        Guid worldId,
        int chunk,
        HttpContext httpContext,
        WorldService worlds,
        DbContextOptions<WorldDbContext> dbOptions,
        IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions> json,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var chunks = await IslandPayloads.TerrainAsync(dbOptions, json.Value.SerializerOptions, worldId, world.EndbossTriggeredAt is not null, cancellationToken);
        if (chunk < 0 || chunk >= chunks.Count)
        {
            var problem = new ProblemDetails
            {
                Title = "No such terrain chunk.",
                Detail = $"The world's terrain has {chunks.Count} chunk(s), numbered from 0.",
                Status = StatusCodes.Status404NotFound,
            };
            problem.Extensions["error"] = "terrain_chunk_not_found";
            return TypedResults.NotFound(problem);
        }

        // A computed chunk's tag is known before it exists: a client that holds it is answered without computing the chunk.
        return chunks.TagsKnownBeforeBuild
            ? new GzipPayloadResult(chunks.ETagOf(chunk), () => chunks.ChunkAsync(chunk, cancellationToken))
            : new GzipPayloadResult(await chunks.ChunkAsync(chunk, cancellationToken));
    }

    /// <summary>Every island's founding plots, served from the in-memory gzip bytes (see <see cref="IslandPayloads"/>).</summary>
    private static async Task<IResult> GetStartPositions(
        Guid worldId,
        WorldService worlds,
        DbContextOptions<WorldDbContext> dbOptions,
        IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions> json,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var payload = await IslandPayloads.StartPositionsAsync(dbOptions, json.Value.SerializerOptions, worldId, world.EndbossTriggeredAt is not null, cancellationToken);
        return new GzipPayloadResult(payload);
    }

    /// <summary>
    /// The islands the caller has seen part of (<see cref="ExploredAreaService.SeenIslandIdsAsync"/>), plus the island of
    /// their pinned pre-founding plot suggestion. A caller that does not resolve to a realm, or has no explored area,
    /// has seen none. The one cutoff for the camp data of <see cref="GetIslands"/> and <see cref="GetCamps"/>.
    /// </summary>
    private static async Task<HashSet<Guid>> SeenIslandIdsAsync(
        Guid worldId,
        HttpContext httpContext,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        PlotReservationService reservations,
        CancellationToken cancellationToken,
        IReadOnlySet<Guid>? requested = null)
    {
        if (requested is { Count: 0 })
        {
            return [];
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return [];
        }

        var area = await exploredArea.GetAsync(worldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            return [];
        }

        var seen = await exploredArea.SeenIslandIdsAsync(
            area, reservations.PinnedIslandId(worldId, realm.OwnerId!), among: requested, cancellationToken: cancellationToken);
        if (requested is not null)
        {
            seen.IntersectWith(requested);
        }

        return seen;
    }

    /// <summary>
    /// The live state of every wildlife camp at the world's game clock, optionally narrowed to one island, limited to the
    /// islands the caller has seen part of like <see cref="IslandResponse.Camps"/> (<see cref="SeenIslandIdsAsync"/>).
    /// Read-only — a camp's garrison is settled in memory from its stored snapshot,
    /// never written on this path. Wasted islands' camps stay hidden until the endboss has triggered, like the islands.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<CampStateResponse>>, NotFound<ProblemDetails>, ValidationProblem>> GetCamps(
        Guid worldId,
        Guid? islandId,
        string? islands,
        HttpContext httpContext,
        WorldService worlds,
        CampService campService,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        PlotReservationService reservations,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var now = world.ToClock().ToGameTime(timeProvider.GetUtcNow());
        var seen = await SeenIslandIdsAsync(worldId, httpContext, exploredArea, realms, reservations, cancellationToken, requested);
        var camps = await campService.LoadCampsAsync(
            worldId, now, islandId, includeWasted: world.EndbossTriggeredAt is not null, cancellationToken, islandIds: seen);
        var realm = await campService.LoadRealmAsync(worldId, now, cancellationToken, [.. camps.Select(c => c.IslandId).Distinct()]);

        IReadOnlyList<CampStateResponse> response = [.. camps.Select(c => CampStateResponse.From(c, now, realm))];
        return TypedResults.Ok(response);
    }

    /// <summary>
    /// The marching armies of other players inside the caller's sight (<see cref="ForeignArmyService"/>, <c>docs/design/map-fog-v2.md</c> §1g).
    /// A caller that does not resolve to a realm sees none.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<ForeignArmyResponse>>, NotFound<ProblemDetails>>> GetForeignArmies(
        Guid worldId,
        HttpContext httpContext,
        WorldService worlds,
        ForeignArmyService foreignArmies,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<ForeignArmyResponse>>([]);
        }

        var now = world.ToClock().ToGameTime(timeProvider.GetUtcNow());
        return TypedResults.Ok(await ForeignArmyReads.ForCallerAsync(httpContext, worldId, realm.OwnerId!, now, foreignArmies, db, cancellationToken));
    }

    /// <summary>
    /// The standing wall hexes (level 1 or more) of the world's rival settlements, so a live client can draw, hit-test and plan routes
    /// around walls it never fetched a settlement for. A wall is listed when its own hex is in the caller's visible area (explored ground plus where the fog is not yet
    /// fully opaque), whether or not its settlement's centre is (<see cref="RivalVisibility"/>); the caller's own settlements are left out (their walls already ship in
    /// their own settlement read). No resolvable realm or world answers an empty list.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<WallResponse>>, ValidationProblem>> GetWalls(
        Guid worldId,
        string? islands,
        HttpContext httpContext,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<WallResponse>>([]);
        }

        var area = await exploredArea.GetAsync(worldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            return TypedResults.Ok<IReadOnlyList<WallResponse>>([]);
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);
        var onIslands = await IslandScope.VisibleAsync(requested, area, exploredArea, cancellationToken);
        var sights = await RivalVisibility.ForAsync(
            exploredArea, area, await settlements.GetOnIslandsAsync(worldId, onIslands, cancellationToken),
            s => RivalVisibility.IsMine(s, realm.OwnerId!, callerUserId), withLabels: false,
            (await PlayerRealms.ResolveIslandsAsync(
                db, worldId, onIslands, await PlayerRealms.GameNowAsync(db, worldId, timeProvider.GetUtcNow(), cancellationToken),
                cancellationToken: cancellationToken)).Realms,
            cancellationToken);

        IReadOnlyList<WallResponse> response =
        [
            .. sights.SelectMany(sight => sight.VisibleStandingBuildings
                .Where(b => b.Type is BuildingType.Palisade or BuildingType.PalisadeGate)
                .OrderBy(b => b.Q).ThenBy(b => b.R)
                .Select(b => new WallResponse(
                    b.Q, b.R, b.Type.ToWireName(), b.Level, sight.Settlement.Id,
                    sight.Settlement.UserId == SystemUserIds.Abandoned ? null : sight.Settlement.UserId,
                    b.OutsideRealmSince is not null))),
            .. (await RivalVisibility.OwnerlessVisibleAsync(db, exploredArea, area, worldId, onIslands, cancellationToken))
                .Where(b => b.Level >= 1 && b.Type is BuildingType.Palisade or BuildingType.PalisadeGate)
                .Select(b => new WallResponse(b.Q, b.R, b.Type.ToWireName(), b.Level, null, null, b.OutsideRealmSince is not null)),
        ];

        return TypedResults.Ok(response);
    }

    /// <summary>
    /// Every building of the world's rival settlements and every building that belongs to no one, any type and level (a level-0 construction site included), that stands on a hex
    /// in the caller's visible area, one row per hex, so a live client can draw what it sees of a rival it never fetched a settlement for. Gated per hex
    /// like <see cref="GetWalls"/> (<see cref="RivalVisibility"/>): nothing about a hex out of sight is sent, with one exception: a
    /// rival's towers and Longhouse are sent when any hex of their claim disc is visible, wherever they stand themselves (the client
    /// draws the realm border from those discs). The caller's own buildings are left out. No resolvable realm or world answers an empty list.
    /// </summary>
    private static async Task<Results<Ok<IReadOnlyList<RivalBuildingResponse>>, ValidationProblem>> GetRivalBuildings(
        Guid worldId,
        string? islands,
        HttpContext httpContext,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<RivalBuildingResponse>>([]);
        }

        var area = await exploredArea.GetAsync(worldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            return TypedResults.Ok<IReadOnlyList<RivalBuildingResponse>>([]);
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);
        var onIslands = await IslandScope.VisibleAsync(requested, area, exploredArea, cancellationToken);
        var sights = await RivalVisibility.ForAsync(
            exploredArea, area, await settlements.GetOnIslandsAsync(worldId, onIslands, cancellationToken),
            s => RivalVisibility.IsMine(s, realm.OwnerId!, callerUserId), withLabels: false,
            (await PlayerRealms.ResolveIslandsAsync(
                db, worldId, onIslands, await PlayerRealms.GameNowAsync(db, worldId, timeProvider.GetUtcNow(), cancellationToken),
                cancellationToken: cancellationToken)).Realms,
            cancellationToken);

        IReadOnlyList<RivalBuildingResponse> response =
        [
            .. sights.SelectMany(sight => sight.VisibleBuildings
                .OrderBy(b => b.Q).ThenBy(b => b.R)
                .Select(b => new RivalBuildingResponse(
                    b.Q, b.R, b.Type.ToWireName(), b.Level, sight.Settlement.Id,
                    sight.Settlement.UserId == SystemUserIds.Abandoned ? null : sight.Settlement.UserId,
                    b.OutsideRealmSince is not null))),
            .. (await RivalVisibility.OwnerlessVisibleAsync(db, exploredArea, area, worldId, onIslands, cancellationToken))
                .Select(b => new RivalBuildingResponse(b.Q, b.R, b.Type.ToWireName(), b.Level, null, null, b.OutsideRealmSince is not null)),
        ];

        return TypedResults.Ok(response);
    }

    /// <summary>
    /// The holder of every held hex that lies in the caller's visible area (<see cref="RivalVisibility"/>'s rule: explored ground plus where
    /// the fog is not yet fully opaque), from the stored claims (<c>docs/tech/realm-claims.md</c>, <see cref="RealmClaims"/>): one entry per
    /// holder settlement with its hexes as horizontal runs, and the settlement's linked realm id (<see cref="LinkedRealmNames"/>), the key
    /// the client draws a rival border by. The caller's own held hexes are included. Only the islands of the <c>islands</c> query (narrowed to
    /// what the caller has seen, <see cref="IslandScope"/>) and of the caller's own settlements are resolved and labelled, never the whole
    /// world. No resolvable realm or world answers an empty list.
    /// </summary>
    private static async Task<Results<Ok<ClaimHoldersResponse>, ValidationProblem>> GetClaimHolders(
        Guid worldId,
        string? islands,
        HttpContext httpContext,
        SettlementService settlements,
        ExploredAreaService exploredArea,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        if (IslandScope.TryParse(islands, out var requested) is { } invalid)
        {
            return invalid;
        }

        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok(new ClaimHoldersResponse([]));
        }

        var area = await exploredArea.GetAsync(worldId, realm.OwnerId!, persist: false, cancellationToken);
        if (area is null)
        {
            return TypedResults.Ok(new ClaimHoldersResponse([]));
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);
        var onIslands = new HashSet<Guid>(await IslandScope.VisibleAsync(requested, area, exploredArea, cancellationToken));
        onIslands.UnionWith(await settlements.GetOwnIslandIdsAsync(worldId, realm.OwnerId, callerUserId, cancellationToken));
        var giants = await WorldGiants.IndexAsync(db, worldId, cancellationToken);
        var resolved = await PlayerRealms.ResolveIslandsAsync(
            db, worldId, onIslands, await PlayerRealms.GameNowAsync(db, worldId, timeProvider.GetUtcNow(), cancellationToken), giants,
            cancellationToken: cancellationToken);

        var held = resolved.Holders.Holders().ToList();
        var visible = await exploredArea.VisibleAmongAsync(area, held.Select(h => h.Hex), cancellationToken);
        var visibleHolders = held.Where(h => visible.Contains(h.Hex)).ToList();
        // Only the holders that show: their settlements are on the resolved islands, so their linked realm's oldest member is too.
        var labels = await LinkedRealmNames.ForAsync(
            db, await settlements.GetLightByIdsAsync(visibleHolders.Select(h => h.SettlementId).Distinct().ToList(), cancellationToken),
            cancellationToken);

        IReadOnlyList<HexHolderResponse> holders =
        [
            .. visibleHolders
                .GroupBy(h => h.SettlementId)
                .OrderBy(g => g.Key)
                .Select(g => new HexHolderResponse(
                    g.Key,
                    labels.TryGetValue(g.Key, out var label) ? label.RealmId : g.Key,
                    HexRunResponse.From(g.Select(h => h.Hex)))),
        ];

        return TypedResults.Ok(new ClaimHoldersResponse(holders));
    }

    /// <summary>
    /// Every building of each of the caller's own settlements in the world, one row per hex, same shape as <see cref="GetRivalBuildings"/>.
    /// No fog gate: they are the caller's own. A client only loads the buildings of the settlement it has open, so this is how it draws
    /// the others. No resolvable realm or world answers an empty list.
    /// </summary>
    private static async Task<Ok<IReadOnlyList<RivalBuildingResponse>>> GetOwnBuildings(
        Guid worldId,
        HttpContext httpContext,
        SettlementService settlements,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<RivalBuildingResponse>>([]);
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);
        IReadOnlyList<RivalBuildingResponse> response =
        [
            .. (await settlements.GetOwnForWorldAsync(worldId, realm.OwnerId!, callerUserId, cancellationToken))
                .SelectMany(own => own.Buildings
                    .OrderBy(b => b.Q).ThenBy(b => b.R)
                    .Select(b => new RivalBuildingResponse(
                        b.Q, b.R, b.Type.ToWireName(), b.Level, own.Id,
                        own.UserId == SystemUserIds.Abandoned ? null : own.UserId,
                        b.OutsideRealmSince is not null))),
        ];

        return TypedResults.Ok(response);
    }

    /// <summary>
    /// The build queue of each of the caller's realms in the world, read from the settled linked group exactly as <c>GET /settlements/{id}</c>
    /// reads it (a realm's queue merges its members', so one row per realm, named by its oldest member). The settlement view only polls the
    /// open settlement; this is how a client learns when a build elsewhere completes and how long it still runs. No resolvable realm or
    /// world answers an empty list.
    /// </summary>
    private static async Task<Ok<IReadOnlyList<OwnBuildOrdersResponse>>> GetOwnBuildOrders(
        Guid worldId,
        HttpContext httpContext,
        SettlementService settlements,
        RealmDirectory realms,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome != CallerRealmOutcome.Resolved)
        {
            return TypedResults.Ok<IReadOnlyList<OwnBuildOrdersResponse>>([]);
        }

        var callerUserId = RivalVisibility.CallerUserId(httpContext.User);
        var result = new List<OwnBuildOrdersResponse>();
        var seenRealms = new HashSet<Guid>();

        // A realm's members all load with its group, so a settlement an earlier session already covered needs no group of its own.
        var covered = new HashSet<Guid>();
        foreach (var ownId in await settlements.GetOwnIdsAsync(worldId, realm.OwnerId, callerUserId, cancellationToken))
        {
            if (covered.Contains(ownId))
            {
                continue;
            }

            var session = await settlements.GetGroupAsync(ownId, cancellationToken);
            if (session is null)
            {
                continue;
            }

            var realmId = session.Store.RealmIdOf(ownId);
            foreach (var member in session.Members.Where(m => session.Store.RealmIdOf(m.Id) == realmId))
            {
                covered.Add(member.Id);
            }

            if (!seenRealms.Add(realmId))
            {
                continue;
            }

            var response = SettlementResponse.Build(session, realmId, session.Clock, session.Clock.ToGameTime(time.GetUtcNow()));
            result.Add(new OwnBuildOrdersResponse(realmId, response.Queue));
        }

        return TypedResults.Ok<IReadOnlyList<OwnBuildOrdersResponse>>(result);
    }

    /// <summary>
    /// Terrain for a window of the map. Derived from the world's seed on each
    /// call rather than read from a tile table — see <see cref="WorldService"/>.
    /// </summary>
    /// <summary>How far past a world's radius a tile window may reach and still use the world's cached sampler.</summary>
    private const int FarWindowMargin = 256;

    private static async Task<Results<Ok<TileChunkResponse>, NotFound<ProblemDetails>, ValidationProblem>> GetTiles(
        Guid worldId,
        int qMin,
        int qMax,
        int rMin,
        int rMax,
        WorldService worlds,
        WorldDbContext db,
        CancellationToken cancellationToken)
    {
        var errors = new Dictionary<string, string[]>();

        if (qMax < qMin)
        {
            errors[nameof(qMax)] = [$"{nameof(qMax)} must be greater than or equal to {nameof(qMin)}."];
        }

        if (rMax < rMin)
        {
            errors[nameof(rMax)] = [$"{nameof(rMax)} must be greater than or equal to {nameof(rMin)}."];
        }

        if (errors.Count == 0)
        {
            var requested = (long)(qMax - qMin + 1) * (rMax - rMin + 1);
            if (requested > WorldService.MaxTilesPerRequest)
            {
                errors["range"] =
                [
                    $"Requested {requested} tiles; at most {WorldService.MaxTilesPerRequest} " +
                    "may be fetched in one call.",
                ];
            }
        }

        if (errors.Count > 0)
        {
            return TypedResults.ValidationProblem(errors);
        }

        var world = await worlds.GetWorldAsync(worldId, cancellationToken);
        if (world is null)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        // The cached sampler keeps what it computes for every grid cell it touches, so only a window on the world may use it:
        // one that reaches far past the rim (all sea) gets a throwaway sampler, as every request did before, and cannot grow
        // the cache without bound.
        var rim = world.Radius + FarWindowMargin;
        var sampler = Math.Max(Math.Max(Math.Abs(qMin), Math.Abs(qMax)), Math.Max(Math.Abs(rMin), Math.Abs(rMax))) <= rim
            ? await WorldTerrain.UnrevealedSamplerAsync(db, world, cancellationToken)
            : await WorldTerrain.ThrowawaySamplerAsync(db, world, cancellationToken);
        IReadOnlyList<TileResponse> tiles =
        [
            .. WorldService.GetTiles(sampler, qMin, qMax, rMin, rMax).Select(TileResponse.From),
        ];

        return TypedResults.Ok(new TileChunkResponse(worldId, qMin, qMax, rMin, rMax, tiles));
    }

    /// <summary>
    /// Scoped player-side via <see cref="CallerRealmResolver"/> — anonymous
    /// play resolves purely off <see cref="OwnershipGate.OwnerIdHeaderName"/>
    /// as before, but a claimed player's JWT now resolves to their realm's
    /// own founding owner id even from a browser that never founded anything
    /// (a new-browser login), and a header naming someone else's already-claimed
    /// realm is refused with 403 rather than handed that realm's fog history.
    /// Per <c>map-fog-v2.md</c> §1f, this endpoint must stay player-scoped
    /// even though <c>/tiles</c> above is deliberately open. The resolved
    /// owner id is passed straight through to <see cref="FogChunkService"/>
    /// unchanged — its explored-tile history is keyed by <c>OwnerId</c>,
    /// which is exactly why the resolver hands back the realm's original one
    /// rather than anything from this request.
    /// </summary>
    /// <remarks>
    /// The rectangle is inclusive on both ends, in chunk coordinates
    /// (<c>cuMin..cuMax</c> x <c>cvMin..cvMax</c>, see <c>FogChunkLayout</c>),
    /// mirroring <see cref="GetTiles"/>'s <c>qMin..qMax</c> shape. The
    /// response's <c>ETag</c> covers the whole rectangle, so the SPA's
    /// re-poll of an unchanged viewport is a 304 with no body.
    /// </remarks>
    private static async Task<IResult> GetFogChunks(
        Guid worldId,
        int cuMin,
        int cuMax,
        int cvMin,
        int cvMax,
        HttpContext httpContext,
        FogChunkService fogChunks,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return TypedResults.BadRequest(MissingOwnerIdProblem());
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return NotOwnerRefusal();
        }

        var result = await fogChunks.GetChunksAsync(worldId, realm.OwnerId!, cuMin, cuMax, cvMin, cvMax, cancellationToken);
        switch (result.Rejection)
        {
            case FogChunkRejection.WorldNotFound:
                return TypedResults.NotFound(WorldNotFoundProblem());
            case FogChunkRejection.InvalidRange:
                return TypedResults.ValidationProblem(new Dictionary<string, string[]>
                {
                    ["range"] = ["cuMax/cvMax must be greater than or equal to cuMin/cvMin."],
                });
            case FogChunkRejection.TooManyChunks:
                return TypedResults.ValidationProblem(new Dictionary<string, string[]>
                {
                    ["range"] = [$"At most {FogChunkService.MaxChunksPerRequest} chunks may be fetched in one call."],
                });
        }

        var eTag = $"\"{result.ETag}\"";
        if (httpContext.Request.Headers.IfNoneMatch == eTag)
        {
            return TypedResults.StatusCode(StatusCodes.Status304NotModified);
        }

        httpContext.Response.Headers.ETag = eTag;
        return TypedResults.Ok(FogChunksResponse.From(cuMin, cuMax, cvMin, cvMax, result.Chunks!));
    }

    /// <summary>
    /// <c>GET /worlds/{id}/fog-overview</c>: the caller's whole-world coarse fog mask, scoped like
    /// <see cref="GetFogChunks"/>. The ETag is the overview's version hash, so an unchanged world is a 304.
    /// </summary>
    private static async Task<IResult> GetFogOverview(
        Guid worldId,
        HttpContext httpContext,
        FogOverviewService fogOverview,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return TypedResults.BadRequest(MissingOwnerIdProblem());
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return NotOwnerRefusal();
        }

        var result = await fogOverview.GetAsync(worldId, realm.OwnerId!, cancellationToken);
        if (result.Rejection == FogOverviewRejection.WorldNotFound)
        {
            return TypedResults.NotFound(WorldNotFoundProblem());
        }

        var eTag = $"\"{result.Version}\"";
        if (httpContext.Request.Headers.IfNoneMatch == eTag)
        {
            return TypedResults.StatusCode(StatusCodes.Status304NotModified);
        }

        httpContext.Response.Headers.ETag = eTag;
        return TypedResults.Ok(new FogOverviewResponse(
            result.Factor,
            result.Bounds.MinU,
            result.Bounds.MinV,
            result.Width,
            result.Height,
            result.Version!,
            Convert.ToBase64String(result.Png!)));
    }

    /// <summary>
    /// Backend-owned counterpart to the landing page's old client-side plot
    /// finder — see <see cref="PlotReservationService"/>. Same
    /// <see cref="CallerRealmResolver"/>-based scoping as <see cref="GetFogChunks"/>
    /// (a claimed player's JWT resolves to their realm even from a fresh
    /// browser, and someone else's already-claimed realm under the header is
    /// refused with 403) — never echoes any owner id, IP, or another
    /// visitor's reservation back to the caller.
    /// </summary>
    private static async Task<IResult> GetPlotSuggestion(
        Guid worldId,
        HttpContext httpContext,
        PlotReservationService reservations,
        SettlementService settlements,
        RealmDirectory realms,
        WorldDbContext db,
        TimeProvider timeProvider,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return TypedResults.BadRequest(MissingOwnerIdProblem());
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return NotOwnerRefusal();
        }

        var ipKey = httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var fingerprintKey = ClientFingerprint.Derive(httpContext.Request.Headers);

        var result = await reservations.GetOrRefreshAsync(
            worldId, realm.OwnerId!, ipKey, fingerprintKey, cancellationToken);

        switch (result.Rejection)
        {
            case PlotSuggestionRejection.WorldNotFound:
                return TypedResults.NotFound(new ProblemDetails
                {
                    Title = "World not found.",
                    Status = StatusCodes.Status404NotFound,
                });
            case PlotSuggestionRejection.AlreadyFounded:
            {
                var problem = new ProblemDetails
                {
                    Title = "Already founded.",
                    Detail = "This visitor already has a settlement in this world.",
                    Status = StatusCodes.Status409Conflict,
                };
                problem.Extensions["rejection"] = result.Rejection.ToString();
                problem.Extensions["existingSettlementId"] = result.ExistingSettlementId;
                return TypedResults.Conflict(problem);
            }

            case PlotSuggestionRejection.NoPlotAvailable:
            {
                var problem = new ProblemDetails
                {
                    Title = "No plot available.",
                    Detail = "Every founding plot in this world is currently taken or held.",
                    Status = StatusCodes.Status409Conflict,
                };
                problem.Extensions["rejection"] = result.Rejection.ToString();
                return TypedResults.Conflict(problem);
            }
        }

        // Always fresh — re-validated against live state on every call, so a
        // cached response would just be wrong the moment anything changes.
        httpContext.Response.Headers.CacheControl = "no-store";

        var suggestion = result.Suggestion!;

        var callerIdClaim = httpContext.User.Identity?.IsAuthenticated == true
            ? httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier)
            : null;
        var callerUserId = Guid.TryParse(callerIdClaim, out var parsedCallerId) ? parsedCallerId : (Guid?)null;

        var islandSettlementEntities = await settlements.GetForIslandAsync(suggestion.IslandId, cancellationToken);
        var labels = await LinkedRealmNames.ForAsync(db, islandSettlementEntities, cancellationToken);
        bool IsMine(Bjarnoy.Infrastructure.Entities.SettlementEntity s) =>
            s.OwnerId == realm.OwnerId || (callerUserId is not null && s.UserId == callerUserId);
        var relationOf = await SettlementRelations.ForCallerAsync(db, worldId, callerUserId, IsMine, cancellationToken);
        IReadOnlyList<SettlementSummary> islandSettlements =
        [
            .. islandSettlementEntities.Select(s => SettlementSummary.From(s, IsMine(s), labels[s.Id], relationOf(s), new HexCoord(s.CentreQ, s.CentreR))),
        ];

        return TypedResults.Ok(new PlotSuggestionResponse(
            suggestion.IslandId,
            new TileCoordinate(suggestion.Plot.Q, suggestion.Plot.R),
            [.. suggestion.Alternatives.Select(a => new TileCoordinate(a.Q, a.R))],
            suggestion.Reserved,
            suggestion.ReservedUntil,
            islandSettlements));
    }

    private static async Task<IResult> ReleasePlotSuggestion(
        Guid worldId,
        HttpContext httpContext,
        PlotReservationService reservations,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var realm = await CallerRealmResolver.ResolveAsync(httpContext, worldId, realms, cancellationToken);
        if (realm.Outcome == CallerRealmOutcome.MissingHeader)
        {
            return TypedResults.BadRequest(MissingOwnerIdProblem());
        }

        if (realm.Outcome == CallerRealmOutcome.Refused)
        {
            return NotOwnerRefusal();
        }

        reservations.Release(worldId, realm.OwnerId!);
        return TypedResults.NoContent();
    }

    /// <summary>
    /// The 400 every read endpoint above answers with when
    /// <see cref="CallerRealmResolver.ResolveAsync"/> finds neither a JWT
    /// realm nor a usable <see cref="OwnershipGate.OwnerIdHeaderName"/> header
    /// to fall back to.
    /// </summary>
    private static ProblemDetails MissingOwnerIdProblem() => new()
    {
        Title = "Missing owner id.",
        Detail = $"The '{OwnershipGate.OwnerIdHeaderName}' header is required.",
        Status = StatusCodes.Status400BadRequest,
    };

    /// <summary>
    /// The 403 the fog-chunks and plot-suggestion endpoints answer with on
    /// <see cref="CallerRealmOutcome.Refused"/> — the same body
    /// <see cref="OwnershipGate"/> uses for a mutation from the wrong caller,
    /// since this is the same rule applied to a read.
    /// </summary>
    private static IResult NotOwnerRefusal() =>
        Results.Json(new AuthErrorResponse("not_owner"), statusCode: StatusCodes.Status403Forbidden);

    /// <summary>
    /// Every 404 in this file that means "no world with that id exists" —
    /// as opposed to some other rejection that happens to share the status
    /// code — carries this same machine-readable body. A world a client
    /// once joined can stop existing (an admin reseed, or a database the
    /// client's stored id no longer resolves against at all), and unlike a
    /// bare 404 this lets it tell that apart from a transient failure and
    /// drop the stale id instead of retrying it forever — see
    /// `stores/world.ts`'s `recoverFromMissingWorld`.
    /// </summary>
    internal static ProblemDetails WorldNotFoundProblem()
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
}
