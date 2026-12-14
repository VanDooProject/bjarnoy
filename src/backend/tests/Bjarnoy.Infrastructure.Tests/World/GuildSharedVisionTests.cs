using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Bjarnoy.Infrastructure.Tests.World;

/// <summary>
/// Guild shared vision (<c>docs/design/map-fog-v2.md</c> §1a): while two players are in one guild of a world, each sees with the
/// other's settlements, towers and marching armies and counts the other's stored explored ground as explored, without any of it
/// ever being written into their own history.
/// </summary>
public class GuildSharedVisionTests : IDisposable
{
    private const string Viewer = "viewer";
    private const string Mate = "mate";
    private const string Stranger = "stranger";
    private const int Radius = 200;

    private static readonly HexCoord MateHome = new(150, 0);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _dbContext;
    private readonly IMemoryCache _cache = new MemoryCache(new MemoryCacheOptions());
    private readonly Guid _worldId = Guid.NewGuid();
    private readonly Dictionary<string, Guid> _users = [];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public GuildSharedVisionTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        _dbContext = new WorldDbContext(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);
        _dbContext.Worlds.Add(new WorldEntity { Id = _worldId, Name = "Test", Radius = Radius }.WithTerrain());
        _dbContext.Islands.Add(new IslandEntity { Id = _worldId, WorldId = _worldId, Name = "Isle", FogChunks = [FogChunkLayout.ChunkOf(MateHome)] }.WithLand());
    }

    public void Dispose()
    {
        _dbContext.Dispose();
        _postgres.DropDatabase(_connectionString);
        _cache.Dispose();
    }

    private ExploredAreaService NewArea() => new(_dbContext, TimeProvider.System);

    private Guid UserOf(string owner)
    {
        if (!_users.TryGetValue(owner, out var id))
        {
            id = Guid.NewGuid();
            _users[owner] = id;
            _dbContext.AddUsers(new UserEntity { Id = id, UserName = owner, NormalizedUserName = owner.ToUpperInvariant(), PasswordHash = "x" });
        }

        return id;
    }

    private SettlementEntity AddSettlement(string owner, HexCoord at)
    {
        var settlement = new SettlementEntity
        {
            Id = Guid.NewGuid(),
            WorldId = _worldId,
            IslandId = _worldId,
            UserId = UserOf(owner),
            Name = owner,
            OwnerName = owner,
            OwnerId = owner,
            CentreQ = at.Q,
            CentreR = at.R,
            FoundedAt = DateTimeOffset.UnixEpoch,
            Buildings = [new PlacedBuildingEntity { Q = at.Q, R = at.R, Type = BuildingType.Longhouse, Level = 1 }],
        };
        _dbContext.Settlements.Add(settlement);
        return settlement;
    }

    private GuildEntity AddGuild(params string[] members)
    {
        var guild = new GuildEntity { WorldId = _worldId, Name = "Guild", Tag = "GLD", CreatedAt = DateTimeOffset.UnixEpoch };
        foreach (var member in members)
        {
            guild.Memberships.Add(new GuildMembershipEntity { UserId = UserOf(member), JoinedAt = DateTimeOffset.UnixEpoch });
        }

        _dbContext.Guilds.Add(guild);
        return guild;
    }

    /// <summary>A marching army of <paramref name="settlement"/> standing at <paramref name="at"/> (one long-since reached hex).</summary>
    private void AddMarchingArmy(SettlementEntity settlement, HexCoord at)
    {
        _dbContext.AddArmyRows(new ArmyEntity
        {
            SettlementId = settlement.Id,
            Settlement = settlement,
            AtHome = false,
            IsSupporting = false,
            DepartedAt = DateTimeOffset.UnixEpoch,
            Path = [new HexPoint(at.Q, at.R)],
            CumulativeHours = [0],
            EdgeHours = [0],
            ReturnPath = [new HexPoint(at.Q, at.R), new HexPoint(settlement.CentreQ, settlement.CentreR)],
            ReturnCumulativeHours = [0, 1],
            ReturnEdgeHours = [0, 1],
            TurnAroundAt = DateTimeOffset.UnixEpoch.AddDays(3650),
            IsReturning = false,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Spearman, Count = 1 }],
        });
    }

    private void StoreMemory(string owner, HexCoord hex)
    {
        var chunk = FogChunkLayout.ChunkOf(hex);
        var data = PersistedExploredBitset.Encode(chunk, [hex]);
        _dbContext.PlayerExploredChunks.Add(new PlayerExploredChunkEntity
        {
            WorldId = _worldId, OwnerId = owner, ChunkU = chunk.U, ChunkV = chunk.V, Bits = data.Bits, IsFull = data.IsFull,
        });
    }

    private async Task LeaveGuildAsync(string owner)
    {
        var userId = UserOf(owner);
        _dbContext.GuildMemberships.RemoveRange(_dbContext.GuildMemberships.Where(m => m.UserId == userId));
        await _dbContext.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task A_guildmates_settlement_makes_its_ground_seen_and_explored_for_the_viewer_while_in_the_guild()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Mate, MateHome);
        AddGuild(Viewer, Mate);
        await _dbContext.SaveChangesAsync(Ct);

        var service = NewArea();
        var inGuild = (await service.GetAsync(_worldId, Viewer, persist: false, Ct))!;

        Assert.Equal([Viewer, Mate], inGuild.MemberOwnerIds);
        Assert.Equal([Viewer], inGuild.Settlements.Select(s => s.OwnerId).Distinct());
        Assert.Contains(MateHome, inGuild.VisionSources.Select(v => v.Coord));
        Assert.Contains(MateHome, inGuild.SightDiscs.Select(d => d.Centre));
        Assert.Contains(MateHome, await service.ExploredAmongAsync(inGuild, [MateHome], Ct));
        Assert.Contains(MateHome, await service.VisibleAmongAsync(inGuild, [MateHome], Ct));
        Assert.Contains(_worldId, await service.SeenIslandIdsAsync(inGuild, cancellationToken: Ct));
        Assert.Contains(_worldId, await service.SeenIslandIdsAsync(inGuild, among: [_worldId], cancellationToken: Ct));
        Assert.Empty(await service.SeenIslandIdsAsync(inGuild, among: [Guid.NewGuid()], cancellationToken: Ct));

        await LeaveGuildAsync(Viewer);
        var after = (await service.GetAsync(_worldId, Viewer, persist: false, Ct))!;
        Assert.DoesNotContain(MateHome, await service.ExploredAmongAsync(after, [MateHome], Ct));
        Assert.DoesNotContain(MateHome, await service.VisibleAmongAsync(after, [MateHome], Ct));
        Assert.Empty(await service.SeenIslandIdsAsync(after, cancellationToken: Ct));
    }

    [Fact]
    public async Task The_sight_resolves_the_claims_of_the_islands_of_the_viewers_and_their_guildmates_settlements_only()
    {
        var otherIsland = Guid.NewGuid();
        _dbContext.Islands.Add(new IslandEntity { Id = otherIsland, WorldId = _worldId, Index = 1, Name = "Elsewhere" }.WithLand());
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Stranger, MateHome).IslandId = otherIsland;
        await _dbContext.SaveChangesAsync(Ct);

        await NewArea().GetAsync(_worldId, Viewer, persist: false, Ct);

        var cache = ResolvedClaimsCache.Shared;
        Assert.True(cache.TryGetIsland(_worldId, _worldId, Guid.Empty, out _));
        Assert.False(cache.TryGetIsland(_worldId, otherIsland, Guid.Empty, out _));
    }

    [Fact]
    public async Task A_non_members_vision_is_not_shared()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Stranger, MateHome);
        AddSettlement(Mate, new HexCoord(-150, 0));
        AddGuild(Viewer, Mate);
        StoreMemory(Stranger, new HexCoord(0, 100));
        await _dbContext.SaveChangesAsync(Ct);

        var service = NewArea();
        var area = (await service.GetAsync(_worldId, Viewer, persist: false, Ct))!;

        Assert.DoesNotContain(Stranger, area.MemberOwnerIds);
        Assert.DoesNotContain(MateHome, area.VisionSources.Select(v => v.Coord));
        Assert.Empty(await service.ExploredAmongAsync(area, [MateHome, new HexCoord(0, 100)], Ct));
        Assert.Empty(await service.VisibleAmongAsync(area, [MateHome, new HexCoord(0, 100)], Ct));
    }

    [Fact]
    public async Task A_guild_of_another_world_or_a_disbanded_guild_shares_nothing()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Mate, MateHome);
        var guild = AddGuild(Viewer, Mate);
        guild.DisbandedAt = DateTimeOffset.UnixEpoch;
        await _dbContext.SaveChangesAsync(Ct);

        var area = (await NewArea().GetAsync(_worldId, Viewer, persist: false, Ct))!;

        Assert.Equal([Viewer], area.MemberOwnerIds);
        Assert.Empty(area.GuildmateDiscs);
    }

    [Fact]
    public async Task A_guildmates_stored_memory_counts_while_in_the_guild_and_is_gone_after_leaving_with_nothing_copied_over()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Mate, MateHome);
        AddGuild(Viewer, Mate);
        var oldGround = new HexCoord(-80, 40); // the mate explored it once; nothing sees it now
        StoreMemory(Mate, oldGround);
        await _dbContext.SaveChangesAsync(Ct);

        var service = NewArea();
        var inGuild = (await service.GetAsync(_worldId, Viewer, persist: true, Ct))!;
        Assert.Contains(oldGround, await service.ExploredAmongAsync(inGuild, [oldGround], Ct));

        // The viewer's polling wrote only their own ground: nothing of the mate's discs or memory is in their rows.
        var viewerRows = await _dbContext.PlayerExploredChunks.Where(c => c.OwnerId == Viewer).ToListAsync(Ct);
        Assert.NotEmpty(viewerRows);
        var viewerHexes = viewerRows
            .SelectMany(r => PersistedExploredBitset.Decode(new FogChunkCoord(r.ChunkU, r.ChunkV), new ExploredChunkData(r.Bits, r.IsFull)))
            .ToHashSet();
        Assert.DoesNotContain(oldGround, viewerHexes);
        Assert.DoesNotContain(MateHome, viewerHexes);

        await LeaveGuildAsync(Viewer);
        var after = (await service.GetAsync(_worldId, Viewer, persist: true, Ct))!;

        Assert.Equal([Viewer], after.MemberOwnerIds);
        Assert.Empty(await service.ExploredAmongAsync(after, [oldGround, MateHome], Ct));
        Assert.Contains(HexCoord.Origin, await service.ExploredAmongAsync(after, [HexCoord.Origin], Ct));
    }

    [Fact]
    public async Task A_rival_building_only_a_guildmate_sees_is_visible_to_the_viewer_and_not_after_leaving()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Mate, MateHome);
        AddGuild(Viewer, Mate);
        await _dbContext.SaveChangesAsync(Ct);

        var rivalBuilding = new HexCoord(153, 0); // next to the mate's longhouse, far from the viewer's own sight
        var service = NewArea();
        var inGuild = (await service.GetAsync(_worldId, Viewer, persist: false, Ct))!;
        Assert.Contains(rivalBuilding, await service.VisibleAmongAsync(inGuild, [rivalBuilding], Ct));
        Assert.NotNull((await service.FirstVisibleAmongAsync(inGuild, [[rivalBuilding]], Ct))[0]);

        await LeaveGuildAsync(Viewer);
        var after = (await service.GetAsync(_worldId, Viewer, persist: false, Ct))!;
        Assert.Empty(await service.VisibleAmongAsync(after, [rivalBuilding], Ct));
        Assert.Null((await service.FirstVisibleAmongAsync(after, [[rivalBuilding]], Ct))[0]);
    }

    [Fact]
    public async Task A_foreign_army_only_a_guildmate_sees_is_delivered_to_the_viewer_and_the_guildmates_own_army_too()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        var mate = AddSettlement(Mate, MateHome);
        var stranger = AddSettlement(Stranger, new HexCoord(0, 180));
        AddGuild(Viewer, Mate);
        AddMarchingArmy(stranger, new HexCoord(152, 0)); // in the mate's sight only
        AddMarchingArmy(mate, new HexCoord(-100, 0)); // the mate's own army, away from everyone's settlements
        await _dbContext.SaveChangesAsync(Ct);

        var foreign = new ForeignArmyService(_dbContext, NewArea());
        var seen = await foreign.GetAsync(_worldId, Viewer, DateTimeOffset.UtcNow, Ct);

        Assert.Contains(seen, a => a.Position == new HexCoord(152, 0) && a.UserId == UserOf(Stranger));
        Assert.Contains(seen, a => a.Position == new HexCoord(-100, 0) && a.UserId == UserOf(Mate));

        // Only the guildmate's own army shares its sight with the viewer (a Spearman's radius, no Ravens); a rival's radius is never sent.
        var expected = FogVisionRadii.ArmyVisionRadius([new UnitStack(UnitType.Spearman, 1)]);
        Assert.Equal(expected, seen.Single(a => a.UserId == UserOf(Mate)).SharedVisionRadius);
        Assert.Null(seen.Single(a => a.UserId == UserOf(Stranger)).SharedVisionRadius);

        await LeaveGuildAsync(Viewer);
        Assert.Empty(await foreign.GetAsync(_worldId, Viewer, DateTimeOffset.UtcNow, Ct));
    }

    [Fact]
    public async Task A_guildmates_army_shares_the_same_radius_its_owner_sees_with_Odins_ravens_of_its_home()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        var mate = AddSettlement(Mate, MateHome);
        mate.Buildings.Add(new PlacedBuildingEntity { Q = MateHome.Q + 1, R = MateHome.R, Type = BuildingType.OdinStatue, Level = 5 });
        AddGuild(Viewer, Mate);
        AddMarchingArmy(mate, new HexCoord(-100, 0));
        await _dbContext.SaveChangesAsync(Ct);

        var seen = await new ForeignArmyService(_dbContext, NewArea()).GetAsync(_worldId, Viewer, DateTimeOffset.UtcNow, Ct);

        // What the mate's own army response and live disc use: a Spearman's 2 rings plus the 10 of Ravens at level 5.
        var expected = FogVisionRadii.ArmyVisionRadius([new UnitStack(UnitType.Spearman, 1)], mate.ToDomain().VisionBonusRings);
        Assert.Equal(12, expected);
        Assert.Equal(expected, seen.Single(a => a.UserId == UserOf(Mate)).SharedVisionRadius);
    }

    [Fact]
    public async Task Fog_chunks_light_up_around_a_guildmates_settlement_and_their_version_changes_on_joining()
    {
        AddSettlement(Viewer, HexCoord.Origin);
        AddSettlement(Mate, MateHome);
        StoreMemory(Mate, new HexCoord(0, 120));
        await _dbContext.SaveChangesAsync(Ct);

        var fog = new FogChunkService(_dbContext, _cache, TimeProvider.System);
        var (min, max) = FogChunkLayout.WorldChunkRange(Radius);
        var before = await fog.GetChunksAsync(_worldId, Viewer, min.U, max.U, min.V, max.V, Ct);
        var overviewBefore = await new FogOverviewService(_dbContext, _cache, TimeProvider.System).GetAsync(_worldId, Viewer, Ct);

        AddGuild(Viewer, Mate);
        await _dbContext.SaveChangesAsync(Ct);
        var after = await fog.GetChunksAsync(_worldId, Viewer, min.U, max.U, min.V, max.V, Ct);
        var overviewAfter = await new FogOverviewService(_dbContext, _cache, TimeProvider.System).GetAsync(_worldId, Viewer, Ct);

        var mateChunk = FogChunkLayout.ChunkOf(MateHome);
        var memoryChunk = FogChunkLayout.ChunkOf(new HexCoord(0, 120));
        Assert.Equal(FogChunksResultExtensions.EmptyVersion, before.Chunks!.Single(c => c.Coord == mateChunk).Version);
        Assert.Null(before.Chunks!.Single(c => c.Coord == mateChunk).Png);
        Assert.NotNull(after.Chunks!.Single(c => c.Coord == mateChunk).Png);
        Assert.NotEqual(before.Chunks!.Single(c => c.Coord == memoryChunk).Version, after.Chunks!.Single(c => c.Coord == memoryChunk).Version);
        Assert.NotEqual(before.ETag, after.ETag);
        Assert.NotEqual(overviewBefore.Version, overviewAfter.Version);

        // Only the viewer's own ground was stored for them.
        Assert.DoesNotContain(
            await _dbContext.PlayerExploredChunks.Where(c => c.OwnerId == Viewer).ToListAsync(Ct),
            r => r.ChunkU == mateChunk.U && r.ChunkV == mateChunk.V);
    }

    private static class FogChunksResultExtensions
    {
        public const string EmptyVersion = FogChunkService.EmptyVersion;
    }
}
