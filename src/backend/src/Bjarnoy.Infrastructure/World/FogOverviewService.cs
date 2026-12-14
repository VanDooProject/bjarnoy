using System.Security.Cryptography;
using System.Text;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Bjarnoy.Infrastructure.World;

/// <summary>Why <see cref="FogOverviewService.GetAsync"/> found nothing to render.</summary>
public enum FogOverviewRejection
{
    None = 0,
    WorldNotFound,
}

/// <param name="Factor">Detailed texels per overview texel, per axis.</param>
/// <param name="Bounds">The area the overview covers, in detailed texels.</param>
/// <param name="Width">Overview grid width in texels.</param>
/// <param name="Height">Overview grid height in texels.</param>
/// <param name="Version">Stable hash of every input that affects the overview's pixels (the HTTP ETag, quote-free).</param>
/// <param name="Png">The RGBA8 PNG of the <paramref name="Width"/> x <paramref name="Height"/> grid.</param>
public sealed record FogOverviewResult(
    FogOverviewRejection Rejection,
    int Factor = 0,
    MaskBounds Bounds = default,
    int Width = 0,
    int Height = 0,
    string? Version = null,
    byte[]? Png = null)
{
    public bool Accepted => Rejection == FogOverviewRejection.None && Png is not null;
}

/// <summary>
/// The coarse whole-world fog overview of one player, per <c>docs/design/map-fog-v2.md</c> §3 ("Overview"):
/// the client samples it wherever its detailed chunk window has no data. The PNG is cached by a hash of
/// the inputs, so an unchanged world costs a hash and a cache lookup.
/// </summary>
public sealed class FogOverviewService(WorldDbContext dbContext, IMemoryCache cache, TimeProvider timeProvider)
{
    private static readonly TimeSpan CacheSlidingExpiration = TimeSpan.FromMinutes(10);

    private readonly IMemoryCache _cache = cache;
    private readonly WorldDbContext _dbContext = dbContext;
    private readonly ExploredAreaService _exploredArea = new(dbContext, timeProvider);

    public async Task<FogOverviewResult> GetAsync(Guid worldId, string ownerId, CancellationToken cancellationToken = default)
    {
        var area = await _exploredArea.GetAsync(worldId, ownerId, persist: false, cancellationToken).ConfigureAwait(false);
        if (area is null)
        {
            return new FogOverviewResult(FogOverviewRejection.WorldNotFound);
        }

        var (min, max) = FogChunkLayout.WorldChunkRange(area.WorldRadius);

        // Every stored chunk write sets UpdatedAt, so the row count and the latest write of the owners' rows, with the current discs
        // and vision sources, say whether anything behind the overview changed: an unchanged one is answered without reading the rows.
        var stamp = await _dbContext.PlayerExploredChunks
            .AsNoTracking()
            .Where(c => c.WorldId == worldId && area.MemberOwnerIds.Contains(c.OwnerId)
                && c.ChunkU >= min.U && c.ChunkU <= max.U
                && c.ChunkV >= min.V && c.ChunkV <= max.V)
            .GroupBy(c => c.WorldId)
            .Select(g => new { Count = g.Count(), Latest = g.Max(c => c.UpdatedAt) })
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        var stampKey = $"fog-overview-stamp:{worldId}:{ownerId}:{StampOf(area, stamp?.Count ?? 0, stamp?.Latest)}";
        if (_cache.TryGetValue<FogOverviewResult>(stampKey, out var unchanged) && unchanged is not null)
        {
            return unchanged;
        }

        var history = await _exploredArea.LoadRectAsync(worldId, area.MemberOwnerIds, min, max, cancellationToken).ConfigureAwait(false);

        // Read-only: the current discs are laid over the stored history in memory with the same merge the fog chunk read
        // persists, so this poll writes nothing (only the fog chunk read owns "exploring").
        foreach (var (chunk, next, _) in ExploredAreaService.MergeDiscs(
            ExploredAreaService.GroupDiscsByChunk(area.Discs),
            c => history.TryGetValue(c, out var existing) ? existing : ExploredChunkData.None))
        {
            history[chunk] = next;
        }

        var factor = FogOverviewGenerator.FactorFor(area.WorldRadius);
        var bounds = FogOverviewGenerator.OverviewBounds(area.WorldRadius, factor);
        var width = bounds.Width / factor;
        var height = bounds.Height / factor;
        var version = ComputeVersion(factor, bounds, history, area.VisionSources);

        var cacheKey = $"fog-overview:{worldId}:{ownerId}:{version}";
        if (!_cache.TryGetValue<byte[]>(cacheKey, out var png))
        {
            var overview = FogOverviewGenerator.Generate(area.WorldRadius, history, area.VisionSources);
            png = FogMaskPngEncoder.Encode(overview.Grid);
            _cache.Set(cacheKey, png, new MemoryCacheEntryOptions { SlidingExpiration = CacheSlidingExpiration });
        }

        var result = new FogOverviewResult(FogOverviewRejection.None, factor, bounds, width, height, version, png);
        _cache.Set(stampKey, result, new MemoryCacheEntryOptions { SlidingExpiration = CacheSlidingExpiration });
        return result;
    }

    /// <summary>
    /// Everything besides the stored rows' contents that shapes the overview: the owners whose rows count, the stored rows' count and
    /// latest write, the current discs and the vision sources (all sorted), hashed.
    /// </summary>
    private static string StampOf(ExploredArea area, int rowCount, DateTimeOffset? latestWrite)
    {
        var owners = string.Join(',', area.MemberOwnerIds.Order(StringComparer.Ordinal));
        var discs = string.Join('|', area.Discs
            .OrderBy(d => d.Centre.Q).ThenBy(d => d.Centre.R).ThenBy(d => d.Radius)
            .Select(d => $"{d.Centre.Q},{d.Centre.R},{d.Radius}"));
        var sources = string.Join('|', area.VisionSources
            .OrderBy(v => v.Coord.Q).ThenBy(v => v.Coord.R).ThenBy(v => v.VisibleRadius)
            .Select(v => $"{v.Coord.Q},{v.Coord.R},{v.VisibleRadius}"));
        var canonical = $"{area.WorldRadius}#{owners}#{rowCount}#{latestWrite?.UtcTicks}#{discs}#{sources}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))[..32];
    }

    /// <summary>
    /// Hash of exactly the inputs that shape the overview: both generator versions, the factor, the overview bounds, the explored
    /// history (sorted chunk tokens) and the vision sources (sorted).
    /// </summary>
    private static string ComputeVersion(
        int factor, MaskBounds bounds, IReadOnlyDictionary<FogChunkCoord, ExploredChunkData> history, IReadOnlyList<FogVisionSource> sources)
    {
        var chunks = history
            .Where(kv => !kv.Value.IsEmpty)
            .OrderBy(kv => kv.Key.U).ThenBy(kv => kv.Key.V)
            .Select(kv => $"{kv.Key.U},{kv.Key.V}:{(kv.Value.IsFull ? "F" : Convert.ToHexString(SHA256.HashData(kv.Value.Bits!))[..16])}");
        var sourceTokens = sources
            .OrderBy(s => s.Coord.Q).ThenBy(s => s.Coord.R).ThenBy(s => s.VisibleRadius)
            .Select(s => $"({s.Coord.Q},{s.Coord.R},{s.VisibleRadius})");
        var canonical = $"v{FogMaskGenerator.Version}.{FogOverviewGenerator.Version}#{factor}#{bounds.MinU},{bounds.MinV},{bounds.MaxU},{bounds.MaxV}#{string.Join('|', chunks)}#{string.Join('|', sourceTokens)}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))[..16];
    }
}
