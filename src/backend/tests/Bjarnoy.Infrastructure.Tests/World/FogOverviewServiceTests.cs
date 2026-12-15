using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.World;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using SkiaSharp;

namespace Bjarnoy.Infrastructure.Tests.World;

public class FogOverviewServiceTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _dbContext;
    private readonly IMemoryCache _cache = new MemoryCache(new MemoryCacheOptions());

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public FogOverviewServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        var options = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options;
        _dbContext = new WorldDbContext(options);
    }

    public void Dispose()
    {
        _dbContext.Dispose();
        _postgres.DropDatabase(_connectionString);
        _cache.Dispose();
    }

    private FogOverviewService NewService() => new(_dbContext, _cache, TimeProvider.System);

    private Guid AddWorld(int radius)
    {
        var worldId = Guid.NewGuid();
        _dbContext.Worlds.Add(new WorldEntity { Id = worldId, Name = "Test", Radius = radius }.WithTerrain());
        return worldId;
    }

    [Fact]
    public async Task Rejects_an_unknown_world()
    {
        var result = await NewService().GetAsync(Guid.NewGuid(), "player-1", Ct);

        Assert.Equal(FogOverviewRejection.WorldNotFound, result.Rejection);
        Assert.False(result.Accepted);
    }

    [Fact]
    public async Task Delivers_a_png_of_the_overview_grid_and_keeps_the_version_while_nothing_changes()
    {
        var worldId = AddWorld(30);
        await _dbContext.SaveChangesAsync(Ct);

        var first = await NewService().GetAsync(worldId, "player-1", Ct);
        var second = await NewService().GetAsync(worldId, "player-1", Ct);

        Assert.True(first.Accepted);
        Assert.Equal(FogOverviewGenerator.FactorFor(30), first.Factor);
        Assert.Equal(FogOverviewGenerator.OverviewBounds(30, first.Factor), first.Bounds);
        using var bitmap = SKBitmap.Decode(first.Png!);
        Assert.Equal(first.Width, bitmap.Width);
        Assert.Equal(first.Height, bitmap.Height);
        Assert.Equal(first.Version, second.Version);
        Assert.Same(first.Png, second.Png);
    }

    [Fact]
    public async Task The_version_changes_when_the_explored_history_does_and_not_for_another_player()
    {
        var worldId = AddWorld(30);
        await _dbContext.SaveChangesAsync(Ct);
        var before = await NewService().GetAsync(worldId, "player-1", Ct);

        var chunk = new FogChunkCoord(0, 0);
        var data = PersistedExploredBitset.Encode(chunk, [new HexCoord(0, 0)]);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = chunk.U, ChunkV = chunk.V, Bits = data.Bits,
        });
        await _dbContext.SaveChangesAsync(Ct);

        var after = await NewService().GetAsync(worldId, "player-1", Ct);
        var other = await NewService().GetAsync(worldId, "player-2", Ct);

        Assert.NotEqual(before.Version, after.Version);
        Assert.NotSame(before.Png, after.Png);
        Assert.Equal(before.Version, other.Version);

        using var bitmap = SKBitmap.Decode(after.Png!);
        var texel = FogMaskLayout.ToTexel(new HexCoord(0, 0));
        Assert.Equal(0, bitmap.GetPixel(texel.U - after.Bounds.MinU, texel.V - after.Bounds.MinV).Red);
    }

    [Fact]
    public async Task The_version_changes_when_a_stored_chunk_is_rewritten_and_the_chunk_count_stays_the_same()
    {
        // Regression: an unchanged overview is answered from the row count and the latest write, without reading the rows,
        // so a rewrite of an existing chunk (which sets UpdatedAt, like every stored write) must still show.
        var worldId = AddWorld(30);
        var chunk = new FogChunkCoord(0, 0);
        var row = new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = chunk.U, ChunkV = chunk.V,
            Bits = PersistedExploredBitset.Encode(chunk, [new HexCoord(0, 0)]).Bits,
            UpdatedAt = DateTimeOffset.UnixEpoch,
        };
        _dbContext.PlayerExploredChunks.Add(row);
        await _dbContext.SaveChangesAsync(Ct);
        var before = await NewService().GetAsync(worldId, "player-1", Ct);
        var again = await NewService().GetAsync(worldId, "player-1", Ct);

        row.Bits = PersistedExploredBitset.Encode(chunk, [new HexCoord(0, 0), new HexCoord(1, 0)]).Bits;
        row.UpdatedAt = DateTimeOffset.UnixEpoch.AddSeconds(1);
        await _dbContext.SaveChangesAsync(Ct);
        var after = await NewService().GetAsync(worldId, "player-1", Ct);

        Assert.Same(before, again);
        Assert.NotEqual(before.Version, after.Version);
        using var bitmap = SKBitmap.Decode(after.Png!);
        var texel = FogMaskLayout.ToTexel(new HexCoord(1, 0));
        Assert.Equal(0, bitmap.GetPixel(texel.U - after.Bounds.MinU, texel.V - after.Bounds.MinV).Red);
    }

    [Fact]
    public async Task Reflects_the_current_discs_without_writing_any_explored_row()
    {
        var worldId = AddWorld(30);
        _dbContext.Islands.Add(new IslandEntity { Id = worldId, WorldId = worldId, Name = "Home Isle" }.WithLand());
        _dbContext.Settlements.Add(new SettlementEntity
        {
            Id = Guid.NewGuid(),
            WorldId = worldId,
            IslandId = worldId,
            UserId = SystemUserIds.Abandoned,
            Name = "Home",
            OwnerName = "player-1",
            OwnerId = "player-1",
            CentreQ = 0,
            CentreR = 0,
            FoundedAt = DateTimeOffset.UnixEpoch,
            Buildings = [new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 1 }],
        });
        await _dbContext.SaveChangesAsync(Ct);

        var result = await NewService().GetAsync(worldId, "player-1", Ct);

        Assert.True(result.Accepted);
        using var bitmap = SKBitmap.Decode(result.Png!);
        var texel = FogMaskLayout.ToTexel(new HexCoord(0, 0));
        Assert.Equal(0, bitmap.GetPixel(texel.U - result.Bounds.MinU, texel.V - result.Bounds.MinV).Red);
        Assert.Empty(_dbContext.PlayerExploredChunks.ToList());
    }
}
