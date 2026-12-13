using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>The world's giants as one lookup for the territory rule.</summary>
public static class WorldGiants
{
    private static readonly PerWorldCache<IGiantIndex> Cache = WorldIslandCaches.Register(new PerWorldCache<IGiantIndex>());

    /// <summary>
    /// Every giant across every island of <paramref name="worldId"/>, built into one lookup. Built once per world and kept
    /// (<see cref="PerWorldCache{T}"/>): the giants are written with the islands and only change when the world is reseeded
    /// (<see cref="WorldIslandCaches.Invalidate"/>), whereas every build, placement and training order asks.
    /// </summary>
    public static Task<IGiantIndex> IndexAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        var options = WorldIslandCaches.OptionsOf(dbContext);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, db => LoadAsync(db, worldId)), cancellationToken);
    }

    private static async Task<IGiantIndex> LoadAsync(WorldDbContext dbContext, Guid worldId)
    {
        var islands = await dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId)
            .Select(i => i.Giants)
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);

        var giants = islands
            .SelectMany(g => g)
            .Select(g => new Giant(new HexCoord(g.Q, g.R), g.Family, (TileOrientation)g.Orientation))
            .ToList();

        return new GiantIndex(giants);
    }
}
