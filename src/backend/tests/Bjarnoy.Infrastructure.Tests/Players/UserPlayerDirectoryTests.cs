using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.TestSupport;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Bjarnoy.Infrastructure.Tests.Players;

/// <summary><see cref="UserPlayerDirectory"/>: the batch lookup world code uses instead of navigating to accounts.</summary>
public sealed class UserPlayerDirectoryTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly GameDbContext _db;
    private readonly UserPlayerDirectory _directory;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public UserPlayerDirectoryTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        _db = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
        _directory = new UserPlayerDirectory(_db);
    }

    public void Dispose()
    {
        _db.Dispose();
        _postgres.DropDatabase(_connectionString);
        GC.SuppressFinalize(this);
    }

    private async Task<UserEntity> SeedAsync(
        string name, string? displayName = null, bool premium = false, DateTimeOffset? premiumUntil = null, UserStatus status = UserStatus.Active)
    {
        var user = new UserEntity
        {
            UserName = name,
            NormalizedUserName = name.ToUpperInvariant(),
            DisplayName = displayName,
            PasswordHash = string.Empty,
            CreatedAt = DateTimeOffset.UnixEpoch,
            RenownSettledAt = DateTimeOffset.UnixEpoch,
            IsPremium = premium,
            PremiumUntil = premiumUntil,
            Status = status,
        };
        _db.Users.Add(user);
        await _db.SaveChangesAsync(Ct);
        return user;
    }

    [Fact]
    public async Task GetAsync_returns_the_requested_players_and_leaves_missing_ids_out()
    {
        var anna = await SeedAsync("anna", "Anna the Red");
        var bo = await SeedAsync("bo");
        var missing = Guid.NewGuid();

        var found = await _directory.GetAsync([anna.Id, bo.Id, missing, anna.Id], Ct);

        Assert.Equal(2, found.Count);
        Assert.Equal("Anna the Red", found[anna.Id].Name);
        Assert.Equal("anna", found[anna.Id].UserName);
        Assert.Equal("bo", found[bo.Id].Name);
        Assert.False(found.ContainsKey(missing));
    }

    [Fact]
    public async Task GetAsync_with_no_ids_is_empty()
    {
        Assert.Empty(await _directory.GetAsync([], Ct));
    }

    [Fact]
    public async Task System_accounts_carry_the_system_flag_and_exactly_the_system_ids_do()
    {
        var player = await SeedAsync("cara");

        var found = await _directory.GetAsync([.. SystemUserIds.All, player.Id], Ct);

        Assert.All(SystemUserIds.All, id => Assert.True(found[id].IsSystem));
        Assert.False(found[player.Id].IsSystem);
        var systemInDb = await _db.Users.Where(u => u.IsSystem).Select(u => u.Id).ToListAsync(Ct);
        Assert.Equal([.. SystemUserIds.All.Order()], [.. systemInDb.Order()]);
    }

    [Fact]
    public async Task FindAsync_returns_null_for_an_unknown_id()
    {
        var user = await SeedAsync("dan");

        Assert.Equal(user.Id, (await _directory.FindAsync(user.Id, Ct))!.UserId);
        Assert.Null(await _directory.FindAsync(Guid.NewGuid(), Ct));
    }

    [Fact]
    public async Task AllExistAsync_needs_every_distinct_id_to_be_an_account()
    {
        var a = await SeedAsync("eva");
        var b = await SeedAsync("finn");

        Assert.True(await _directory.AllExistAsync([a.Id, b.Id, a.Id], Ct));
        Assert.False(await _directory.AllExistAsync([a.Id, Guid.NewGuid()], Ct));
        Assert.True(await _directory.AllExistAsync([], Ct));
    }

    [Fact]
    public async Task IsPremiumAt_follows_the_account_rule()
    {
        var permanent = await SeedAsync("gus", premium: true);
        var active = await SeedAsync("hal", premiumUntil: Now.AddDays(1));
        var expired = await SeedAsync("ida", premiumUntil: Now.AddDays(-1));
        var none = await SeedAsync("jon");

        var found = await _directory.GetAsync([permanent.Id, active.Id, expired.Id, none.Id], Ct);

        Assert.True(found[permanent.Id].IsPremiumAt(Now));
        Assert.True(found[active.Id].IsPremiumAt(Now));
        Assert.False(found[expired.Id].IsPremiumAt(Now));
        Assert.False(found[none.Id].IsPremiumAt(Now));
        Assert.Equal(permanent.IsPremiumAt(Now), found[permanent.Id].IsPremiumAt(Now));
    }

    [Fact]
    public async Task AddPremiumDaysAsync_starts_from_now_when_there_is_no_premium_and_and_saves_it()
    {
        var user = await SeedAsync("kim");

        await _directory.AddPremiumDaysAsync(user.Id, 14, Now, Ct);

        _db.ChangeTracker.Clear();
        Assert.Equal(Now.AddDays(14), (await _db.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id, Ct)).PremiumUntil);
    }

    [Fact]
    public async Task AddPremiumDaysAsync_stacks_on_an_unexpired_grant_and_restarts_from_now_after_expiry()
    {
        var running = await SeedAsync("lea", premiumUntil: Now.AddDays(3));
        var lapsed = await SeedAsync("max", premiumUntil: Now.AddDays(-3));

        await _directory.AddPremiumDaysAsync(running.Id, 14, Now, Ct);
        await _directory.AddPremiumDaysAsync(lapsed.Id, 14, Now, Ct);

        _db.ChangeTracker.Clear();
        var users = await _db.Users.AsNoTracking().Where(u => u.Id == running.Id || u.Id == lapsed.Id).ToDictionaryAsync(u => u.Id, Ct);
        Assert.Equal(Now.AddDays(17), users[running.Id].PremiumUntil);
        Assert.Equal(Now.AddDays(14), users[lapsed.Id].PremiumUntil);
    }

    [Fact]
    public async Task AddPremiumDaysAsync_is_visible_to_another_context_without_the_caller_saving()
    {
        var user = await SeedAsync("nia");

        await _directory.AddPremiumDaysAsync(user.Id, 14, Now, Ct);

        await using var other = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
        Assert.Equal(Now.AddDays(14), (await other.Users.AsNoTracking().SingleAsync(u => u.Id == user.Id, Ct)).PremiumUntil);
    }

    [Fact]
    public async Task AddPremiumDaysAsync_for_an_unknown_account_changes_nothing()
    {
        await _directory.AddPremiumDaysAsync(Guid.CreateVersion7(), 14, Now, Ct);

        Assert.False(_db.ChangeTracker.HasChanges());
    }

    [Fact]
    public async Task Carries_the_account_status()
    {
        var banned = await SeedAsync("ole", status: UserStatus.Banned);
        var active = await SeedAsync("pia");

        var found = await _directory.GetAsync([banned.Id, active.Id], Ct);

        Assert.Equal(UserStatus.Banned, found[banned.Id].Status);
        Assert.Equal(UserStatus.Active, found[active.Id].Status);
    }

    [Fact]
    public async Task Reads_each_account_once_per_request_misses_included()
    {
        var a = await SeedAsync("quin");
        var b = await SeedAsync("rua");
        var missing = Guid.NewGuid();
        var (db, reads) = CountingContext();
        await using var _ = db;
        var directory = new UserPlayerDirectory(db);

        await directory.FindAsync(a.Id, Ct);
        await directory.FindAsync(a.Id, Ct);
        await directory.FindAsync(missing, Ct);
        Assert.Null(await directory.FindAsync(missing, Ct));
        Assert.Equal(2, reads.Count);

        // Only the id not read yet goes to the database.
        var found = await directory.GetAsync([a.Id, b.Id, missing], Ct);
        Assert.Equal(3, reads.Count);
        Assert.Equal([a.Id, b.Id], found.Keys.Order());
        Assert.True(await directory.AllExistAsync([a.Id, b.Id], Ct));
        Assert.False(await directory.AllExistAsync([a.Id, missing], Ct));
        Assert.Equal(3, reads.Count);
    }

    [Fact]
    public async Task Reads_again_after_a_rerun_clears_the_tracking()
    {
        var user = await SeedAsync("sif");
        Assert.False((await _directory.FindAsync(user.Id, Ct))!.IsPremiumAt(Now));

        await using (var other = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options))
        {
            await other.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(u => u.SetProperty(x => x.IsPremium, true), Ct);
        }

        _db.ClearTracking();

        Assert.True((await _directory.FindAsync(user.Id, Ct))!.IsPremiumAt(Now));
    }

    [Fact]
    public async Task AddPremiumDaysAsync_shows_in_the_next_read_of_the_same_request()
    {
        var user = await SeedAsync("tor");
        Assert.False((await _directory.FindAsync(user.Id, Ct))!.IsPremiumAt(Now));

        await _directory.AddPremiumDaysAsync(user.Id, 14, Now, Ct);

        Assert.Equal(Now.AddDays(14), (await _directory.FindAsync(user.Id, Ct))!.PremiumUntil);
    }

    private (GameDbContext Db, List<string> UserReads) CountingContext()
    {
        var reads = new List<string>();
        var db = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(_connectionString)
            .AddInterceptors(new UserReadCounter(reads))
            .Options);
        return (db, reads);
    }

    /// <summary>Records every query that reads the <c>users</c> table.</summary>
    private sealed class UserReadCounter(List<string> reads) : DbCommandInterceptor
    {
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM users", StringComparison.Ordinal))
            {
                reads.Add(command.CommandText);
            }

            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
