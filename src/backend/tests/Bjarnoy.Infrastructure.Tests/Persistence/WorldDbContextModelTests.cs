using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Persistence;

/// <summary>The world context maps world tables only, so it can later point at a database that has no accounts.</summary>
public sealed class WorldDbContextModelTests
{
    private static readonly string[] AccountTables =
    [
        "users", "refresh_tokens", "user_external_logins", "external_login_states", "external_login_codes",
        "user_recovery_codes", "two_factor_challenges", "two_factor_failures", "api_keys", "api_key_requests",
        "api_key_accounts", "api_key_anonymous_accounts", "user_activity", "user_activity_sessions", "reports",
        "roles", "groups", "group_members", "role_assignments",
    ];

    private static WorldDbContext CreateWorld() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql("Host=localhost;Database=model-only").Options);

    private static GameDbContext CreateGame() =>
        new(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql("Host=localhost;Database=model-only").Options);

    [Fact]
    public void World_model_has_no_user_entity_and_no_account_table()
    {
        using var db = CreateWorld();
        var entityTypes = db.Model.GetEntityTypes().ToList();

        Assert.DoesNotContain(entityTypes, e => e.ClrType == typeof(UserEntity));
        var tables = entityTypes.Select(e => e.GetTableName()).ToList();
        Assert.All(AccountTables, account => Assert.DoesNotContain(account, tables));
    }

    [Fact]
    public void World_model_has_no_foreign_key_to_an_account_entity()
    {
        using var db = CreateWorld();
        var accountClr = CreateGame().Model.GetEntityTypes()
            .Where(e => AccountTables.Contains(e.GetTableName()))
            .Select(e => e.ClrType)
            .ToHashSet();

        Assert.DoesNotContain(
            db.Model.GetEntityTypes().SelectMany(e => e.GetForeignKeys()),
            fk => accountClr.Contains(fk.PrincipalEntityType.ClrType));
    }

    [Fact]
    public void Every_world_table_of_the_game_model_is_in_the_world_model()
    {
        using var world = CreateWorld();
        using var game = CreateGame();
        var worldTables = world.Model.GetEntityTypes().Select(e => e.GetTableName()).ToHashSet();
        var gameTables = game.Model.GetEntityTypes().Select(e => e.GetTableName()).ToHashSet();

        var missing = gameTables.Except(worldTables).Except(AccountTables).Except(["DataProtectionKeys"]).ToList();
        Assert.Empty(missing);
    }

    [Fact]
    public void World_model_keeps_the_user_foreign_key_columns_without_the_constraint()
    {
        using var db = CreateWorld();
        var settlement = db.Model.FindEntityType(typeof(SettlementEntity))!;

        Assert.NotNull(settlement.FindProperty(nameof(SettlementEntity.UserId)));
        Assert.DoesNotContain(settlement.GetForeignKeys(), fk => fk.Properties.Any(p => p.Name == nameof(SettlementEntity.UserId)));
    }
}
