using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>A wildlife camp's static layout: the camp, the island it stands on and whether that island is wasted.</summary>
/// <param name="Camp">Family, rolled level, hex and orientation, from the island's <c>Camps</c> column.</param>
/// <param name="IslandId">The island the camp was generated on.</param>
/// <param name="IsWasted">Whether that island is a wasted island (its camps stay hidden until the endboss has triggered).</param>
public sealed record WorldCampLayout(Camp Camp, Guid IslandId, bool IsWasted);

/// <summary>The static wildlife camp layout of a world (<c>docs/design/wildlife-camps.md</c>): where the camps stand, not their state.</summary>
public static class WorldCamps
{
    /// <summary>What is kept per world: every camp, and the camp on each hex (the last one wins on a duplicate hex, as in <see cref="CampIndex"/>).</summary>
    private sealed record CampData(IReadOnlyList<WorldCampLayout> All, IReadOnlyDictionary<HexCoord, WorldCampLayout> ByHex);

    private static readonly PerWorldCache<CampData> Cache = WorldIslandCaches.Register(new PerWorldCache<CampData>());

    /// <summary>
    /// Every camp across every island of <paramref name="worldId"/>. Built once per world and kept (<see cref="PerWorldCache{T}"/>):
    /// a world's camps only change when it is reseeded or an island is created (<see cref="WorldIslandCaches.Invalidate"/>),
    /// whereas reading and parsing every island's <c>Camps</c> column costs more than the build order or camp lookup that asks.
    /// </summary>
    public static async Task<IReadOnlyList<WorldCampLayout>> AllAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default) =>
        (await DataAsync(db, worldId, cancellationToken).ConfigureAwait(false)).All;

    /// <summary>The camp standing on <paramref name="coord"/>, or null when there is none.</summary>
    public static async Task<WorldCampLayout?> AtAsync(WorldDbContext db, Guid worldId, HexCoord coord, CancellationToken cancellationToken = default) =>
        (await DataAsync(db, worldId, cancellationToken).ConfigureAwait(false)).ByHex.GetValueOrDefault(coord);

    private static Task<CampData> DataAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        var options = WorldIslandCaches.OptionsOf(db);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, loadDb => LoadAsync(loadDb, worldId)), cancellationToken);
    }

    private static async Task<CampData> LoadAsync(WorldDbContext db, Guid worldId)
    {
        var islands = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId)
            .Select(i => new { i.Id, i.IsWasted, i.Camps })
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);

        List<WorldCampLayout> all =
        [
            .. islands.SelectMany(i => i.Camps.Select(c => new WorldCampLayout(
                new Camp(new HexCoord(c.Q, c.R), c.Family, c.Level, (TileOrientation)c.Orientation), i.Id, i.IsWasted))),
        ];
        var byHex = new Dictionary<HexCoord, WorldCampLayout>();
        foreach (var camp in all)
        {
            byHex[camp.Camp.Coord] = camp;
        }

        return new CampData(all, byHex);
    }
}
