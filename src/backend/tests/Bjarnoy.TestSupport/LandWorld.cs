using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.TestSupport;

/// <summary>
/// Gives a test world terrain. Realm claims cover land and the coastal ring only (<c>IClaimGround</c>, read from the world's terrain
/// sampler), so a test that puts settlements at fixed coordinates near the origin and reads their claims needs those coordinates on
/// land: the island carries bog moss over a disc around the origin (an island's persisted bog is laid over the seed's terrain).
/// </summary>
public static class LandWorld
{
    /// <summary>Valid generation options for the world (its own <see cref="WorldEntity.Radius"/> kept), so the terrain sampler can be built.</summary>
    public static WorldEntity WithTerrain(this WorldEntity world)
    {
        ArgumentNullException.ThrowIfNull(world);
        world.ApplyGenerationOptions(WorldGenerationOptions.Compact(1, world.Radius > 0 ? world.Radius : 150));
        return world;
    }

    /// <summary>Makes every hex within <paramref name="radius"/> of the origin land on <paramref name="island"/>.</summary>
    public static IslandEntity WithLand(this IslandEntity island, int radius = 12) => island.WithLandAround(new HexCoord(0, 0), radius, replace: true);

    /// <summary>Adds land within <paramref name="radius"/> of <paramref name="centre"/> to <paramref name="island"/>.</summary>
    public static IslandEntity WithLandAround(this IslandEntity island, HexCoord centre, int radius = 12, bool replace = false)
    {
        ArgumentNullException.ThrowIfNull(island);
        var kept = replace ? [] : island.BogTiles;
        var present = kept.Select(t => new HexCoord(t.Q, t.R)).ToHashSet();
        var tiles = centre.WithinRadius(radius).Where(h => !present.Contains(h))
            .Select(h => new BogTileRecord(h.Q, h.R, (int)BogTileKind.Bog, [], null, []));
        island.BogTiles = [.. kept, .. tiles];
        return island;
    }
}
