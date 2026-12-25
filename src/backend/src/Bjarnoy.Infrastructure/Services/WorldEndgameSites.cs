using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Palisades;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The world's Utgard wall hexes (rubble included) and Jötun watchtowers as one lookup for the build rule, and the standing Utgard walls
/// for the routes of armies.
/// </summary>
/// <remarks>
/// Read once per world and kept (<see cref="PerWorldCache{T}"/>): the pieces are written with the islands and only change when the world is
/// reseeded, whereas every build order and every army dispatch asks. Whatever writes <c>islands.UtgardWalls</c> or
/// <c>islands.JotunTowers</c> of a running world has to call <see cref="WorldIslandCaches.Invalidate"/> after its commit.
/// </remarks>
public static class WorldEndgameSites
{
    private sealed record Sites(IEndgameSiteIndex Index, IReadOnlyList<TimedWall> StandingWalls);

    private static readonly PerWorldCache<Sites> Cache = WorldIslandCaches.Register(new PerWorldCache<Sites>());

    /// <summary>Every Utgard wall and Jötun watchtower hex of the wasted islands of <paramref name="worldId"/>.</summary>
    public static async Task<IEndgameSiteIndex> IndexAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken) =>
        (await SitesAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false)).Index;

    /// <summary>
    /// The Utgard walls of <paramref name="worldId"/> that stand (level 1 or more; a breached level-0 hex is passable), since always and
    /// owned by <see cref="EndgameRules.JotnarOwnerKey"/>.
    /// </summary>
    public static async Task<IReadOnlyList<TimedWall>> StandingWallsAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken) =>
        (await SitesAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false)).StandingWalls;

    private static Task<Sites> SitesAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        var options = WorldIslandCaches.OptionsOf(dbContext);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, db => LoadAsync(db, worldId)), cancellationToken);
    }

    private static async Task<Sites> LoadAsync(WorldDbContext dbContext, Guid worldId)
    {
        var islands = await dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && i.IsWasted)
            .Select(i => new { i.UtgardWalls, i.JotunTowers })
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);

        var index = new EndgameSiteIndex(islands.SelectMany(i =>
            i.UtgardWalls.Select(w => new HexCoord(w.Q, w.R)).Concat(i.JotunTowers.Select(t => new HexCoord(t.Q, t.R)))));
        return new Sites(
            index,
            [
                .. islands.SelectMany(i => i.UtgardWalls)
                    .Where(w => w.Level >= 1)
                    .Select(w => new TimedWall(
                        new StandingWall(new HexCoord(w.Q, w.R), w.IsGate, EndgameRules.JotnarOwnerKey), DateTimeOffset.MinValue)),
            ]);
    }
}
