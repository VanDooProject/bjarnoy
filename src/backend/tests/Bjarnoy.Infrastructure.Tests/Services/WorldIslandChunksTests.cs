using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Services;

/// <summary><see cref="WorldIslandChunks"/>: the islands' fog chunks are read once per world and again only after a reseed.</summary>
public sealed class WorldIslandChunksTests(PostgresTestServer postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_chunks_are_read_once_per_world_and_again_after_the_islands_are_replaced()
    {
        var connectionString = await postgres.CreateDatabaseAsync();
        var options = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(connectionString).Options;
        var worldId = Guid.CreateVersion7();
        var islandId = Guid.CreateVersion7();
        var first = new FogChunkCoord(1, 2);
        var second = new FogChunkCoord(3, 4);

        await using (var seed = new WorldDbContext(options))
        {
            seed.Worlds.Add(new WorldEntity { Id = worldId, Name = "Chunks", Radius = 12 });
            seed.Islands.Add(new IslandEntity { Id = islandId, WorldId = worldId, Name = "Isle", FogChunks = [first] });
            await seed.SaveChangesAsync(Ct);
        }

        await using var db = new WorldDbContext(options);
        var loaded = Assert.Single(await WorldIslandChunks.AllAsync(db, worldId, Ct));
        Assert.Equal(islandId, loaded.IslandId);
        Assert.Equal([first], loaded.Chunks);

        await db.Islands.Where(i => i.Id == islandId)
            .ExecuteUpdateAsync(set => set.SetProperty(i => i.FogChunks, [second]), Ct);
        Assert.Equal([first], Assert.Single(await WorldIslandChunks.AllAsync(db, worldId, Ct)).Chunks);

        WorldIslandCaches.Invalidate(worldId);
        Assert.Equal([second], Assert.Single(await WorldIslandChunks.AllAsync(db, worldId, Ct)).Chunks);

        await postgres.DropDatabaseAsync(connectionString);
    }
}
