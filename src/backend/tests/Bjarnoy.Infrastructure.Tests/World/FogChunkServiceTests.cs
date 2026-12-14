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

public class FogChunkServiceTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _dbContext;
    private readonly IMemoryCache _cache = new MemoryCache(new MemoryCacheOptions());

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public FogChunkServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        var options = new DbContextOptionsBuilder<WorldDbContext>()
            .UseNpgsql(_connectionString)
            .Options;
        _dbContext = new WorldDbContext(options);
    }

    public void Dispose()
    {
        _dbContext.Dispose();
        _postgres.DropDatabase(_connectionString);
        _cache.Dispose();
    }

    private FogChunkService NewService() => new(_dbContext, _cache, TimeProvider.System);

    private Guid AddWorld(int radius)
    {
        var worldId = Guid.NewGuid();
        _dbContext.Worlds.Add(new WorldEntity { Id = worldId, Name = "Test", Radius = radius }.WithTerrain());
        _dbContext.Islands.Add(new IslandEntity { Id = IslandFor(worldId), WorldId = worldId, Name = "Home Isle" }.WithLand());
        return worldId;
    }

    private static Guid IslandFor(Guid worldId) => worldId; // one island per test world; same id keeps helpers stateless

    private SettlementEntity AddSettlement(
        Guid worldId, string ownerId, int q, int r, int level, params (int Q, int R, int Level)[] towers)
    {
        var buildings = new List<PlacedBuildingEntity>
        {
            new() { Q = q, R = r, Type = BuildingType.Longhouse, Level = level },
        };
        buildings.AddRange(towers.Select(t => new PlacedBuildingEntity
        {
            Q = t.Q, R = t.R, Type = BuildingType.Tower, Level = t.Level,
        }));

        var settlement = new SettlementEntity
        {
            Id = Guid.NewGuid(),
            WorldId = worldId,
            IslandId = IslandFor(worldId),
            UserId = SystemUserIds.Abandoned,
            Name = "Home",
            OwnerName = ownerId,
            OwnerId = ownerId,
            CentreQ = q,
            CentreR = r,
            FoundedAt = DateTimeOffset.UnixEpoch,
            Buildings = buildings,
        };
        _dbContext.Settlements.Add(settlement);
        return settlement;
    }

    /// <summary>The whole world's chunk rectangle.</summary>
    private async Task<FogChunksResult> GetWorldAsync(Guid worldId, string ownerId, int radius)
    {
        var (min, max) = FogChunkLayout.WorldChunkRange(radius);
        return await NewService().GetChunksAsync(worldId, ownerId, min.U, max.U, min.V, max.V, Ct);
    }

    private static FogChunk ChunkAt(FogChunksResult result, FogChunkCoord coord) =>
        result.Chunks!.Single(c => c.Coord == coord);

    /// <summary>The mask cell at <paramref name="texel"/>, read back from the delivered chunk PNG (an empty chunk is fully unknown).</summary>
    private static FogMaskCell CellAt(FogChunksResult result, MaskTexel texel)
    {
        var chunk = ChunkAt(result, FogChunkLayout.ChunkOf(texel));
        if (chunk.Png is null)
        {
            return new FogMaskCell(255, 255, 0);
        }

        using var bitmap = SKBitmap.Decode(chunk.Png);
        var bounds = FogChunkLayout.Bounds(chunk.Coord);
        Assert.Equal(FogChunkLayout.ChunkSize, bitmap.Width);
        Assert.Equal(FogChunkLayout.ChunkSize, bitmap.Height);
        var pixel = bitmap.GetPixel(texel.U - bounds.MinU, texel.V - bounds.MinV);
        return new FogMaskCell(pixel.Red, pixel.Green, pixel.Blue);
    }

    [Fact]
    public async Task Rejects_an_unknown_world()
    {
        var result = await NewService().GetChunksAsync(Guid.NewGuid(), "player-1", 0, 0, 0, 0, Ct);

        Assert.Equal(FogChunkRejection.WorldNotFound, result.Rejection);
        Assert.False(result.Accepted);
    }

    [Fact]
    public async Task Rejects_an_inverted_rectangle_and_one_over_the_chunk_cap()
    {
        var worldId = AddWorld(6);
        await _dbContext.SaveChangesAsync(Ct);

        var inverted = await NewService().GetChunksAsync(worldId, "player-1", 1, 0, 0, 0, Ct);
        var tooMany = await NewService().GetChunksAsync(worldId, "player-1", 0, 16, 0, 16, Ct); // 17 x 17 = 289 > 256

        Assert.Equal(FogChunkRejection.InvalidRange, inverted.Rejection);
        Assert.Equal(FogChunkRejection.TooManyChunks, tooMany.Rejection);

        var atCap = await NewService().GetChunksAsync(worldId, "player-1", 0, 15, 0, 15, Ct); // 16 x 16 = 256
        Assert.True(atCap.Accepted);
        Assert.Equal(FogChunkService.MaxChunksPerRequest, atCap.Chunks!.Count);
    }

    [Fact]
    public async Task Delivers_every_requested_chunk_row_major_and_a_player_with_nothing_gets_them_all_empty()
    {
        var worldId = AddWorld(40);
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 40);

        var (min, max) = FogChunkLayout.WorldChunkRange(40);
        var expected = new List<FogChunkCoord>();
        for (var cv = min.V; cv <= max.V; cv++)
        {
            for (var cu = min.U; cu <= max.U; cu++)
            {
                expected.Add(new FogChunkCoord(cu, cv));
            }
        }

        Assert.Equal(expected, result.Chunks!.Select(c => c.Coord));
        Assert.All(result.Chunks!, c =>
        {
            Assert.Null(c.Png);
            Assert.Equal(FogChunkService.EmptyVersion, c.Version);
        });
        Assert.False(await _dbContext.PlayerExploredChunks.AnyAsync(Ct));
    }

    [Fact]
    public async Task Bakes_a_decodable_chunk_lit_up_around_the_players_own_settlement()
    {
        var worldId = AddWorld(6);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 6);

        Assert.True(result.Accepted);
        var cell = CellAt(result, FogMaskLayout.ToTexel(HexCoord.Origin));

        // At the settlement's own centre, both ramps must read fully revealed.
        Assert.Equal(0, cell.Unknown);
        Assert.Equal(0, cell.OutOfSight);
        Assert.NotNull(ChunkAt(result, FogChunkLayout.ChunkOf(HexCoord.Origin)).Png);
    }

    [Fact]
    public async Task Excludes_another_players_settlements()
    {
        var worldId = AddWorld(6);
        // Same ground, a second player without an Odin Statue — the control.
        AddSettlement(worldId, "player-2", 0, 1, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 6);

        // Nothing of player-1's own is here: no chunk is even generated.
        Assert.All(result.Chunks!, c => Assert.Null(c.Png));
        Assert.Equal(255, CellAt(result, FogMaskLayout.ToTexel(HexCoord.Origin)).Unknown);
    }

    [Fact]
    public async Task The_chunks_the_service_delivers_stitch_back_into_exactly_the_whole_world_mask()
    {
        // The end-to-end seam proof: service output (DB -> sources -> halo ->
        // per-chunk bake -> PNG -> decode) against the reference whole-world
        // Generate over the same inputs. The tower on (0, 3) stands inside the
        // level-3 longhouse's claim (radius 3), so it is chained and sees; the
        // one on (-1, 31) is cut off from every longhouse and sees nothing
        // (economy.md section 5), so the reference leaves it out.
        const int radius = 40;
        var worldId = AddWorld(radius);
        AddSettlement(worldId, "player-1", 0, 0, level: 3, towers: [(0, 3, 2), (-1, 31, 2)]);
        AddSettlement(worldId, "player-1", -30, 5, level: 1);
        AddSettlement(worldId, "player-1", 33, -3, level: 2);
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", radius);

        var sources = new List<FogVisionSource>
        {
            FogVisionRadii.ToVisionSource(new HexCoord(0, 0), 3)!.Value,
            FogVisionRadii.ToTowerVisionSource(new HexCoord(0, 3), 2),
            FogVisionRadii.ToVisionSource(new HexCoord(-30, 5), 1)!.Value,
            FogVisionRadii.ToVisionSource(new HexCoord(33, -3), 2)!.Value,
        };
        var explored = sources
            .SelectMany(s => s.Coord.WithinRadius(s.ExploredRadius))
            .ToHashSet();
        var worldBounds = FogMaskLayout.WorldBounds(radius);
        var whole = FogMaskGenerator.Generate(worldBounds, sources, explored);

        var multiChunk = result.Chunks!.Count(c => c.Png is not null);
        Assert.True(multiChunk >= 3, $"the world must exercise several generated chunks, got {multiChunk}");

        var compared = 0;
        for (var v = worldBounds.MinV + 1; v <= worldBounds.MaxV - 2; v++)
        {
            for (var u = worldBounds.MinU + 1; u <= worldBounds.MaxU - 2; u++)
            {
                var texel = new MaskTexel(u, v);
                var expected = whole[texel];
                var actual = CellAt(result, texel);

                // An empty chunk carries no noise seed: the shader never reads it there (ramp saturated).
                Assert.Equal(expected.Unknown, actual.Unknown);
                Assert.Equal(expected.OutOfSight, actual.OutOfSight);
                if (ChunkAt(result, FogChunkLayout.ChunkOf(texel)).Png is not null)
                {
                    Assert.Equal(expected.Lump, actual.Lump);
                }

                compared++;
            }
        }

        Assert.Equal(((2 * radius) + 1) * ((4 * radius) + 1), compared);
    }

    [Fact]
    public async Task Caches_each_chunk_and_a_settlement_change_only_dirties_the_chunks_near_it()
    {
        const int radius = 150;
        var worldId = AddWorld(radius);
        var home = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        var farAway = new HexCoord(-140, 70);
        AddSettlement(worldId, "player-1", farAway.Q, farAway.R, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var first = await GetWorldAsync(worldId, "player-1", radius);
        var second = await GetWorldAsync(worldId, "player-1", radius);

        var homeChunk = FogChunkLayout.ChunkOf(HexCoord.Origin);
        var farChunk = FogChunkLayout.ChunkOf(farAway);
        Assert.NotEqual(homeChunk, farChunk);

        // Nothing changed: same ETag, and the bytes come back from cache —
        // same reference, not merely equal content, proves the cache hit.
        Assert.Equal(first.ETag, second.ETag);
        Assert.Same(ChunkAt(first, homeChunk).Png, ChunkAt(second, homeChunk).Png);
        Assert.Same(ChunkAt(first, farChunk).Png, ChunkAt(second, farChunk).Png);

        home.Buildings[0].Level = 8;
        await _dbContext.SaveChangesAsync(Ct);
        var third = await GetWorldAsync(worldId, "player-1", radius);

        // The home longhouse levelled up: its chunk's version bumps and the
        // stale cache entry is not served ...
        Assert.NotEqual(first.ETag, third.ETag);
        Assert.NotEqual(ChunkAt(first, homeChunk).Version, ChunkAt(third, homeChunk).Version);
        Assert.NotSame(ChunkAt(first, homeChunk).Png, ChunkAt(third, homeChunk).Png);

        // ... while a chunk out of that settlement's reach keeps both its
        // version and its cached bytes: the change cost nothing there.
        Assert.Equal(ChunkAt(first, farChunk).Version, ChunkAt(third, farChunk).Version);
        Assert.Same(ChunkAt(first, farChunk).Png, ChunkAt(third, farChunk).Png);
    }

    [Fact]
    public async Task Explored_ground_in_a_neighbouring_chunk_near_the_seam_changes_this_chunks_version_and_pixels()
    {
        const int radius = 150;
        var worldId = AddWorld(radius);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var home = new FogChunkCoord(0, 0);
        var before = await GetWorldAsync(worldId, "player-1", radius);

        // One explored hex at texel (64, 0): the first column of the chunk east of home, 2 hexes from
        // texel (62, 0), the last column of home but one. Nothing in home's own bounds changes.
        var across = FogMaskLayout.ToHex(new MaskTexel(64, 0));
        var acrossChunk = FogChunkLayout.ChunkOf(across);
        Assert.Equal(new FogChunkCoord(1, 0), acrossChunk);
        var data = PersistedExploredBitset.Encode(acrossChunk, [across]);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = acrossChunk.U, ChunkV = acrossChunk.V, Bits = data.Bits,
        });
        await _dbContext.SaveChangesAsync(Ct);

        var after = await GetWorldAsync(worldId, "player-1", radius);

        Assert.NotEqual(ChunkAt(before, home).Version, ChunkAt(after, home).Version);
        Assert.NotSame(ChunkAt(before, home).Png, ChunkAt(after, home).Png);

        var nearSeam = new MaskTexel(62, 0);
        Assert.Equal(255, CellAt(before, nearSeam).Unknown);
        Assert.InRange(CellAt(after, nearSeam).Unknown, 1, 254);
    }

    [Fact]
    public async Task Persisted_history_survives_the_settlement_that_explored_it_being_lost()
    {
        var worldId = AddWorld(8);
        // Level 6 -> ExploredRadius(6) = 2 + 6/2 + 3 = 8, reaching (8, 0).
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 6);
        await _dbContext.SaveChangesAsync(Ct);

        await GetWorldAsync(worldId, "player-1", 8);

        // The settlement is gone entirely (abandoned/razed) — a fresh call
        // must still show the ground it once scouted as explored, because
        // §1e's whole point is that history outlives the source.
        _dbContext.Settlements.Remove(settlement);
        await _dbContext.SaveChangesAsync(Ct);

        var afterLoss = await GetWorldAsync(worldId, "player-1", 8);

        Assert.True(afterLoss.Accepted);
        Assert.Equal(0, CellAt(afterLoss, FogMaskLayout.ToTexel(new HexCoord(8, 0))).Unknown);
    }

    [Fact]
    public async Task Odins_ravens_widen_the_settlements_own_explored_and_visible_rings()
    {
        var worldId = AddWorld(30);
        // Level 1: ExploredRadius 5, VisibleRadius 3 (border 2). An Odin Statue at level 3 adds 6 rings.
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        // Same ground, a second player without an Odin Statue — the control.
        AddSettlement(worldId, "player-2", 0, 1, level: 1);
        settlement.Buildings.Add(new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.OdinStatue, Level = 3 });
        await _dbContext.SaveChangesAsync(Ct);

        var withOdin = await GetWorldAsync(worldId, "player-1", 30);
        var without = await GetWorldAsync(worldId, "player-2", 30);

        var edge = FogMaskLayout.ToTexel(new HexCoord(11, 0)); // 5 + 6 = 11 rings out
        var beyond = FogMaskLayout.ToTexel(new HexCoord(28, 0)); // past 11 + the 14-ring fade
        Assert.NotEqual(0, CellAt(without, edge).Unknown);
        Assert.Equal(0, CellAt(withOdin, edge).Unknown);
        Assert.Equal(255, CellAt(withOdin, beyond).Unknown);
        // Line of sight grew too: 3 + 6 = 9 rings out is no longer out of sight.
        var seen = FogMaskLayout.ToTexel(new HexCoord(9, 0));
        Assert.Equal(255, CellAt(without, seen).OutOfSight);
        Assert.Equal(0, CellAt(withOdin, seen).OutOfSight);
    }

    [Fact]
    public async Task An_unfinished_odin_statue_widens_nothing()
    {
        var worldId = AddWorld(30);
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        settlement.Buildings.Add(new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.OdinStatue, Level = 0 });
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 30);

        Assert.NotEqual(0, CellAt(result, FogMaskLayout.ToTexel(new HexCoord(11, 0))).Unknown);
    }

    [Fact]
    public async Task Odins_ravens_widen_what_a_travelling_army_explores()
    {
        var worldId = AddWorld(40);
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        settlement.Buildings.Add(new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.OdinStatue, Level = 5 });
        // The army stands at (20, 0), far outside the settlement's own (5 + 10 = 15) explored ring.
        _dbContext.AddArmyRows(new ArmyEntity
        {
            SettlementId = settlement.Id,
            Settlement = settlement,
            AtHome = false,
            IsSupporting = false,
            DepartedAt = DateTimeOffset.UnixEpoch,
            Path = [new HexPoint(20, 0)],
            CumulativeHours = [0],
            EdgeHours = [0],
            ReturnPath = [new HexPoint(20, 0), new HexPoint(0, 0)],
            ReturnCumulativeHours = [0, 1],
            ReturnEdgeHours = [0, 1],
            TurnAroundAt = DateTimeOffset.UnixEpoch.AddDays(3650),
            IsReturning = false,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Spearman, Count = 1 }],
        });
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 40);

        // A Spearman army sees 2 rings; Ravens at level 5 make it 12. (28, 0) is 8 rings from the
        // army and 28 from the settlement: only the widened army reveal explains it.
        Assert.Equal(0, CellAt(result, FogMaskLayout.ToTexel(new HexCoord(28, 0))).Unknown);
        Assert.Equal(0, CellAt(result, FogMaskLayout.ToTexel(new HexCoord(31, 0))).Unknown);
        Assert.NotEqual(0, CellAt(result, FogMaskLayout.ToTexel(new HexCoord(37, 0))).Unknown);
    }

    [Fact]
    public async Task An_in_transit_armys_walked_ground_becomes_persisted_history()
    {
        var worldId = AddWorld(10);
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);

        // Far out on a one-hex "leg" that's long since been reached, so the
        // position is (9, 0) whenever "now" is evaluated. Level-1
        // ExploredRadius is 6, so (9, 0) is outside the settlement's own
        // ring — only the army's walked-ground contribution explains it.
        _dbContext.AddArmyRows(new ArmyEntity
        {
            SettlementId = settlement.Id,
            Settlement = settlement,
            AtHome = false,
            IsSupporting = false,
            DepartedAt = DateTimeOffset.UnixEpoch,
            Path = [new HexPoint(9, 0)],
            CumulativeHours = [0],
            EdgeHours = [0],
            ReturnPath = [new HexPoint(9, 0), new HexPoint(0, 0)],
            ReturnCumulativeHours = [0, 1],
            ReturnEdgeHours = [0, 1],
            TurnAroundAt = DateTimeOffset.UnixEpoch.AddDays(3650),
            IsReturning = false,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Spearman, Count = 1 }],
        });
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 10);

        Assert.Equal(0, CellAt(result, FogMaskLayout.ToTexel(new HexCoord(9, 0))).Unknown);

        // Really persisted, not just "currently in range of a live source".
        var army = new HexCoord(9, 0);
        var chunk = FogChunkLayout.ChunkOf(army);
        var stored = await _dbContext.PlayerExploredChunks.SingleAsync(
            e => e.WorldId == worldId && e.OwnerId == "player-1" && e.ChunkU == chunk.U && e.ChunkV == chunk.V, Ct);
        Assert.Contains(army, PersistedExploredBitset.Decode(chunk, new ExploredChunkData(stored.Bits, stored.IsFull)));
    }

    [Fact]
    public async Task Etag_and_bytes_are_stable_across_calls_when_nothing_new_was_explored()
    {
        var worldId = AddWorld(6);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var first = await GetWorldAsync(worldId, "player-1", 6);
        var rowsAfterFirst = await _dbContext.PlayerExploredChunks.CountAsync(Ct);
        var second = await GetWorldAsync(worldId, "player-1", 6);

        // The ring was fully OR-ed in on the first call — the persisted
        // layer's own contribution must not force a bump on its own, and
        // the second call writes nothing.
        Assert.Equal(first.ETag, second.ETag);
        Assert.Equal(rowsAfterFirst, await _dbContext.PlayerExploredChunks.CountAsync(Ct));
        var originChunk = FogChunkLayout.ChunkOf(HexCoord.Origin);
        Assert.Same(ChunkAt(first, originChunk).Png, ChunkAt(second, originChunk).Png);
    }

    [Fact]
    public async Task Stores_only_the_chunks_a_player_touched_and_never_a_whole_world_row()
    {
        var worldId = AddWorld(150);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        await GetWorldAsync(worldId, "player-1", 150);

        var rows = await _dbContext.PlayerExploredChunks.ToListAsync(Ct);
        var (min, max) = FogChunkLayout.WorldChunkRange(150);
        var worldChunks = (max.U - min.U + 1) * (max.V - min.V + 1);

        Assert.NotEmpty(rows);
        // A radius-6 ring straddles at most a 2 x 2 block of chunks.
        Assert.InRange(rows.Count, 1, 4);
        Assert.True(rows.Count < worldChunks / 10);
        Assert.All(rows, r => Assert.Equal(PersistedExploredBitset.ByteCount, r.Bits!.Length));
    }

    [Fact]
    public async Task A_chunk_completed_by_the_players_rings_is_promoted_to_full_and_drops_its_bits()
    {
        var worldId = AddWorld(60);
        var chunk = new FogChunkCoord(0, 0);

        // Chunk (0, 0) explored except for the origin hex, stored as a bitset.
        var almost = new HashSet<HexCoord>();
        var bounds = FogChunkLayout.Bounds(chunk);
        for (var v = bounds.MinV; v < bounds.MaxV; v++)
        {
            for (var u = bounds.MinU; u < bounds.MaxU; u++)
            {
                var texel = new MaskTexel(u, v);
                if (FogMaskLayout.IsHexTexel(texel) && texel != FogMaskLayout.ToTexel(HexCoord.Origin))
                {
                    almost.Add(FogMaskLayout.ToHex(texel));
                }
            }
        }

        var data = PersistedExploredBitset.Encode(chunk, almost);
        Assert.False(data.IsFull);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = chunk.U, ChunkV = chunk.V, Bits = data.Bits,
        });
        AddSettlement(worldId, "player-1", 0, 0, level: 1); // its ring covers the missing origin
        await _dbContext.SaveChangesAsync(Ct);

        var result = await GetWorldAsync(worldId, "player-1", 60);

        var row = await _dbContext.PlayerExploredChunks.AsNoTracking()
            .SingleAsync(e => e.WorldId == worldId && e.ChunkU == 0 && e.ChunkV == 0, Ct);
        Assert.True(row.IsFull);
        Assert.Null(row.Bits);

        // And a full chunk reads explored far from any source: hex (40, 10)
        // is texel (40, 60) (v = 2r + q), 40 hexes from the level-1 ring.
        var farHex = new HexCoord(40, 10);
        Assert.Equal(chunk, FogChunkLayout.ChunkOf(farHex));
        Assert.Equal(0, CellAt(result, FogMaskLayout.ToTexel(farHex)).Unknown);
    }

    [Fact]
    public async Task A_full_chunk_row_is_left_alone_by_later_merges()
    {
        var worldId = AddWorld(60);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = 0, ChunkV = 0, Bits = null, IsFull = true,
        });
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        await GetWorldAsync(worldId, "player-1", 60);

        var row = await _dbContext.PlayerExploredChunks.AsNoTracking()
            .SingleAsync(e => e.WorldId == worldId && e.ChunkU == 0 && e.ChunkV == 0, Ct);
        Assert.True(row.IsFull);
        Assert.Null(row.Bits);
    }

    [Fact]
    public async Task Chunks_outside_the_world_are_empty_and_never_touch_the_database_rows()
    {
        var worldId = AddWorld(6);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        await _dbContext.SaveChangesAsync(Ct);

        var result = await NewService().GetChunksAsync(worldId, "player-1", 50, 51, 50, 51, Ct);

        Assert.True(result.Accepted);
        Assert.All(result.Chunks!, c => Assert.Null(c.Png));
    }

    [Fact]
    public async Task Explored_among_answers_from_current_discs_and_stored_chunks_only_for_the_owner()
    {
        var worldId = AddWorld(150);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        var oldGround = new HexCoord(-100, 40); // explored once, nothing there now
        var oldChunk = FogChunkLayout.ChunkOf(oldGround);
        var oldData = PersistedExploredBitset.Encode(oldChunk, [oldGround]);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = oldChunk.U, ChunkV = oldChunk.V, Bits = oldData.Bits,
        });
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-2", ChunkU = oldChunk.U, ChunkV = oldChunk.V, Bits = oldData.Bits,
        });
        await _dbContext.SaveChangesAsync(Ct);

        var exploredArea = new ExploredAreaService(_dbContext, TimeProvider.System);
        var area = await exploredArea.GetAsync(worldId, "player-1", persist: false, Ct);
        var neverSeen = new HexCoord(100, -40);
        var next = new HexCoord(-99, 40); // same chunk as oldGround, but a different hex

        var explored = await exploredArea.ExploredAmongAsync(
            area!, [HexCoord.Origin, new HexCoord(3, 0), oldGround, neverSeen, next], Ct);

        Assert.Equal(new HashSet<HexCoord> { HexCoord.Origin, new(3, 0), oldGround }, explored);

        // The fog-gated reads must not write: nothing persisted for the ring.
        Assert.Equal(2, await _dbContext.PlayerExploredChunks.CountAsync(Ct));
    }

    [Fact]
    public async Task A_settlement_whose_longhouse_is_destroyed_sees_nothing_around_its_centre()
    {
        var worldId = AddWorld(60);
        AddSettlement(worldId, "player-1", 0, 0, level: 0);
        await _dbContext.SaveChangesAsync(Ct);

        var area = await new ExploredAreaService(_dbContext, TimeProvider.System).GetAsync(worldId, "player-1", persist: false, Ct);

        Assert.Empty(area!.VisionSources);
        Assert.Empty(area.Discs);
    }

    [Fact]
    public async Task A_tower_of_a_razed_settlement_still_sees_when_it_is_chained_to_another_longhouse_and_nothing_when_it_is_not()
    {
        var worldId = AddWorld(60);
        AddSettlement(worldId, "player-1", 0, 0, level: 1); // claims radius 2 around (0, 0)
        AddSettlement(worldId, "player-1", 10, 0, level: 0, towers: [(2, 0, 1), (12, 0, 1)]);
        await _dbContext.SaveChangesAsync(Ct);

        var area = await new ExploredAreaService(_dbContext, TimeProvider.System).GetAsync(worldId, "player-1", persist: false, Ct);

        Assert.Equal(
            [new HexCoord(0, 0), new HexCoord(2, 0)],
            area!.VisionSources.Select(s => s.Coord).OrderBy(c => c.Q).ToArray());
        Assert.DoesNotContain(area.VisionSources, s => s.Coord == new HexCoord(10, 0) || s.Coord == new HexCoord(12, 0));
    }

    [Theory]
    [InlineData(UnitType.Karve, 6)]
    [InlineData(UnitType.Snekkja, 4)]
    [InlineData(UnitType.Thrall, 3)]
    [InlineData(UnitType.Spearman, 2)]
    [InlineData(UnitType.Catapult, 1)]
    public async Task A_travelling_army_explores_as_many_rings_as_its_best_sighted_unit_sees(UnitType unit, int rings)
    {
        var worldId = AddWorld(40);
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        _dbContext.AddArmyRows(new ArmyEntity
        {
            SettlementId = settlement.Id,
            Settlement = settlement,
            AtHome = false,
            IsSupporting = false,
            DepartedAt = DateTimeOffset.UnixEpoch,
            Path = [new HexPoint(20, 0)],
            CumulativeHours = [0],
            EdgeHours = [0],
            ReturnPath = [new HexPoint(20, 0), new HexPoint(0, 0)],
            ReturnCumulativeHours = [0, 1],
            ReturnEdgeHours = [0, 1],
            TurnAroundAt = DateTimeOffset.UnixEpoch.AddDays(3650),
            IsReturning = false,
            // The unit under test travels with a Ram, which sees no further than any other unit.
            Stacks = [new ArmyUnitStackEntity { UnitType = unit, Count = 1 }, new ArmyUnitStackEntity { UnitType = UnitType.Ram, Count = 3 }],
        });
        await _dbContext.SaveChangesAsync(Ct);

        var area = await new ExploredAreaService(_dbContext, TimeProvider.System).GetAsync(worldId, "player-1", persist: false, Ct);

        var standing = new HexCoord(20, 0);
        Assert.Equal([new ExploredDisc(standing, rings)], area!.LiveArmyDiscs);
        Assert.Contains(new ExploredDisc(standing, rings), area.Discs);
    }

    [Fact]
    public async Task Visible_ground_reaches_to_where_the_fog_is_fully_opaque_around_a_current_source()
    {
        var worldId = AddWorld(60);
        AddSettlement(worldId, "player-1", 0, 0, level: 1); // explored radius 5, so the mist is opaque past 5 + 11.2
        await _dbContext.SaveChangesAsync(Ct);
        var service = new ExploredAreaService(_dbContext, TimeProvider.System);
        var area = await service.GetAsync(worldId, "player-1", persist: false, Ct);

        var visible = await service.VisibleAmongAsync(
            area!, [new HexCoord(9, 0), new HexCoord(16, 0), new HexCoord(17, 0), new HexCoord(0, 17)], Ct);

        // Straight-line, not in hex steps: (16, 0) is 16 away (inside 5 + 11.2), (17, 0) is 17 (outside).
        Assert.Contains(new HexCoord(9, 0), visible);
        Assert.Contains(new HexCoord(16, 0), visible);
        Assert.DoesNotContain(new HexCoord(17, 0), visible);
        Assert.Equal(
            HexCoord.EuclideanDistance(HexCoord.Origin, new HexCoord(0, 17)) <= 5 + FogVisionRadii.SourceMistOpaqueMargin,
            visible.Contains(new HexCoord(0, 17)));
    }

    [Fact]
    public async Task Visible_ground_reaches_past_a_live_armys_vision_to_where_its_fog_is_fully_opaque()
    {
        var worldId = AddWorld(60);
        var settlement = AddSettlement(worldId, "player-1", 0, 0, level: 1);
        _dbContext.AddArmyRows(new ArmyEntity
        {
            SettlementId = settlement.Id,
            Settlement = settlement,
            AtHome = false,
            IsSupporting = false,
            DepartedAt = DateTimeOffset.UnixEpoch,
            Path = [new HexPoint(30, 0)],
            CumulativeHours = [0],
            EdgeHours = [0],
            ReturnPath = [new HexPoint(30, 0), new HexPoint(0, 0)],
            ReturnCumulativeHours = [0, 1],
            ReturnEdgeHours = [0, 1],
            TurnAroundAt = DateTimeOffset.UnixEpoch.AddDays(3650),
            IsReturning = false,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Spearman, Count = 1 }], // sees 2 rings
        });
        await _dbContext.SaveChangesAsync(Ct);
        var service = new ExploredAreaService(_dbContext, TimeProvider.System);
        var area = await service.GetAsync(worldId, "player-1", persist: false, Ct);

        var visible = await service.VisibleAmongAsync(area!, [new HexCoord(37, 0), new HexCoord(38, 0)], Ct);

        // 2 + 5.55 = 7.55 hexes straight-line from the army standing at (30, 0).
        Assert.Contains(new HexCoord(37, 0), visible);
        Assert.DoesNotContain(new HexCoord(38, 0), visible);
    }

    private async Task<(ExploredAreaService Service, ExploredArea Area)> StoreAsync(params HexCoord[] explored)
    {
        var worldId = AddWorld(150);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        foreach (var (chunk, hexes) in PersistedExploredBitset.GroupByChunk(explored))
        {
            _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
            {
                WorldId = worldId, OwnerId = "player-1", ChunkU = chunk.U, ChunkV = chunk.V,
                Bits = PersistedExploredBitset.Encode(chunk, hexes).Bits,
            });
        }

        await _dbContext.SaveChangesAsync(Ct);
        var service = new ExploredAreaService(_dbContext, TimeProvider.System);
        return (service, (await service.GetAsync(worldId, "player-1", persist: false, Ct))!);
    }

    [Fact]
    public async Task Stored_explored_ground_without_a_current_source_is_visible_as_far_as_a_marching_armys_mist_margin_straight_line()
    {
        var old = new HexCoord(-100, 40);
        var (service, area) = await StoreAsync(old);
        HexCoord[] candidates =
        [
            old, new HexCoord(old.Q + 1, old.R), new HexCoord(old.Q + 5, old.R), new HexCoord(old.Q + 6, old.R),
            new HexCoord(old.Q - 3, old.R + 6), new HexCoord(old.Q + 3, old.R + 4), new HexCoord(old.Q, old.R + 7),
        ];

        var visible = await service.VisibleAmongAsync(area, candidates, Ct);

        // 5.55 straight-line hexes: (-3, 6) is 5.2 away, (3, 4) 6.1, (6, 0) 6.0, (0, 7) 6.06.
        Assert.Equal(
            candidates.Where(c => HexCoord.EuclideanDistance(c, old) <= FogVisionRadii.ArmyMistOpaqueMargin).ToHashSet(),
            visible);
        Assert.Contains(new HexCoord(old.Q - 3, old.R + 6), visible);
        Assert.DoesNotContain(new HexCoord(old.Q + 3, old.R + 4), visible);
    }

    [Fact]
    public async Task The_margin_around_stored_ground_reaches_across_a_chunk_seam_into_a_chunk_without_a_stored_row()
    {
        // Texel column 63 of chunk -2: three hexes on lies in chunk -1, where nothing is stored.
        var edge = new HexCoord(-65, 40);
        var across = new HexCoord(-62, 40);
        var (service, area) = await StoreAsync(edge);
        Assert.NotEqual(FogChunkLayout.ChunkOf(edge), FogChunkLayout.ChunkOf(across));

        Assert.Contains(across, await service.VisibleAmongAsync(area, [across], Ct));
        Assert.DoesNotContain(new HexCoord(-58, 40), await service.VisibleAmongAsync(area, [new HexCoord(-58, 40)], Ct));
        Assert.Equal([across], await service.FirstVisibleAmongAsync(area, [[new HexCoord(-58, 40), across]], Ct));
    }

    [Fact]
    public async Task A_candidate_whose_neighbourhood_touches_no_stored_chunk_is_not_visible()
    {
        var (service, area) = await StoreAsync(new HexCoord(-100, 40));

        Assert.Empty(await service.VisibleAmongAsync(area, [new HexCoord(100, -40), new HexCoord(-100, 80)], Ct));
    }

    [Fact]
    public async Task The_first_visible_hex_of_each_group_is_found_in_the_given_order_through_current_sources_and_stored_ground()
    {
        var worldId = AddWorld(150);
        AddSettlement(worldId, "player-1", 0, 0, level: 1);
        var old = new HexCoord(-100, 40);
        var oldChunk = FogChunkLayout.ChunkOf(old);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = worldId, OwnerId = "player-1", ChunkU = oldChunk.U, ChunkV = oldChunk.V,
            Bits = PersistedExploredBitset.Encode(oldChunk, [old]).Bits,
        });
        await _dbContext.SaveChangesAsync(Ct);
        var service = new ExploredAreaService(_dbContext, TimeProvider.System);
        var area = await service.GetAsync(worldId, "player-1", persist: false, Ct);

        var first = await service.FirstVisibleAmongAsync(
            area!,
            [
                [new HexCoord(60, 0), new HexCoord(16, 0), new HexCoord(3, 0)],
                [new HexCoord(60, 0), new HexCoord(-107, 40), new HexCoord(-101, 40), old],
                [new HexCoord(60, 0), new HexCoord(61, 0)],
            ],
            Ct);

        // (-107, 40) is 7 hexes from the stored hex and out; (-101, 40) is 1 away and in, before the stored hex itself.
        Assert.Equal([new HexCoord(16, 0), new HexCoord(-101, 40), null], first);
    }
}
