using Bjarnoy.Domain.Guilds;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Movement = Bjarnoy.Domain.Movement.Movement;

namespace Bjarnoy.Infrastructure.Tests.Combat;

/// <summary>
/// Infra-level coverage for <see cref="FieldBattleService"/> (issue #206):
/// hostility short-circuits, home-hex exclusion, a full end-to-end
/// interception (winner keeps marching, loser is force-retreated home),
/// an exact tie, and the exactly-once claim under a simulated race between
/// two independent <see cref="WorldDbContext"/> instances sharing one
/// connection. Uses the same PostgreSQL template-database pattern as
/// <c>PlotReservationServiceTests</c>.
/// </summary>
public sealed class FieldBattleServiceTests : IDisposable
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public FieldBattleServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        using var setup = CreateContext();
    }

    public void Dispose() => _postgres.DropDatabase(_connectionString);

    private WorldDbContext CreateContext() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);

    /// <summary>
    /// All-land generation options: a single, huge island covering every hex
    /// near the origin, so movement paths and <see cref="Army.ForceFieldRetreat"/>'s
    /// pathfinding never have to think about water.
    /// </summary>
    private static WorldGenerationOptions LandOptions => new()
    {
        // Seed 14 is one where the discs of the cells around the origin cover every
        // hex within 30 of it (WorldGeneratorTests.The_all_land_test_options_cover_the_origin
        // guards this with the same numbers; re-search a seed if the island shape changes):
        // one 100-hex-wide disc per 100-hex cell (a single-vertex spine, no islets
        // possible to matter, no warp, no coast noise, every cell an island), so the
        // ground around the origin is land — no sea or sand (grass, forest and the odd grove; a single-vertex
        // spine has no mountain chain).
        Seed = 14,
        Radius = 500,
        IslandCellSize = 100,
        IslandChance = 1.0,
        IslandMaxReach = 0.0, // overlapping discs on purpose: legacy reach budget,
        IslandMinGap = 0.0, // and no min-gap rule to drop the overlapping ones
        IslandMinWidth = 100.0,
        IslandMaxWidth = 100.0,
        IslandMinSegments = 1,
        IslandMaxSegments = 1,
        IslandCoastWarp = 0.0,
        IslandCoastNoise = 0.0,
        IslandSmallShare = 0.0,
        IslandLargeShare = 0.0,
        BeachThreshold = 1.0,
        MountainThreshold = 0.0,
        MountainRockiness = 2.0,
        ForestRockiness = 2.0,
    };

    private Guid AddWorld(WorldDbContext db)
    {
        var options = LandOptions;
        var world = new WorldEntity { Name = "Test", MaxPlayers = 100 };
        world.ApplyGenerationOptions(options);
        db.Worlds.Add(world);
        return world.Id;
    }

    private Guid AddUser(WorldDbContext db)
    {
        var user = new UserEntity
        {
            UserName = $"user-{Guid.NewGuid()}",
            NormalizedUserName = $"user-{Guid.NewGuid()}",
            PasswordHash = "hash",
        };
        db.AddUsers(user);
        return user.Id;
    }

    /// <summary>A guild of <paramref name="worldId"/> with <paramref name="members"/> as real memberships (what <c>GuildRelations</c> reads).</summary>
    private static Guid AddGuild(WorldDbContext db, Guid worldId, params Guid[] members)
    {
        var guild = new GuildEntity { WorldId = worldId, Name = $"Guild {Guid.NewGuid()}", Tag = Guid.NewGuid().ToString("N")[..5] };
        db.Guilds.Add(guild);
        foreach (var member in members)
        {
            db.GuildMemberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = member });
        }

        return guild.Id;
    }

    private static void AddPeaceTreaty(WorldDbContext db, Guid guildA, Guid guildB, PeaceTreatyStatus status = PeaceTreatyStatus.Active) =>
        db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
        {
            ProposerGuildId = guildA, TargetGuildId = guildB, ProposedByUserId = Guid.NewGuid(), Status = status,
        });

    private Guid AddIsland(WorldDbContext db, Guid worldId)
    {
        var island = new IslandEntity
        {
            WorldId = worldId,
            Index = 0,
            Name = "Test Island",
            CentreQ = 0,
            CentreR = 0,
            StartPositions = [new HexPoint(0, 0)],
        };
        db.Islands.Add(island);
        return island.Id;
    }

    private Guid AddSettlement(WorldDbContext db, Guid worldId, Guid islandId, Guid userId, int centreQ, int centreR)
    {
        var settlement = new SettlementEntity
        {
            WorldId = worldId,
            IslandId = islandId,
            Name = "Home",
            OwnerName = "Owner",
            OwnerId = userId.ToString(),
            UserId = userId,
            CentreQ = centreQ,
            CentreR = centreR,
        };
        db.Settlements.Add(settlement);
        return settlement.Id;
    }

    private static ArmyEntity MakeInTransitArmy(
        Guid settlementId,
        (int Q, int R)[] path,
        double[] cumulativeHours,
        DateTimeOffset departedAt,
        params (UnitType Type, int Count)[] stacks)
    {
        var army = new ArmyEntity
        {
            SettlementId = settlementId,
            HomeSpotQ = path[0].Q,
            HomeSpotR = path[0].R,
            Mission = (int)ArmyMission.Move,
            AtHome = false,
            DepartedAt = departedAt,
            Path = [.. path.Select(p => new HexPoint(p.Q, p.R))],
            CumulativeHours = [.. cumulativeHours],
            EdgeHours = [.. cumulativeHours],
            ReturnPath = [.. path.Reverse().Select(p => new HexPoint(p.Q, p.R))],
            ReturnCumulativeHours = [.. cumulativeHours],
            ReturnEdgeHours = [.. cumulativeHours],
            TurnAroundAt = departedAt + TimeSpan.FromHours(cumulativeHours[^1]),
            IsReturning = false,
        };

        foreach (var (type, count) in stacks)
        {
            army.Stacks.Add(new ArmyUnitStackEntity { ArmyId = army.Id, UnitType = type, Count = count });
        }

        return army;
    }

    /// <summary>Mirrors <c>ArmyService</c>'s own <c>LoadArmyAsync</c> include chain — everything <see cref="FieldBattleService"/> touches.</summary>
    private static Task<ArmyEntity?> LoadAsync(WorldDbContext db, Guid armyId, CancellationToken ct) =>
        db.Armies
            .Include(a => a.Stacks)
            .Include(a => a.Settlement!).ThenInclude(s => s.World)
            .Include(a => a.Settlement!).ThenInclude(s => s.Buildings)
            .FirstOrDefaultAsync(a => a.Id == armyId, ct);

    [Fact]
    public async Task Same_owner_armies_never_fight_even_on_a_head_on_crossing()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userId = AddUser(db);
        var settlementA = AddSettlement(db, worldId, islandId, userId, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, userId, 20, 0);

        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;
        var resolved = await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);

        Assert.Equal(FieldBattleOutcome.None, resolved);
        Assert.Empty(db.FieldBattleReports);
    }

    [Fact]
    public async Task An_army_that_sets_out_after_the_settle_instant_is_not_met_by_it()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);

        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0 + TimeSpan.FromHours(2), (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;

        // B has not left yet at hour 1; at hour 6 both have crossed.
        Assert.Equal(FieldBattleOutcome.None, await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(1), Ct));
        Assert.NotEqual(FieldBattleOutcome.None, await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(6), Ct));
    }

    [Fact]
    public async Task An_army_whose_route_comes_nowhere_near_is_not_loaded()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var armyA = MakeInTransitArmy(settlementA, [(-2, 0), (-1, 0), (0, 0)], [0, 1, 2], T0, (UnitType.Axeman, 10));
        var far = MakeInTransitArmy(settlementB, [(22, 0), (21, 0), (20, 0)], [0, 1, 2], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, far);
        await db.SaveChangesAsync(Ct);
        db.ChangeTracker.Clear();

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;

        Assert.Equal(FieldBattleOutcome.None, await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct));
        Assert.DoesNotContain(db.ChangeTracker.Entries<ArmyEntity>(), e => e.Entity.Id == far.Id);
    }

    [Fact]
    public async Task An_army_rerouted_earlier_in_the_request_is_met_on_its_new_route()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(26, 0), (25, 0), (24, 0), (23, 0), (22, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        // Changed, not saved: the row the query sees still has the far route.
        armyB.Path = [new HexPoint(2, 0), new HexPoint(1, 0), new HexPoint(0, 0), new HexPoint(-1, 0), new HexPoint(-2, 0)];

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;

        Assert.NotEqual(FieldBattleOutcome.None, await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct));
    }

    /// <summary>
    /// Two armies that march through each other's path at hour 3: the user pair is set up by <paramref name="setup"/> (guild
    /// memberships and treaties) and the result is whether a field battle happened.
    /// </summary>
    private async Task<FieldBattleOutcome> MeetAsync(Func<WorldDbContext, Guid, Guid, Guid, bool> setup)
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userA = AddUser(db);
        var userB = AddUser(db);
        var sameOwner = setup(db, worldId, userA, userB);
        var settlementA = AddSettlement(db, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, sameOwner ? userA : userB, 20, 0);

        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;
        return await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);
    }

    [Fact]
    public async Task Armies_of_two_unrelated_players_fight()
    {
        var resolved = await MeetAsync((_, _, _, _) => false);

        Assert.NotEqual(FieldBattleOutcome.None, resolved);
    }

    [Fact]
    public async Task Same_guild_armies_never_fight()
    {
        var resolved = await MeetAsync((db, worldId, a, b) =>
        {
            AddGuild(db, worldId, a, b);
            return false;
        });

        Assert.Equal(FieldBattleOutcome.None, resolved);
    }

    [Fact]
    public async Task Armies_of_guilds_with_an_active_peace_treaty_never_fight()
    {
        var resolved = await MeetAsync((db, worldId, a, b) =>
        {
            AddPeaceTreaty(db, AddGuild(db, worldId, a), AddGuild(db, worldId, b));
            return false;
        });

        Assert.Equal(FieldBattleOutcome.None, resolved);
    }

    [Fact]
    public async Task A_peace_treaty_that_is_only_proposed_does_not_stop_the_fight()
    {
        var resolved = await MeetAsync((db, worldId, a, b) =>
        {
            AddPeaceTreaty(db, AddGuild(db, worldId, a), AddGuild(db, worldId, b), PeaceTreatyStatus.Proposed);
            return false;
        });

        Assert.NotEqual(FieldBattleOutcome.None, resolved);
    }

    [Fact]
    public async Task Armies_of_the_same_owner_never_fight()
    {
        var resolved = await MeetAsync((_, _, _, _) => true);

        Assert.Equal(FieldBattleOutcome.None, resolved);
    }

    /// <summary>
    /// Armies A (axemen) and B (spearmen) meet head-on around hex (0,0), where the settlement of <c>owner</c> stands (a longhouse
    /// claim). <paramref name="owner"/> picks whose it is relative to A: the same guild, or a stranger. Returns who defended.
    /// </summary>
    private async Task<(bool SideADefended, bool SideBDefended)> MeetOnForeignClaimAsync(bool ownerIsAsGuildmate)
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userA = AddUser(db);
        var userB = AddUser(db);
        var owner = AddUser(db);
        var settlementA = AddSettlement(db, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, userB, 20, 0);
        var claimOwner = AddSettlement(db, worldId, islandId, owner, 0, 0);
        db.PlacedBuildings.Add(new PlacedBuildingEntity { SettlementId = claimOwner, Q = 0, R = 0, Type = Bjarnoy.Domain.Buildings.BuildingType.Longhouse, Level = 3 });
        if (ownerIsAsGuildmate)
        {
            AddGuild(db, worldId, userA, owner);
        }

        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;
        var resolved = await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);
        Assert.NotEqual(FieldBattleOutcome.None, resolved);

        var report = Assert.Single(db.FieldBattleReports.Local);
        var aIsSideA = report.SideAArmyId == armyA.Id;
        return (aIsSideA ? report.SideAWasDefending : report.SideBWasDefending, aIsSideA ? report.SideBWasDefending : report.SideAWasDefending);
    }

    [Fact]
    public async Task An_army_meeting_on_a_guildmates_territory_defends_there_even_though_it_is_not_its_home()
    {
        var (aDefended, bDefended) = await MeetOnForeignClaimAsync(ownerIsAsGuildmate: true);

        Assert.True(aDefended);
        Assert.False(bDefended);
    }

    [Fact]
    public async Task On_a_strangers_territory_neither_army_defends()
    {
        var (aDefended, bDefended) = await MeetOnForeignClaimAsync(ownerIsAsGuildmate: false);

        Assert.False(aDefended);
        Assert.False(bDefended);
    }

    [Fact]
    public async Task Arrivals_on_an_armys_own_home_hex_are_never_treated_as_a_meeting()
    {
        // Both armies' paths pass through side B's home hex (20,0) at the
        // same moment — this must never be reported as an interception,
        // matching MovementOccupancy.EarliestMeeting's excludeHex contract.
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userA = AddUser(db);
        var userB = AddUser(db);
        var settlementA = AddSettlement(db, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, userB, 20, 0);

        var armyA = MakeInTransitArmy(
            settlementA, [(18, 0), (19, 0), (20, 0)], [0, 1, 2], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(20, 0)], [0], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;
        var resolved = await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);

        Assert.Equal(FieldBattleOutcome.None, resolved);
        Assert.Empty(db.FieldBattleReports);
    }

    [Fact]
    public async Task A_hostile_meeting_resolves_the_winner_keeps_marching_and_the_loser_is_force_retreated()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userA = AddUser(db);
        var userB = AddUser(db);
        var settlementA = AddSettlement(db, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, userB, 20, 0);

        // Both cross hex (0,0) during [T0+2h, T0+3h) — a clean, unambiguous meeting.
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loadedA = (await LoadAsync(db, armyA.Id, Ct))!;
        var now = T0 + TimeSpan.FromHours(3);
        var resolved = await service.TryResolveAsync(loadedA, loadedA.ToDomain(), now, Ct);
        Assert.Equal(FieldBattleOutcome.Fought, resolved);
        await db.SaveChangesAsync(Ct);

        var report = Assert.Single(db.FieldBattleReports);
        Assert.Equal(0, report.HexQ);
        Assert.Equal(0, report.HexR);

        // 10 Axemen (Attack 40 each -> 400) beat 5 Spearmen (Attack 15 each -> 75) on neutral ground.
        Assert.Equal((int)FieldBattleWinner.SideA, report.Winner);

        var winnerAfter = (await LoadAsync(db, armyA.Id, Ct))!.ToDomain();
        Assert.IsType<ArmyLocation.InTransit>(winnerAfter.Location);
        var winnerTransit = (ArmyLocation.InTransit)winnerAfter.Location;
        // The winner's own journey is untouched.
        Assert.False(winnerTransit.Movement.IsReturning);
        Assert.Equal(armyA.Path, ((List<HexPoint>)[.. winnerTransit.Movement.Path.Select(c => new HexPoint(c.Q, c.R))]));

        var loserAfter = (await LoadAsync(db, armyB.Id, Ct))!.ToDomain();
        Assert.IsType<ArmyLocation.InTransit>(loserAfter.Location);
        var loserTransit = (ArmyLocation.InTransit)loserAfter.Location;
        // The loser was forced onto a brand-new retreat leg, immune and heading home.
        Assert.True(loserTransit.Movement.IsReturning);
        Assert.Equal(loserTransit.Movement.DepartedAt + Movement.FleeProtection, loserTransit.Movement.FieldBattleImmuneUntil);
        Assert.Equal(new HexCoord(0, 0), loserTransit.Movement.Path[0]);
    }

    /// <summary>
    /// A loser with a single unit loses it (half of one rounds up to one): no army is left, so its row is removed instead of being
    /// sent on a retreat with no units. Such a row has no upkeep, never starves and stood on other players' maps for good.
    /// Checked from both sides: the winner settling (the other row goes) and the wiped-out army settling itself.
    /// </summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_side_that_loses_every_unit_in_a_field_battle_is_removed_not_sent_home_empty(bool loserSettles)
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var winner = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var loser = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 1));
        db.AddArmyRows(winner, loser);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var settling = (await LoadAsync(db, loserSettles ? loser.Id : winner.Id, Ct))!;
        var outcome = await service.TryResolveAsync(settling, settling.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);
        await db.SaveChangesAsync(Ct);

        Assert.Equal(loserSettles ? FieldBattleOutcome.ArmyDestroyed : FieldBattleOutcome.Fought, outcome);

        using var verify = CreateContext();
        Assert.False(await verify.Armies.AnyAsync(a => a.Id == loser.Id, Ct));
        Assert.Empty(await verify.Set<ArmyUnitStackEntity>().Where(s => s.ArmyId == loser.Id).ToListAsync(Ct));
        var survivor = await verify.Armies.Include(a => a.Stacks).SingleAsync(a => a.Id == winner.Id, Ct);
        Assert.True(survivor.Stacks.Sum(s => s.Count) > 0);

        // The battle is still reported to both sides.
        var report = Assert.Single(await verify.FieldBattleReports.ToListAsync(Ct));
        Assert.Equal((int)(loserSettles ? FieldBattleWinner.SideB : FieldBattleWinner.SideA), report.Winner);
    }

    /// <summary>
    /// The wiped-out army stays tracked (as deleted) until the next save, and a candidate query in the same context still returns it with
    /// its old units. Neither the winner settled again (same meeting, same claim id: it used to throw on the tracked claim) nor a third
    /// army crossing its path later may fight it again.
    /// </summary>
    [Fact]
    public async Task An_army_wiped_out_in_a_field_battle_is_not_fought_again_before_the_next_save()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var settlementC = AddSettlement(db, worldId, islandId, AddUser(db), 0, -20);
        var winner = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var loser = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 1));
        // Crosses the loser's route at (-1,0) an hour after the battle at (0,0); the loser would still be there had it lived.
        var third = MakeInTransitArmy(
            settlementC, [(-1, -2), (-1, -1), (-1, 0), (-1, 1)], [0, 1, 3, 4], T0, (UnitType.Axeman, 10));
        db.AddArmyRows(winner, loser, third);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var now = T0 + TimeSpan.FromHours(3.5);
        var loadedWinner = (await LoadAsync(db, winner.Id, Ct))!;
        var loadedThird = (await LoadAsync(db, third.Id, Ct))!;
        Assert.Equal(FieldBattleOutcome.Fought, await service.TryResolveAsync(loadedWinner, loadedWinner.ToDomain(), now, Ct));

        Assert.Equal(FieldBattleOutcome.None, await service.TryResolveAsync(loadedWinner, loadedWinner.ToDomain(), now, Ct));
        Assert.Equal(FieldBattleOutcome.None, await service.TryResolveAsync(loadedThird, loadedThird.ToDomain(), now, Ct));
        await db.SaveChangesAsync(Ct);

        using var verify = CreateContext();
        Assert.Single(await verify.FieldBattleReports.ToListAsync(Ct));
        Assert.False(await verify.Armies.AnyAsync(a => a.Id == loser.Id, Ct));
    }

    /// <summary>Two hostile armies crossing at (0,0) during [2h, 3h); the weak one is protected until <paramref name="immuneUntilHours"/> (or not at all).</summary>
    private async Task<bool> ResolveCrossingAsync(double? immuneUntilHours)
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        armyB.FieldBattleImmuneUntil = immuneUntilHours is { } h ? T0 + TimeSpan.FromHours(h) : null;
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loaded = (await LoadAsync(db, armyA.Id, Ct))!;
        var resolved = await service.TryResolveAsync(loaded, loaded.ToDomain(), T0 + TimeSpan.FromHours(3), Ct) != FieldBattleOutcome.None;
        await db.SaveChangesAsync(Ct);
        Assert.Equal(resolved ? 1 : 0, db.FieldBattleReports.Count());
        return resolved;
    }

    [Fact]
    public async Task A_fleeing_army_cannot_be_fought_while_it_is_protected()
    {
        Assert.False(await ResolveCrossingAsync(immuneUntilHours: 6));
    }

    [Fact]
    public async Task A_fleeing_army_can_be_fought_once_its_protection_ends_while_the_armies_still_share_the_hex()
    {
        Assert.True(await ResolveCrossingAsync(immuneUntilHours: 2.5));
    }

    [Fact]
    public async Task An_army_with_no_protection_is_fought_at_once()
    {
        Assert.True(await ResolveCrossingAsync(immuneUntilHours: null));
    }

    [Fact]
    public async Task The_force_retreated_loser_keeps_the_provisions_it_carried_at_the_battle()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        armyB.Provisions = 1000;
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loadedA = (await LoadAsync(db, armyA.Id, Ct))!;
        Assert.Equal(FieldBattleOutcome.Fought, await service.TryResolveAsync(loadedA, loadedA.ToDomain(), T0 + TimeSpan.FromHours(3), Ct));
        await db.SaveChangesAsync(Ct);

        var loser = (await LoadAsync(db, armyB.Id, Ct))!.ToDomain();
        var battleAt = ((ArmyLocation.InTransit)loser.Location).Movement.DepartedAt;
        var burnedBefore = 5 * UnitCatalogue.Get(UnitType.Spearman).UpkeepPerHour * (battleAt - T0).TotalHours;
        Assert.True(battleAt > T0);
        Assert.Equal(1000 - burnedBefore, loser.ProvisionsAt(battleAt), 6);
    }

    [Theory]
    [InlineData(1.0, 1000.0)] // provisions already burned to zero at the battle: the whole refill must still arrive
    [InlineData(200.0, 30.0)] // a small refill that leaves room: provisions after = provisions at the battle + the refill
    public async Task The_winners_provisions_right_after_a_field_battle_are_those_at_the_battle_plus_the_refill_never_above_capacity(
        double provisions, double loserFood)
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var settlementA = AddSettlement(db, worldId, islandId, AddUser(db), -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, AddUser(db), 20, 0);
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        armyA.Provisions = provisions;
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        armyB.LootFood = loserFood;
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loadedA = (await LoadAsync(db, armyA.Id, Ct))!;
        var before = loadedA.ToDomain();
        var now = T0 + TimeSpan.FromHours(3);
        Assert.Equal(FieldBattleOutcome.Fought, await service.TryResolveAsync(loadedA, before, now, Ct));
        await db.SaveChangesAsync(Ct);

        // Both armies cross hex (0,0) two hours in: that is the battle instant.
        var battleAt = T0 + TimeSpan.FromHours(2);
        var winner = (await LoadAsync(db, armyA.Id, Ct))!.ToDomain();
        var capacity = winner.TotalFoodCarryCapacity;
        var expected = Math.Min(capacity, before.ProvisionsAt(battleAt) + loserFood);

        Assert.Equal(expected, winner.ProvisionsAt(battleAt), 6);
        Assert.True(winner.ProvisionsAt(battleAt) <= capacity + 1e-9);
    }

    [Fact]
    public async Task An_exact_tie_leaves_both_sides_with_survivors_and_no_loot_changes_hands()
    {
        using var db = CreateContext();
        var worldId = AddWorld(db);
        var islandId = AddIsland(db, worldId);
        var userA = AddUser(db);
        var userB = AddUser(db);
        var settlementA = AddSettlement(db, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(db, worldId, islandId, userB, 20, 0);

        // Identical stacks -> identical Attack power -> a tie.
        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        db.AddArmyRows(armyA, armyB);
        await db.SaveChangesAsync(Ct);

        var service = new FieldBattleService(db, NullLogger<FieldBattleService>.Instance);
        var loadedA = (await LoadAsync(db, armyA.Id, Ct))!;
        var resolved = await service.TryResolveAsync(loadedA, loadedA.ToDomain(), T0 + TimeSpan.FromHours(3), Ct);
        Assert.Equal(FieldBattleOutcome.Fought, resolved);
        await db.SaveChangesAsync(Ct);

        var report = Assert.Single(db.FieldBattleReports);
        Assert.Equal(0.0, report.LootWood + report.LootStone + report.LootFood + report.LootIron);

        var afterA = (await LoadAsync(db, armyA.Id, Ct))!.ToDomain();
        var afterB = (await LoadAsync(db, armyB.Id, Ct))!.ToDomain();
        Assert.IsType<ArmyLocation.InTransit>(afterA.Location);
        Assert.IsType<ArmyLocation.InTransit>(afterB.Location);
        Assert.True(((ArmyLocation.InTransit)afterA.Location).Movement.IsReturning);
        Assert.True(((ArmyLocation.InTransit)afterB.Location).Movement.IsReturning);
        // Raid-capped 50% loss on a tie, floor-rounded: 10 -> at least 5 survivors, some losses.
        Assert.True(afterA.Stacks.Sum(s => s.Count) is > 0 and < 10);
        Assert.True(afterB.Stacks.Sum(s => s.Count) is > 0 and < 10);
    }

    [Fact]
    public async Task Concurrent_resolution_of_the_same_meeting_happens_exactly_once()
    {
        // Two independent WorldDbContext instances (the shape two concurrent
        // requests would use) racing to resolve the very same interception —
        // the deterministic claim id must let only one of them win.
        using var setupDb = CreateContext();
        var worldId = AddWorld(setupDb);
        var islandId = AddIsland(setupDb, worldId);
        var userA = AddUser(setupDb);
        var userB = AddUser(setupDb);
        var settlementA = AddSettlement(setupDb, worldId, islandId, userA, -20, 0);
        var settlementB = AddSettlement(setupDb, worldId, islandId, userB, 20, 0);

        var armyA = MakeInTransitArmy(
            settlementA, [(-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Axeman, 10));
        var armyB = MakeInTransitArmy(
            settlementB, [(2, 0), (1, 0), (0, 0), (-1, 0), (-2, 0)], [0, 1, 2, 3, 4], T0, (UnitType.Spearman, 5));
        setupDb.AddArmyRows(armyA, armyB);
        await setupDb.SaveChangesAsync(Ct);

        using var db1 = CreateContext();
        using var db2 = CreateContext();
        var service1 = new FieldBattleService(db1, NullLogger<FieldBattleService>.Instance);
        var service2 = new FieldBattleService(db2, NullLogger<FieldBattleService>.Instance);

        var loaded1 = (await LoadAsync(db1, armyA.Id, Ct))!;
        var loaded2 = (await LoadAsync(db2, armyA.Id, Ct))!;
        var now = T0 + TimeSpan.FromHours(3);

        // db1 claims first (its own dedicated SaveChangesAsync inside TryClaimAsync
        // commits immediately, before db2 gets a chance to insert the same row).
        var result1 = await service1.TryResolveAsync(loaded1, loaded1.ToDomain(), now, Ct);
        var result2 = await service2.TryResolveAsync(loaded2, loaded2.ToDomain(), now, Ct);

        Assert.Equal(FieldBattleOutcome.Fought, result1);
        Assert.Equal(FieldBattleOutcome.None, result2);

        await db1.SaveChangesAsync(Ct);

        using var verify = CreateContext();
        Assert.Equal(1, await verify.FieldBattleReports.CountAsync(Ct));
        Assert.Equal(1, await verify.FieldBattleClaims.CountAsync(Ct));
    }

}
