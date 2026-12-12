using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Testcontainers.PostgreSql;

namespace Bjarnoy.TestSupport;

/// <summary>
/// The PostgreSQL server a test assembly runs against: one container per assembly, one database per test class.
/// </summary>
/// <remarks>
/// <para>
/// Register it once per test project with
/// <c>[assembly: AssemblyFixture(typeof(PostgresTestServer))]</c> and take it as a constructor parameter.
/// </para>
/// <para>
/// Applying the ~40 migrations costs seconds, so it happens once: on start the server migrates a database named
/// <see cref="TemplateDatabase"/>, and every <see cref="CreateDatabaseAsync"/> is a
/// <c>CREATE DATABASE ... TEMPLATE</c> copy of it, which is a file copy of an already migrated schema.
/// </para>
/// <para>
/// There is no fallback: when the container cannot start (no Docker daemon, no image) the fixture throws and every test
/// that needs it fails.
/// </para>
/// </remarks>
public sealed class PostgresTestServer : IAsyncLifetime
{
    public const string TemplateDatabase = "bjarnoy_template";

    private static PostgresTestServer? _current;

    private PostgreSqlContainer? _container;
    private string _adminConnectionString = string.Empty;

    /// <summary>
    /// The server of the running test assembly, for the places that cannot take the fixture as a constructor parameter
    /// (field initialisers, factories).
    /// </summary>
    public static PostgresTestServer Current =>
        _current ?? throw new InvalidOperationException(
            "The PostgreSQL test server is not running. Register it with "
            + "[assembly: AssemblyFixture(typeof(PostgresTestServer))].");

    private PostgreSqlContainer Container =>
        _container ?? throw new InvalidOperationException("The PostgreSQL test server has not been started.");

    public async ValueTask InitializeAsync()
    {
        // Durability is irrelevant for databases that die with the container, and fsync dominates a test's write cost.
        // No custom wait strategy: Testcontainers.PostgreSql's default runs pg_isready over TCP (--host localhost). The image
        // entrypoint first runs a temporary server that listens on the unix socket only, then restarts; a plain pg_isready
        // succeeds against that one and the first connection is cut off.
        // max_connections: every database has pooled connections of its own, and many classes run in parallel.
        _container = new PostgreSqlBuilder("postgres:18-alpine")
            .WithCommand("-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "max_connections=2000")
            .Build();

        await _container.StartAsync();

        _adminConnectionString = Container.GetConnectionString();

        await ExecuteAdminAsync($"CREATE DATABASE \"{TemplateDatabase}\"");

        var options = new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(ConnectionStringFor(TemplateDatabase), npgsql =>
                npgsql.MigrationsAssembly(MigrationAssemblies.PostgreSql))
            .Options;

        await using (var context = new GameDbContext(options))
        {
            await context.Database.MigrateAsync();
        }

        // A template cannot be copied while anything is connected to it.
        NpgsqlConnection.ClearAllPools();

        // The assembly fixture starts first and stays the current server; a server a test starts on its own leaves it alone.
        _current ??= this;
    }

    /// <summary>A new database holding the migrated schema, and no rows. Returns its connection string.</summary>
    public async Task<string> CreateDatabaseAsync()
    {
        var name = NewName();
        await ExecuteAdminAsync($"CREATE DATABASE \"{name}\" TEMPLATE \"{TemplateDatabase}\"");
        return ConnectionStringFor(name);
    }

    /// <summary>Synchronous <see cref="CreateDatabaseAsync"/>, for constructors.</summary>
    public string CreateDatabase()
    {
        var name = NewName();
        ExecuteAdmin($"CREATE DATABASE \"{name}\" TEMPLATE \"{TemplateDatabase}\"");
        return ConnectionStringFor(name);
    }

    /// <summary>
    /// A new database with no schema at all, for tests of the migrations themselves. Returns its connection string.
    /// </summary>
    public async Task<string> CreateEmptyDatabaseAsync()
    {
        var name = NewName();
        await ExecuteAdminAsync($"CREATE DATABASE \"{name}\"");
        return ConnectionStringFor(name);
    }

    /// <summary>Synchronous <see cref="CreateEmptyDatabaseAsync"/>, for field initialisers.</summary>
    public string CreateEmptyDatabase()
    {
        var name = NewName();
        ExecuteAdmin($"CREATE DATABASE \"{name}\"");
        return ConnectionStringFor(name);
    }

    /// <summary>Drops a database made by one of the create methods, closing whatever is still connected to it.</summary>
    public async Task DropDatabaseAsync(string connectionString)
    {
        var name = DatabaseName(connectionString);
        using (var connection = new NpgsqlConnection(connectionString))
        {
            NpgsqlConnection.ClearPool(connection);
        }

        await ExecuteAdminAsync($"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
    }

    /// <summary>Synchronous <see cref="DropDatabaseAsync"/>, for <see cref="IDisposable.Dispose"/>.</summary>
    public void DropDatabase(string connectionString)
    {
        var name = DatabaseName(connectionString);
        using (var connection = new NpgsqlConnection(connectionString))
        {
            NpgsqlConnection.ClearPool(connection);
        }

        ExecuteAdmin($"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
    }

    public async ValueTask DisposeAsync()
    {
        if (ReferenceEquals(_current, this))
        {
            _current = null;
        }

        NpgsqlConnection.ClearAllPools();

        if (_container is not null)
        {
            await _container.DisposeAsync();
        }

        GC.SuppressFinalize(this);
    }

    private static string NewName() => $"t_{Guid.NewGuid():N}";

    private static string DatabaseName(string connectionString) =>
        new NpgsqlConnectionStringBuilder(connectionString).Database
        ?? throw new ArgumentException("The connection string names no database.", nameof(connectionString));

    private string ConnectionStringFor(string database) =>
        new NpgsqlConnectionStringBuilder(_adminConnectionString) { Database = database }.ConnectionString;

    private async Task ExecuteAdminAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(_adminConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    private void ExecuteAdmin(string sql)
    {
        using var connection = new NpgsqlConnection(_adminConnectionString);
        connection.Open();
        using var command = new NpgsqlCommand(sql, connection);
        command.ExecuteNonQuery();
    }
}

/// <summary>Seeds the account rows that world tests need (settlements, guild members, ... point at a user by foreign key).</summary>
public static class WorldTestSeeding
{
    /// <summary>
    /// Saves <paramref name="users"/> through the account context on the same database as <paramref name="world"/>, right away:
    /// the world context cannot hold <see cref="UserEntity"/> rows.
    /// </summary>
    public static void AddUsers(this WorldDbContext world, params UserEntity[] users)
    {
        ArgumentNullException.ThrowIfNull(world);

        using var account = new GameDbContext(
            new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(world.Database.GetConnectionString()).Options);
        account.Users.AddRange(users);
        account.SaveChanges();
    }

    /// <summary>A world context on the database <paramref name="account"/> points at (reads and writes the same tables).</summary>
    public static WorldDbContext AsWorld(this GameDbContext account)
    {
        ArgumentNullException.ThrowIfNull(account);

        return new WorldDbContext(
            new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(account.Database.GetConnectionString()).Options);
    }
}
