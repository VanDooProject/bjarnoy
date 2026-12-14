using Bjarnoy.Domain.Buildings;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>The ground a world's realm claims cover (<see cref="IClaimGround"/>): the terrain the game rules see, land and its coastal ring.</summary>
public static class WorldClaimGround
{
    /// <summary>
    /// The claim ground of <paramref name="worldId"/>, built from the world's terrain sampler (<see cref="WorldTerrain.SamplerAsync"/>:
    /// seed terrain, persisted bog and lakes, wasted islands once the endboss has triggered), the same terrain building placement reads.
    /// Made per resolve: it remembers what it has answered, so it is not shared between requests.
    /// </summary>
    public static async Task<IClaimGround> ForWorldAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        var world = await dbContext.Worlds.AsNoTracking().FirstAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
        var sampler = await WorldTerrain.SamplerAsync(dbContext, world, cancellationToken).ConfigureAwait(false);
        return ClaimGround.FromTerrain(sampler.TerrainAt);
    }
}
