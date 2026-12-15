using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Combat;

/// <summary>The location rule over real rows: who holds a hex, and which side of a fight counts as holding it.</summary>
public sealed class WorldTerritoryTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly DateTimeOffset Now = DateTimeOffset.UnixEpoch;

    public WorldTerritoryTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        using var setup = CreateContext();
    }

    public void Dispose() => _postgres.DropDatabase(_connectionString);

    private WorldDbContext CreateContext() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);

    private sealed record Scene(WorldDbContext Db, Guid WorldId, Guid IslandId);

    private Scene NewScene()
    {
        var db = CreateContext();
        var world = new WorldEntity { Name = "Test", MaxPlayers = 100 }.WithTerrain();
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Index = 0, Name = "I", CentreQ = 0, CentreR = 0, StartPositions = [new HexPoint(0, 0)] }.WithLand();
        db.Islands.Add(island);
        return new Scene(db, world.Id, island.Id);
    }

    private static Guid AddUser(WorldDbContext db)
    {
        var user = new UserEntity { UserName = $"u-{Guid.NewGuid()}", NormalizedUserName = $"U-{Guid.NewGuid()}", PasswordHash = "h" };
        db.AddUsers(user);
        return user.Id;
    }

    private static SettlementEntity AddSettlement(Scene scene, Guid userId, Guid id, HexCoord centre, params (BuildingType Type, HexCoord At, int Level)[] extra)
    {
        var entity = new SettlementEntity
        {
            Id = id,
            WorldId = scene.WorldId,
            IslandId = scene.IslandId,
            Name = "S",
            OwnerName = "O",
            OwnerId = userId.ToString(),
            UserId = userId,
            CentreQ = centre.Q,
            CentreR = centre.R,
        };
        entity.Buildings.Add(new PlacedBuildingEntity { SettlementId = id, Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = 3 });
        foreach (var (type, at, level) in extra)
        {
            entity.Buildings.Add(new PlacedBuildingEntity { SettlementId = id, Q = at.Q, R = at.R, Type = type, Level = level });
        }

        scene.Db.Settlements.Add(entity);
        return entity;
    }

    private static readonly Guid OldId = new("00000000-0000-7000-8000-000000000001");
    private static readonly Guid NewId = new("00000000-0000-7000-8000-000000000002");

    private static (Guid User, string Owner) Who(SettlementEntity s) => (s.UserId, s.OwnerId);

    [Fact]
    public async Task The_defender_inside_its_own_realm_holds_the_hex_with_its_towers_bonus()
    {
        var s = NewScene();
        var attacker = AddSettlement(s, AddUser(s.Db), NewId, new HexCoord(40, 0));
        var defender = AddSettlement(s, AddUser(s.Db), OldId, new HexCoord(0, 0), (BuildingType.Tower, new HexCoord(1, 0), 4));
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(0, 0)], Ct);
        var (au, ao) = Who(attacker);
        var (du, dobj) = Who(defender);

        var ground = territory.GroundAt(new HexCoord(0, 0), au, ao, du, dobj);

        Assert.Equal(new FightGround(FightHolder.Defender, BuildingCatalogue.TowerDefenseBonusPercent(4)), ground);
    }

    [Fact]
    public async Task A_target_inside_an_older_realm_of_the_attacker_makes_the_attacker_the_holder()
    {
        var s = NewScene();
        var attackerUser = AddUser(s.Db);
        var defenderUser = AddUser(s.Db);
        var attacker = AddSettlement(s, attackerUser, OldId, new HexCoord(0, 0));
        var defender = AddSettlement(s, defenderUser, NewId, new HexCoord(1, 0));
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(1, 0)], Ct);

        var ground = territory.GroundAt(new HexCoord(1, 0), attackerUser, attacker.OwnerId, defenderUser, defender.OwnerId);

        Assert.Equal(FightHolder.Attacker, ground.Holder);
    }

    [Fact]
    public async Task The_realm_that_covered_the_hex_first_holds_it_even_when_the_other_settlement_is_older()
    {
        var s = NewScene();
        var attackerUser = AddUser(s.Db);
        var defenderUser = AddUser(s.Db);
        var attacker = AddSettlement(s, attackerUser, OldId, new HexCoord(0, 0));
        var defender = AddSettlement(s, defenderUser, NewId, new HexCoord(1, 0));
        // The defender's realm has covered its whole disc since an hour before the attacker's claim reached it (the attacker has no rows).
        var island = defender.IslandId;
        s.Db.RealmClaimCoverage.AddRange(new HexCoord(1, 0).WithinRadius(3).Select(h => new RealmClaimCoverageEntity
        {
            WorldId = s.WorldId, IslandId = island, PlayerKey = PlayerRealms.PlayerKey(defender.UserId, defender.OwnerId),
            Q = h.Q, R = h.R, Since = Now.AddHours(-1),
        }));
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(1, 0)], Ct);

        var ground = territory.GroundAt(new HexCoord(1, 0), attackerUser, attacker.OwnerId, defenderUser, defender.OwnerId);

        Assert.Equal(FightHolder.Defender, ground.Holder);
    }

    [Fact]
    public async Task A_third_partys_older_realm_over_the_hex_means_neither_side_holds_it()
    {
        var s = NewScene();
        var thirdUser = AddUser(s.Db);
        var attackerUser = AddUser(s.Db);
        var defenderUser = AddUser(s.Db);
        AddSettlement(s, thirdUser, OldId, new HexCoord(0, 0));
        var attacker = AddSettlement(s, attackerUser, new Guid("00000000-0000-7000-8000-000000000003"), new HexCoord(60, 0));
        var defender = AddSettlement(s, defenderUser, NewId, new HexCoord(1, 0));
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(1, 0)], Ct);

        var ground = territory.GroundAt(new HexCoord(1, 0), attackerUser, attacker.OwnerId, defenderUser, defender.OwnerId);

        Assert.Equal(new FightGround(FightHolder.Neither, 0), ground);
    }

    [Fact]
    public async Task A_guildmates_older_realm_counts_as_the_sides_own_territory_but_a_peace_partners_does_not()
    {
        var s = NewScene();
        var mate = AddUser(s.Db);
        var partner = AddUser(s.Db);
        var defenderUser = AddUser(s.Db);
        var attackerUser = AddUser(s.Db);
        AddSettlement(s, mate, OldId, new HexCoord(0, 0));
        // The partner's settlement is older than every settlement of the defender's realm (a tie goes to the older realm).
        AddSettlement(s, partner, new Guid("00000000-0000-7000-8000-000000000000"), new HexCoord(30, 0));
        var defender = AddSettlement(s, defenderUser, NewId, new HexCoord(1, 0));
        var defenderAtPartner = AddSettlement(s, defenderUser, new Guid("00000000-0000-7000-8000-000000000004"), new HexCoord(31, 0));
        var attacker = AddSettlement(s, attackerUser, new Guid("00000000-0000-7000-8000-000000000005"), new HexCoord(90, 0));

        var defenderGuild = new GuildEntity { WorldId = s.WorldId, Name = "D", Tag = "DDD" };
        defenderGuild.Memberships.Add(new GuildMembershipEntity { UserId = defenderUser });
        defenderGuild.Memberships.Add(new GuildMembershipEntity { UserId = mate });
        var partnerGuild = new GuildEntity { WorldId = s.WorldId, Name = "P", Tag = "PPP" };
        partnerGuild.Memberships.Add(new GuildMembershipEntity { UserId = partner });
        s.Db.Guilds.AddRange(defenderGuild, partnerGuild);
        s.Db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
        {
            ProposerGuildId = defenderGuild.Id, TargetGuildId = partnerGuild.Id, ProposedByUserId = defenderUser,
            Status = Bjarnoy.Domain.Guilds.PeaceTreatyStatus.Active,
        });
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(1, 0), new HexCoord(30, 0)], Ct);

        Assert.Equal(
            FightHolder.Defender,
            territory.GroundAt(new HexCoord(1, 0), attackerUser, attacker.OwnerId, defenderUser, defender.OwnerId).Holder);
        Assert.Equal(
            FightHolder.Neither,
            territory.GroundAt(new HexCoord(30, 0), attackerUser, attacker.OwnerId, defenderUser, defenderAtPartner.OwnerId).Holder);
    }

    [Fact]
    public async Task A_hex_no_realm_covers_has_no_holder_whatever_else_stands_in_the_world()
    {
        var s = NewScene();
        var attacker = AddSettlement(s, AddUser(s.Db), NewId, new HexCoord(40, 0));
        var defender = AddSettlement(s, AddUser(s.Db), OldId, new HexCoord(0, 0));
        await s.Db.SaveChangesAsync(Ct);

        var territory = await WorldTerritory.LoadAsync(s.Db, s.WorldId, GiantIndex.Empty, Now, [new HexCoord(20, 0)], Ct);
        var (au, ao) = Who(attacker);
        var (du, dobj) = Who(defender);

        Assert.Null(territory.HolderAt(new HexCoord(20, 0)));
        Assert.Equal(new FightGround(FightHolder.Neither, 0), territory.GroundAt(new HexCoord(20, 0), au, ao, du, dobj));
    }
}
