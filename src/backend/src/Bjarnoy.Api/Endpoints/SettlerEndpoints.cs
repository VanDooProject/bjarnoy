using System.Security.Claims;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// The settlement-expansion surface (issue #55): the caller's own renown, and
/// the settlement switcher's "which settlements do I own in this world"
/// listing. Founding itself has no dedicated endpoint — a settler convoy
/// founds automatically on arrival, resolved lazily the same way an
/// <c>ArmyMission.Attack</c> resolves a battle — see
/// <see cref="ArmyEndpoints"/>'s Dispatch/Get/Recall/RetargetFounding, which
/// a "found" mission rides end to end.
/// </summary>
public static class SettlerEndpoints
{
    public static IEndpointRouteBuilder MapSettlerEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var worlds = app.MapGroup("/api/v1/worlds")
            .WithApiVersionSet(versionSet)
            .WithTags("Settlers")
            .WithApiKeyFeature(ApiKeyFeature.Worlds);

        worlds.MapGet("/{worldId:guid}/renown", GetOwnRenown)
            .WithName("GetOwnRenown")
            .WithSummary("The caller's own renown in this world, accrued as of now (issue #55).")
            .RequireAuthorization()
            .WithConcurrencyRetry();

        worlds.MapGet("/{worldId:guid}/settlements/mine", ListOwnSettlements)
            .WithName("ListOwnSettlementsInWorld")
            .WithSummary("Every settlement the caller owns in this world — the settlement switcher's source list.")
            .RequireAuthorization();

        return app;
    }

    private static async Task<Ok<RenownResponse>> GetOwnRenown(
        Guid worldId,
        RenownService renown,
        SettlementService settlements,
        ClaimsPrincipal principal,
        CancellationToken cancellationToken)
    {
        var userId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

        var total = await renown.AccrueAsync(userId, worldId, cancellationToken);
        var settlementCount = await settlements.GetSettlementCountAsync(userId, worldId, cancellationToken);

        var perHour = await renown.GetPerHourAsync(userId, worldId, cancellationToken);
        var pendingFeastRenown = await renown.GetPendingFeastRenownAsync(userId, worldId, cancellationToken);

        return TypedResults.Ok(RenownResponse.From(total, settlementCount, perHour, pendingFeastRenown));
    }

    private static async Task<Ok<IReadOnlyList<SettlementSummary>>> ListOwnSettlements(
        Guid worldId,
        SettlementService settlements,
        WorldDbContext db,
        ClaimsPrincipal principal,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        var userId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

        var entities = await settlements.GetOwnForWorldAsync(worldId, realmOwnerId: null, userId, cancellationToken);
        var labels = await LinkedRealmNames.ForAsync(db, worldId, entities, time.GetUtcNow(), cancellationToken);

        IReadOnlyList<SettlementSummary> response =
        [
            .. entities
                // One entry per linked realm: the switcher lists the oldest member only.
                .Where(s => s.UserId == userId && labels[s.Id].RealmId == s.Id)
                .Select(s => SettlementSummary.From(s, mine: true, labels[s.Id], SettlementRelations.Mine, new HexCoord(s.CentreQ, s.CentreR))),
        ];

        return TypedResults.Ok(response);
    }
}
