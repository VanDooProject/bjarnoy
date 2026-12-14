using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>The world's Utgard wall hexes (rubble included) and Jötun watchtowers as one lookup for the build rule.</summary>
public static class WorldEndgameSites
{
    private static readonly PerWorldCache<IEndgameSiteIndex> Cache = WorldIslandCaches.Register(new PerWorldCache<IEndgameSiteIndex>());

    /// <summary>
    /// Every Utgard wall and Jötun watchtower hex of the wasted islands of <paramref name="worldId"/>. Built once per world and kept
    /// (<see cref="PerWorldCache{T}"/>): they are written with the islands and only change when the world is reseeded
    /// (<see cref="WorldIslandCaches.Invalidate"/>), whereas every build order asks.
    /// </summary>
    public static Task<IEndgameSiteIndex> IndexAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        var options = WorldIslandCaches.OptionsOf(dbContext);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, db => LoadAsync(db, worldId)), cancellationToken);
    }

    private static async Task<IEndgameSiteIndex> LoadAsync(WorldDbContext dbContext, Guid worldId)
    {
        var islands = await dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && i.IsWasted)
            .Select(i => new { i.UtgardWalls, i.JotunTowers })
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);

        return new EndgameSiteIndex(islands.SelectMany(i =>
            i.UtgardWalls.Select(w => new HexCoord(w.Q, w.R)).Concat(i.JotunTowers.Select(t => new HexCoord(t.Q, t.R)))));
    }
}
