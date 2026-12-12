using System.Security.Claims;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Endpoints;

/// <summary>The caller's view of other players' marching armies, shared by every endpoint that lists them.</summary>
internal static class ForeignArmyReads
{
    /// <summary>
    /// The marching armies of other players inside <paramref name="ownerId"/>'s sight at game time <paramref name="gameNow"/>
    /// (<see cref="ForeignArmyService"/>, <c>docs/design/map-fog-v2.md</c> §1g), each with the caller's relation to its owner.
    /// </summary>
    public static async Task<IReadOnlyList<ForeignArmyResponse>> ForCallerAsync(
        HttpContext httpContext,
        Guid worldId,
        string ownerId,
        DateTimeOffset gameNow,
        ForeignArmyService foreignArmies,
        WorldDbContext db,
        CancellationToken cancellationToken)
    {
        var seen = await foreignArmies.GetAsync(worldId, ownerId, gameNow, cancellationToken);
        var callerIdClaim = httpContext.User.Identity?.IsAuthenticated == true
            ? httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier)
            : null;
        var callerUserId = Guid.TryParse(callerIdClaim, out var parsedCallerId) ? parsedCallerId : (Guid?)null;
        var relationOf = await SettlementRelations.OfUserForCallerAsync(db, worldId, callerUserId, cancellationToken);
        return [.. seen.Select(a => ForeignArmyResponse.From(a, relationOf(a.UserId)))];
    }
}
