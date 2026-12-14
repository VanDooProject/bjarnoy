using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>One island and the fog chunks its land hexes fall in (<see cref="Entities.IslandEntity.FogChunks"/>).</summary>
public sealed record IslandChunks(Guid IslandId, IReadOnlyList<FogChunkCoord> Chunks);

/// <summary>The fog chunks of every island of a world: what "has the player seen this island" is decided by.</summary>
public static class WorldIslandChunks
{
    private static readonly PerWorldCache<IReadOnlyList<IslandChunks>> Cache =
        WorldIslandCaches.Register(new PerWorldCache<IReadOnlyList<IslandChunks>>());

    /// <summary>
    /// Every island of <paramref name="worldId"/> with its fog chunks. Built once per world and kept (<see cref="PerWorldCache{T}"/>):
    /// the chunks are written with the islands at world generation and only change on a reseed
    /// (<see cref="WorldIslandCaches.Invalidate"/>), whereas the islands list, the camp reads and every full sight scan ask.
    /// </summary>
    public static Task<IReadOnlyList<IslandChunks>> AllAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        var options = WorldIslandCaches.OptionsOf(db);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, loadDb => LoadAsync(loadDb, worldId)), cancellationToken);
    }

    private static async Task<IReadOnlyList<IslandChunks>> LoadAsync(WorldDbContext db, Guid worldId)
    {
        var islands = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId)
            .Select(i => new { i.Id, i.FogChunks })
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);
        return [.. islands.Select(i => new IslandChunks(i.Id, i.FogChunks))];
    }
}
