using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The terrain the game rules see: the seed's terrain with every island's persisted bogland and inland lakes laid over it (bog
/// moss, bog lakes and inland lakes are placed per island by <see cref="BogGenerator"/>, not derivable from the seed). The overlay
/// holds the inland lakes of green islands only until the world's endboss has triggered: before that a wasted island's terrain, its
/// lakes included, is sea to the rules; from then on the sampler answers the wasted layer and lays the wasted islands' inland lakes
/// over it too. Everything that decides where an army walks, where a ship sails or what may be built asks a sampler from here.
/// </summary>
/// <remarks>
/// The overlay of a world is loaded once and kept (a world's bog only changes when it is reseeded, which calls
/// <see cref="WorldIslandCaches.Invalidate"/>): reading every island's bog column on each request would cost more than the
/// request. At most <see cref="MaxCachedWorlds"/> worlds are kept, oldest use first out (<see cref="PerWorldCache{T}"/>).
/// </remarks>
public static class WorldTerrain
{
    /// <summary>How many worlds' overlays are kept in memory.</summary>
    public const int MaxCachedWorlds = PerWorldCache<object>.DefaultMaxCachedWorlds;

    /// <summary>
    /// What is kept per world: the bog / lake / inland-lake overlay of its terrain, the same overlay with the wasted islands' inland
    /// lakes added (built on first use, once the endboss has triggered), and the kind of every bog hex (moss, shore, creek, ...).
    /// </summary>
    private sealed record BogData(
        IReadOnlyDictionary<HexCoord, Terrain> Overlay,
        Lazy<IReadOnlyDictionary<HexCoord, Terrain>> RevealedOverlay,
        IReadOnlyDictionary<HexCoord, BogTileKind> Kinds,
        IslandWaterLocator Locator)
    {
        /// <summary>
        /// The overlay terrain of a hex of a version-3 green island (its bog and inland lakes are computed per island, the first time a hex
        /// of it is asked about), or <see langword="null"/> for none. A world that stores its water has no such islands.
        /// </summary>
        public Terrain? LazyOverlayAt(HexCoord coord) =>
            Locator.RulesAt(IslandWaterSource.Shared, coord) is { } rules && rules.Overlay.TryGetValue(coord, out var terrain) ? terrain : null;

        public TerrainSampler WithOverlay(TerrainSampler sampler, IReadOnlyDictionary<HexCoord, Terrain> overlay) =>
            Locator.Rows.Count == 0 ? sampler.WithBogOverlay(overlay) : sampler.WithBogOverlay(overlay, LazyOverlayAt);

        /// <summary>
        /// The world's samplers, kept with the overlay so their per-island caches (island shapes, peak plans) survive the request:
        /// a fresh sampler rebuilt the peak plan of an island on every request that read its terrain, which was most of the cost
        /// of a settlement read or build order. Keyed by the generation options too, so a world whose options differ from the
        /// cached ones (a reseed, which also drops this cache) never gets a sampler built for other options.
        /// </summary>
        public ConcurrentDictionary<(WorldGenerationOptions Options, bool Revealed), TerrainSampler> Samplers { get; } = new();

        public TerrainSampler SamplerFor(WorldGenerationOptions options, bool revealed) =>
            Samplers.GetOrAdd((options, revealed), key =>
                WithOverlay(new TerrainSampler(key.Options), key.Revealed ? RevealedOverlay.Value : Overlay).WithWastedRevealed(key.Revealed));
    }

    private static readonly PerWorldCache<BogData> Cache = WorldIslandCaches.Register(new PerWorldCache<BogData>(MaxCachedWorlds));

    /// <summary>The sampler for <paramref name="world"/>, with its bog laid over the seed's terrain.</summary>
    public static async Task<TerrainSampler> SamplerAsync(WorldDbContext db, WorldEntity world, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(world);
        var data = await DataAsync(db, world.Id, cancellationToken).ConfigureAwait(false);
        // Decided per call from the world entity, so the cache needs no invalidation when the endboss fires.
        var revealed = world.EndbossTriggeredAt is not null;
        return data.SamplerFor(world.ToGenerationOptions(), revealed);
    }

    /// <summary>
    /// The sampler of the seed's terrain with the green islands' bog laid over it and the wasted layer never revealed: what the
    /// tile chunks (<c>GET /worlds/{id}/tiles</c>) are drawn from. Cached like <see cref="SamplerAsync"/>.
    /// </summary>
    public static async Task<TerrainSampler> UnrevealedSamplerAsync(WorldDbContext db, WorldEntity world, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(world);
        var data = await DataAsync(db, world.Id, cancellationToken).ConfigureAwait(false);
        return data.SamplerFor(world.ToGenerationOptions(), revealed: false);
    }

    /// <summary>
    /// The claim ground of <paramref name="world"/> (<see cref="ClaimGround.FromTerrain"/> over <see cref="SamplerAsync"/>'s terrain). One
    /// instance per world and endboss state, kept with the world's cached overlay, so the terrain behind a claim is sampled once per hex
    /// and not on every resolve.
    /// </summary>
    public static async Task<IClaimGround> ClaimGroundAsync(WorldDbContext db, WorldEntity world, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(world);
        var data = await DataAsync(db, world.Id, cancellationToken).ConfigureAwait(false);
        var revealed = world.EndbossTriggeredAt is not null;
        var grounds = Grounds.GetValue(data, _ => new ClaimGrounds());
        lock (grounds)
        {
            if (revealed)
            {
                return grounds.Revealed ??= ClaimGround.FromTerrain(
                    data.WithOverlay(new TerrainSampler(world.ToGenerationOptions()), data.RevealedOverlay.Value).WithWastedRevealed(true).TerrainAt);
            }

            return grounds.Hidden ??= ClaimGround.FromTerrain(
                data.WithOverlay(new TerrainSampler(world.ToGenerationOptions()), data.Overlay).WithWastedRevealed(false).TerrainAt);
        }
    }

    private sealed class ClaimGrounds
    {
        public IClaimGround? Hidden { get; set; }

        public IClaimGround? Revealed { get; set; }
    }

    private static readonly ConditionalWeakTable<BogData, ClaimGrounds> Grounds = new();

    /// <summary>
    /// Which hexes rise from the sea when the endboss fires: sea before the reveal, not sea after (the wasted islands' land and inland lakes).
    /// <see langword="null"/> while the endboss has not triggered, when nothing rises.
    /// </summary>
    public static async Task<Func<HexCoord, bool>?> RisenLandAsync(WorldDbContext db, WorldEntity world, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(world);
        if (world.EndbossTriggeredAt is null)
        {
            return null;
        }

        var data = await DataAsync(db, world.Id, cancellationToken).ConfigureAwait(false);
        var options = world.ToGenerationOptions();
        var hidden = data.SamplerFor(options, revealed: false);
        var revealed = data.SamplerFor(options, revealed: true);
        return hex => revealed.TerrainAt(hex) != Terrain.Sea && hidden.TerrainAt(hex) == Terrain.Sea;
    }

    /// <summary>
    /// The overlay (bog / lake / inland lake per hex) of every island of a world. A version-3 world's green islands are computed for it,
    /// every one of them: the rules never need this (they ask <see cref="SamplerAsync"/> or <see cref="BogKindAtAsync"/>, which compute
    /// only the island a hex lies on); it is for the callers that really want the whole world.
    /// </summary>
    public static async Task<IReadOnlyDictionary<HexCoord, Terrain>> OverlayAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default)
    {
        var data = await DataAsync(db, worldId, cancellationToken).ConfigureAwait(false);
        if (data.Locator.Rows.Count == 0)
        {
            return data.Overlay;
        }

        var whole = new Dictionary<HexCoord, Terrain>(data.Overlay);
        foreach (var row in data.Locator.Rows)
        {
            foreach (var (coord, terrain) in IslandWaterSource.Shared.Get(data.Locator, row).Rules.Overlay)
            {
                whole[coord] = terrain;
            }
        }

        return whole;
    }

    /// <summary>
    /// A new sampler (not the cached one) of the seed's terrain with the green islands' bog laid over it, the wasted layer never revealed. For
    /// a window far outside the world, where the cached sampler's per-cell caches must not grow.
    /// </summary>
    public static async Task<TerrainSampler> ThrowawaySamplerAsync(WorldDbContext db, WorldEntity world, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(world);
        var data = await DataAsync(db, world.Id, cancellationToken).ConfigureAwait(false);
        return data.WithOverlay(new TerrainSampler(world.ToGenerationOptions()), data.Overlay);
    }

    /// <summary>
    /// What kind of bog hex stands on <paramref name="coord"/> (plain moss, a shore, a creek, ...), or <see langword="null"/> when it is not a
    /// bog hex. Buildings that only stand on some bog kinds (bog-ore works, Hammerschmiede, the lake Fishing Hut) ask this.
    /// </summary>
    public static async Task<BogTileKind?> BogKindAtAsync(WorldDbContext db, Guid worldId, HexCoord coord, CancellationToken cancellationToken = default)
    {
        var data = await DataAsync(db, worldId, cancellationToken).ConfigureAwait(false);
        if (data.Kinds.TryGetValue(coord, out var kind))
        {
            return kind;
        }

        return data.Locator.RulesAt(IslandWaterSource.Shared, coord) is { } rules && rules.BogKinds.TryGetValue(coord, out var computed) ? computed : null;
    }

    private static Task<BogData> DataAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        var options = WorldIslandCaches.OptionsOf(db);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, loadDb => LoadAsync(loadDb, worldId)), cancellationToken);
    }

    private static async Task<BogData> LoadAsync(WorldDbContext db, Guid worldId)
    {
        // The stored islands only: a version-3 green island's bog is laid over the terrain per island, when a hex of it is asked about.
        var islands = await IslandWaterRows.StoredForWorldAsync(db, worldId, CancellationToken.None).ConfigureAwait(false);
        var locator = await IslandWaterLocator.ForAsync(db, worldId, CancellationToken.None).ConfigureAwait(false);

        var overlay = new Dictionary<HexCoord, Terrain>();
        var kinds = new Dictionary<HexCoord, BogTileKind>();
        foreach (var tile in islands.SelectMany(i => i.Bogs))
        {
            var coord = new HexCoord(tile.Q, tile.R);
            overlay[coord] = tile.Kind == (int)BogTileKind.Lake ? Terrain.Lake : Terrain.Bog;
            kinds[coord] = (BogTileKind)tile.Kind;
        }

        // A wasted island's terrain is plain sea to the rules until it is revealed, so its inland lakes go into the revealed overlay only.
        foreach (var tile in islands.Where(i => !i.IsWasted).SelectMany(i => i.InlandLakes))
        {
            overlay[new HexCoord(tile.Q, tile.R)] = Terrain.InlandLake;
        }

        var wastedLakes = islands.Where(i => i.IsWasted).SelectMany(i => i.InlandLakes).Select(t => new HexCoord(t.Q, t.R)).ToList();
        var revealedOverlay = new Lazy<IReadOnlyDictionary<HexCoord, Terrain>>(() =>
        {
            if (wastedLakes.Count == 0)
            {
                return overlay;
            }

            var withWasted = new Dictionary<HexCoord, Terrain>(overlay);
            foreach (var coord in wastedLakes)
            {
                withWasted[coord] = Terrain.InlandLake;
            }

            return withWasted;
        });

        return new BogData(overlay, revealedOverlay, kinds, locator);
    }
}
