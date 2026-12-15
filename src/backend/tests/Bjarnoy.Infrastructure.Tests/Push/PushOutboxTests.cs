using System.Data.Common;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;

namespace Bjarnoy.Infrastructure.Tests.Push;

/// <summary>
/// The outbox publishes only what a successful save (and, inside a unit of work, a successful commit) made true.
/// </summary>
public sealed class PushOutboxTests : IDisposable
{
    private static readonly Guid World = Guid.CreateVersion7();

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly RecordingEventBus _bus = new();
    private readonly WorldDbContext _db;
    private readonly GameDbContext _account;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public PushOutboxTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        _db = new WorldDbContext(new DbContextOptionsBuilder<WorldDbContext>()
            .UseNpgsql(_connectionString)
            .AddInterceptors(new PushOutboxInterceptor(_bus))
            .Options);
        _account = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(_connectionString)
            .AddInterceptors(new PushOutboxInterceptor(_bus))
            .Options);
    }

    public void Dispose()
    {
        _db.Dispose();
        _account.Dispose();
        _postgres.DropDatabase(_connectionString);
        GC.SuppressFinalize(this);
    }

    private static WorldEntity NewWorld(string name) => new() { Name = name, MaxPlayers = 10, CreatedAt = DateTimeOffset.UnixEpoch };

    private ConcurrentWriteExecutor Executor() => new(_db, _account, NullLogger<ConcurrentWriteExecutor>.Instance);

    [Fact]
    public async Task Events_are_published_after_a_successful_save_and_not_before()
    {
        _db.Worlds.Add(NewWorld("a"));
        _db.Outbox.Add(World, "mine", PushKind.Settlement);
        Assert.Empty(_bus.Published);

        await _db.SaveChangesAsync(Ct);

        Assert.Equal(new PushEvent(World, "mine", PushKind.Settlement), Assert.Single(_bus.Published));
    }

    [Fact]
    public async Task The_same_event_added_twice_is_published_once()
    {
        _db.Worlds.Add(NewWorld("a"));
        _db.Outbox.Add(World, "mine", PushKind.Settlement);
        _db.Outbox.Add(World, "mine", PushKind.Settlement);

        await _db.SaveChangesAsync(Ct);

        Assert.Single(_bus.Published);
    }

    [Fact]
    public async Task A_failed_save_publishes_nothing_but_keeps_the_events_for_the_save_that_follows()
    {
        _db.Worlds.Add(NewWorld("taken"));
        await _db.SaveChangesAsync(Ct);
        _bus.Clear();

        _db.Worlds.Add(NewWorld("taken"));
        _db.Outbox.Add(World, "mine", PushKind.Settlement);
        await Assert.ThrowsAsync<DbUpdateException>(() => _db.SaveChangesAsync(Ct));
        Assert.Empty(_bus.Published);

        // The caller caught the failure and saves again (as FieldBattleService.TryClaimAsync does): the change it
        // announced is saved now, so the event goes out with this save.
        _db.ChangeTracker.Clear();
        _db.Worlds.Add(NewWorld("fresh"));
        await _db.SaveChangesAsync(Ct);

        Assert.Equal(new PushEvent(World, "mine", PushKind.Settlement), Assert.Single(_bus.Published));
    }

    [Fact]
    public async Task An_after_commit_action_that_throws_does_not_drop_the_events_of_the_committed_changes()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor().ExecuteAsync(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                await _db.SaveChangesAsync(ct);
                _db.OnCommitted(() => throw new InvalidOperationException("cache invalidation failed"));
                return 0;
            },
            Ct));

        Assert.Equal(PushKind.Armies, Assert.Single(_bus.Published).Kind);
    }

    [Fact]
    public async Task Inside_a_unit_of_work_events_wait_for_the_commit()
    {
        var publishedAtSave = -1;

        await Executor().ExecuteAsync(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                await _db.SaveChangesAsync(ct);
                publishedAtSave = _bus.Published.Count;
                return 0;
            },
            Ct);

        Assert.Equal(0, publishedAtSave);
        Assert.Equal(PushKind.Armies, Assert.Single(_bus.Published).Kind);
    }

    [Fact]
    public async Task The_account_context_has_its_own_outbox_that_waits_for_its_commit_and_is_dropped_on_rollback()
    {
        var publishedAtSave = -1;
        await Executor().ExecuteAsync(
            async ct =>
            {
                _account.Users.Add(new UserEntity { UserName = "u-a", NormalizedUserName = "U-A", PasswordHash = "h" });
                _account.Outbox.Add(World, "mine", PushKind.Renown);
                await _account.SaveChangesAsync(ct);
                publishedAtSave = _bus.Published.Count;
                return 0;
            },
            Ct);

        Assert.Equal(0, publishedAtSave);
        Assert.Equal(PushKind.Renown, Assert.Single(_bus.Published).Kind);
        _bus.Clear();

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor().ExecuteAsync<int>(
            async ct =>
            {
                _account.Users.Add(new UserEntity { UserName = "u-b", NormalizedUserName = "U-B", PasswordHash = "h" });
                _account.Outbox.Add(World, "mine", PushKind.Renown);
                await _account.SaveChangesAsync(ct);
                throw new InvalidOperationException("after the save");
            },
            Ct));

        Assert.Empty(_bus.Published);
    }

    /// <summary>Calls <paramref name="onCommitting"/> right before the account context's transaction commits.</summary>
    private sealed class CommitProbe(Action onCommitting) : DbTransactionInterceptor
    {
        public override InterceptionResult TransactionCommitting(
            DbTransaction transaction, TransactionEventData eventData, InterceptionResult result)
        {
            onCommitting();
            return result;
        }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(
            DbTransaction transaction, TransactionEventData eventData, InterceptionResult result,
            CancellationToken cancellationToken = default)
        {
            onCommitting();
            return ValueTask.FromResult(result);
        }
    }

    private ConcurrentWriteExecutor ExecutorWithAccountProbe(Action onAccountCommitting, out GameDbContext account)
    {
        account = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(_connectionString)
            .AddInterceptors(new PushOutboxInterceptor(_bus), new CommitProbe(onAccountCommitting))
            .Options);
        return new ConcurrentWriteExecutor(_db, account, NullLogger<ConcurrentWriteExecutor>.Instance);
    }

    private static UserEntity NewUser(string name) =>
        new() { UserName = name, NormalizedUserName = name.ToUpperInvariant(), PasswordHash = "h" };

    [Fact]
    public async Task A_world_event_waits_for_the_account_commit_of_the_same_unit_of_work()
    {
        var publishedAtAccountCommit = -1;
        var executor = ExecutorWithAccountProbe(() => publishedAtAccountCommit = _bus.Published.Count, out var account);
        using var _ = account;

        await executor.ExecuteAsync(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                await _db.SaveChangesAsync(ct);
                account.Users.Add(NewUser("u-a"));
                account.Outbox.Add(World, "mine", PushKind.Renown);
                await account.SaveChangesAsync(ct);
                return 0;
            },
            Ct);

        Assert.Equal(0, publishedAtAccountCommit);
        Assert.Equal([PushKind.Armies, PushKind.Renown], _bus.Published.Select(e => e.Kind));
    }

    [Fact]
    public async Task A_world_event_is_dropped_when_the_account_write_fails_before_any_commit()
    {
        var executor = ExecutorWithAccountProbe(() => { }, out var account);
        using var _ = account;
        account.Users.Add(NewUser("taken"));
        await account.SaveChangesAsync(Ct);
        account.ChangeTracker.Clear();
        _bus.Clear();

        await Assert.ThrowsAsync<DbUpdateException>(() => executor.ExecuteAsync<int>(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                await _db.SaveChangesAsync(ct);
                account.Users.Add(NewUser("taken"));
                account.Outbox.Add(World, "mine", PushKind.Renown);
                await account.SaveChangesAsync(ct);
                return 0;
            },
            Ct));

        Assert.Empty(_bus.Published);
    }

    [Fact]
    public async Task A_failing_account_commit_still_publishes_the_committed_world_events_but_not_the_account_ones()
    {
        var afterCommitRan = false;
        var executor = ExecutorWithAccountProbe(
            () => throw new InvalidOperationException("account commit failed"), out var account);
        using var _ = account;

        await Assert.ThrowsAsync<InvalidOperationException>(() => executor.ExecuteAsync(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                _db.OnCommitted(() => afterCommitRan = true);
                await _db.SaveChangesAsync(ct);
                account.Users.Add(NewUser("u-a"));
                account.Outbox.Add(World, "mine", PushKind.Renown);
                await account.SaveChangesAsync(ct);
                return 0;
            },
            Ct));

        Assert.Equal(PushKind.Armies, Assert.Single(_bus.Published).Kind);
        Assert.True(afterCommitRan);
        Assert.True(await _db.Worlds.AnyAsync(w => w.Name == "a", Ct));
    }

    [Fact]
    public async Task A_unit_of_work_that_throws_publishes_nothing()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor().ExecuteAsync<int>(
            async ct =>
            {
                _db.Worlds.Add(NewWorld("a"));
                _db.Outbox.Add(World, "mine", PushKind.Armies);
                await _db.SaveChangesAsync(ct);
                throw new InvalidOperationException("after the save");
            },
            Ct));

        Assert.Empty(_bus.Published);
    }

    [Fact]
    public async Task A_new_report_reaches_the_players_it_belongs_to_without_the_writer_asking()
    {
        var report = new CampReportEntity
        {
            WorldId = World,
            OwnerId = "mine",
            OccurredAt = DateTimeOffset.UnixEpoch,
        };
        _db.Worlds.Add(new WorldEntity { Id = World, Name = "w", MaxPlayers = 1, CreatedAt = DateTimeOffset.UnixEpoch });
        _db.CampReports.Add(report);

        await _db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.Reports, _bus.KindsFor(World, "mine"));
    }

    private async Task<SettlementEntity> SeedSettlementAsync()
    {
        var world = new WorldEntity { Id = World, Name = "w", MaxPlayers = 10, CreatedAt = DateTimeOffset.UnixEpoch };
        var island = new IslandEntity { WorldId = World, Name = "Island", CentreQ = 0, CentreR = 0 };
        var settlement = new SettlementEntity
        {
            WorldId = World, IslandId = island.Id, Name = "Bjornstad", OwnerName = "Ulf", OwnerId = "mine",
            UserId = SystemUserIds.Abandoned, FoundedAt = DateTimeOffset.UnixEpoch,
        };
        _db.Worlds.Add(world);
        _db.Islands.Add(island);
        _db.Settlements.Add(settlement);
        await _db.SaveChangesAsync(Ct);
        _bus.Clear();
        return settlement;
    }

    [Fact]
    public async Task A_new_settlement_is_announced_to_its_island_and_its_owner()
    {
        _ = await SeedSettlementAsync();
        _db.Settlements.Add(new SettlementEntity
        {
            WorldId = World, IslandId = _db.Islands.Single().Id, Name = "Nyborg", OwnerName = "Bera", OwnerId = "other", CentreQ = 10,
            UserId = SystemUserIds.Abandoned, FoundedAt = DateTimeOffset.UnixEpoch,
        });

        await _db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.WorldSettlements, _bus.IslandBroadcastsIn(World, _db.Islands.Single().Id));
        Assert.Contains(PushKind.Settlement, _bus.KindsFor(World, "other"));
    }

    [Fact]
    public async Task Renaming_or_handing_over_a_settlement_is_announced_to_its_island_but_a_stock_update_is_not()
    {
        var settlement = await SeedSettlementAsync();

        settlement.StockWood += 50;
        await _db.SaveChangesAsync(Ct);
        Assert.DoesNotContain(PushKind.WorldSettlements, _bus.IslandBroadcastsIn(World, settlement.IslandId));

        settlement.Name = "Nyborg";
        await _db.SaveChangesAsync(Ct);
        Assert.Contains(PushKind.WorldSettlements, _bus.IslandBroadcastsIn(World, settlement.IslandId));
        Assert.Contains(PushKind.Settlement, _bus.KindsFor(World, "mine"));
    }

    [Fact]
    public async Task A_new_building_is_announced_to_the_subscribers_of_its_island_and_to_its_owner()
    {
        var settlement = await SeedSettlementAsync();

        _db.PlacedBuildings.Add(new PlacedBuildingEntity
        {
            SettlementId = settlement.Id, IslandId = settlement.IslandId, Type = Bjarnoy.Domain.Buildings.BuildingType.Palisade, Level = 1, Q = 1, R = 1,
        });
        await _db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.WorldSettlements, _bus.IslandBroadcastsIn(World, settlement.IslandId));
        Assert.DoesNotContain(PushKind.WorldSettlements, _bus.BroadcastsIn(World));
        Assert.Contains(PushKind.WorldSettlements, _bus.KindsFor(World, "mine"));
    }

    [Fact]
    public async Task A_claim_coverage_change_is_announced_once_to_its_island_and_an_unrelated_save_is_not()
    {
        var settlement = await SeedSettlementAsync();

        settlement.StockWood += 50;
        await _db.SaveChangesAsync(Ct);
        Assert.DoesNotContain(PushKind.Claims, _bus.IslandBroadcastsIn(World, settlement.IslandId));

        _db.RealmClaimCoverage.AddRange(
            new RealmClaimCoverageEntity { WorldId = World, IslandId = settlement.IslandId, PlayerKey = "owner:mine", Q = 1, R = 1, Since = DateTimeOffset.UnixEpoch, Held = true },
            new RealmClaimCoverageEntity { WorldId = World, IslandId = settlement.IslandId, PlayerKey = "owner:mine", Q = 2, R = 1, Since = DateTimeOffset.UnixEpoch, Held = true });
        await _db.SaveChangesAsync(Ct);

        Assert.Equal(1, _bus.IslandBroadcastsIn(World, settlement.IslandId).Count(k => k == PushKind.Claims));
        Assert.DoesNotContain(PushKind.Claims, _bus.BroadcastsIn(World));
    }

    [Fact]
    public async Task A_camp_state_upsert_announces_camps_to_its_island_only_and_a_camp_state_without_an_island_is_refused()
    {
        var settlement = await SeedSettlementAsync();
        var island = await _db.Islands.SingleAsync(Ct);
        island.Camps = [new CampRecord(10, 0, CampFamilies.Wolfden, 1, 0)];
        await _db.SaveChangesAsync(Ct);
        WorldIslandCaches.Invalidate(World);
        _bus.Clear();

        var state = CampState.Pristine(new Camp(new HexCoord(10, 0), CampFamilies.Wolfden, 1, TileOrientation.NE), DateTimeOffset.UnixEpoch);
        await new CampService(_db).UpsertStateAsync(World, new HexCoord(10, 0), state, Ct);
        await _db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.Camps, _bus.IslandBroadcastsIn(World, settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _bus.BroadcastsIn(World));

        // A row written around CampService has no island to announce to: a bug, not a world-wide fallback.
        _db.CampStates.Add(CampStateEntity.FromDomain(World, new HexCoord(11, 0), state));
        await Assert.ThrowsAsync<InvalidOperationException>(() => _db.SaveChangesAsync(Ct));
    }

    [Fact]
    public async Task A_tower_is_announced_as_camps_to_its_island_only()
    {
        var settlement = await SeedSettlementAsync();

        _db.PlacedBuildings.Add(new PlacedBuildingEntity
        {
            SettlementId = settlement.Id, IslandId = settlement.IslandId, Type = Bjarnoy.Domain.Buildings.BuildingType.Tower, Level = 1, Q = 1, R = 1,
        });
        await _db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.Camps, _bus.IslandBroadcastsIn(World, settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _bus.BroadcastsIn(World));
    }

    [Fact]
    public async Task An_island_broadcast_queued_twice_for_one_island_is_published_once_and_two_islands_stay_apart()
    {
        var one = Guid.CreateVersion7();
        var two = Guid.CreateVersion7();
        _db.Worlds.Add(NewWorld("a"));
        _db.Outbox.AddIslandBroadcast(World, one, PushKind.WorldSettlements);
        _db.Outbox.AddIslandBroadcast(World, one, PushKind.WorldSettlements);
        _db.Outbox.AddIslandBroadcast(World, two, PushKind.WorldSettlements);

        await _db.SaveChangesAsync(Ct);

        Assert.Equal(new[] { one, two }.Order(), _bus.Published.Select(e => e.IslandId!.Value).Order());
    }
}
