using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using static Bjarnoy.Api.IntegrationTests.RawSeeder;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The <c>PlayerRenownPerWorld</c> data migration: the renown an account carried on its <c>users</c> row is copied into one
/// <c>player_renown</c> row per world the player owns a settlement in, and the account columns are gone afterwards.
/// </summary>
public sealed class RenownMigrationTests(PostgresTestServer postgres)
{
    /// <summary>The last migration before <c>PlayerRenownPerWorld</c>.</summary>
    private const string PostgreSqlBefore = "20261213153929_ClaimCoverageHeld";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly PostgresTestServer _postgres = postgres;

    [Fact]
    public async Task PostgreSql_copies_account_renown_into_a_row_per_world_the_player_owns_a_settlement_in()
    {
        var connectionString = await _postgres.CreateEmptyDatabaseAsync();
        var options = new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(connectionString, o => o.MigrationsAssembly(MigrationAssemblies.PostgreSql))
            .Options;

        var settledAt = new DateTimeOffset(2026, 3, 1, 10, 0, 0, TimeSpan.Zero);
        var (anna, bjorn, cora) = (Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7());
        var (w1, w2) = (Guid.CreateVersion7(), Guid.CreateVersion7());

        try
        {
            await using (var context = new GameDbContext(options))
            {
                var migrator = context.GetInfrastructure().GetRequiredService<IMigrator>();
                await migrator.MigrateAsync(PostgreSqlBefore, Ct);

                var db = new RawSeeder(context);
                foreach (var (id, name, renown) in new[] { (anna, "anna", 42.5), (bjorn, "bjorn", 7.0), (cora, "cora", 99.0) })
                {
                    await db.InsertAsync(
                        "users",
                        ("Id", Id(id)), ("UserName", Str(name)), ("NormalizedUserName", Str(name.ToUpperInvariant())),
                        ("CreatedAt", Ts(settledAt)), ("RenownTotal", renown.ToString(System.Globalization.CultureInfo.InvariantCulture)),
                        ("RenownSettledAt", Ts(settledAt)));
                }

                await db.InsertAsync("worlds", ("Id", Id(w1)), ("Name", Str("w1")));
                await db.InsertAsync("worlds", ("Id", Id(w2)), ("Name", Str("w2")));

                var (i1, i2) = (Guid.CreateVersion7(), Guid.CreateVersion7());
                await db.InsertAsync("islands", ("Id", Id(i1)), ("WorldId", Id(w1)));
                await db.InsertAsync("islands", ("Id", Id(i2)), ("WorldId", Id(w2)));

                // anna owns two settlements in w1 and one in w2, bjorn one in w1, cora none.
                await db.InsertAsync("settlements", ("Id", Id(Guid.CreateVersion7())), ("WorldId", Id(w1)), ("IslandId", Id(i1)), ("UserId", Id(anna)), ("Name", Str("a1")), ("CentreQ", "10"));
                await db.InsertAsync("settlements", ("Id", Id(Guid.CreateVersion7())), ("WorldId", Id(w1)), ("IslandId", Id(i1)), ("UserId", Id(anna)), ("Name", Str("a2")), ("CentreQ", "20"));
                await db.InsertAsync("settlements", ("Id", Id(Guid.CreateVersion7())), ("WorldId", Id(w2)), ("IslandId", Id(i2)), ("UserId", Id(anna)), ("Name", Str("a3")), ("CentreQ", "30"));
                await db.InsertAsync("settlements", ("Id", Id(Guid.CreateVersion7())), ("WorldId", Id(w1)), ("IslandId", Id(i1)), ("UserId", Id(bjorn)), ("Name", Str("b1")), ("CentreQ", "40"));

                // A system account (the abandoned-settlements owner) owns settlements too, but gets no row.
                await db.InsertAsync("settlements", ("Id", Id(Guid.CreateVersion7())), ("WorldId", Id(w1)), ("IslandId", Id(i1)), ("UserId", Id(Bjarnoy.Infrastructure.Entities.SystemUserIds.Abandoned)), ("Name", Str("ruin")), ("CentreQ", "50"));

                await migrator.MigrateAsync(null, Ct);
            }

            await using var after = new GameDbContext(options);
            var rows = await after.PlayerRenown.AsNoTracking().ToListAsync(Ct);

            Assert.Equal(3, rows.Count);
            Assert.All(rows, r => Assert.Equal(settledAt, r.SettledAt));
            Assert.Equal(42.5, rows.Single(r => r.UserId == anna && r.WorldId == w1).Total);
            Assert.Equal(42.5, rows.Single(r => r.UserId == anna && r.WorldId == w2).Total);
            Assert.Equal(7.0, rows.Single(r => r.UserId == bjorn && r.WorldId == w1).Total);
            Assert.DoesNotContain(rows, r => r.UserId == cora);
            Assert.DoesNotContain(rows, r => r.UserId == Bjarnoy.Infrastructure.Entities.SystemUserIds.Abandoned);
        }
        finally
        {
            await _postgres.DropDatabaseAsync(connectionString);
        }
    }
}
