using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// How the connection string is resolved from configuration.
/// </summary>
/// <remarks>
/// The named connection string an orchestrator injects has to beat the one baked into appsettings: under Aspire the
/// AppHost injects <c>ConnectionStrings:gamedb</c> while appsettings.Development.json carries a local default.
/// </remarks>
public class DatabaseConfigurationTests
{
    private const string PostgresConnectionString =
        "Host=localhost;Port=5432;Database=gamedb;Username=postgres;Password=secret";

    private const string AppSettingsConnectionString =
        "Host=appsettings;Port=5432;Database=gamedb;Username=postgres;Password=postgres";

    private static ServiceProvider Build(Dictionary<string, string?> settings)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddGameDatabase(configuration);
        return services.BuildServiceProvider();
    }

    private static (string Provider, string ConnectionString) ResolvedBy(ServiceProvider provider)
    {
        using var scope = provider.CreateScope();
        var database = scope.ServiceProvider.GetRequiredService<GameDbContext>().Database;
        return (database.ProviderName!, database.GetConnectionString()!);
    }

    [Fact]
    public void The_orchestrators_connection_string_wins_over_the_one_baked_into_appsettings()
    {
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = AppSettingsConnectionString,
            [$"ConnectionStrings:{DatabaseServiceCollectionExtensions.ConnectionName}"] =
                PostgresConnectionString,
        });

        var (providerName, connectionString) = ResolvedBy(provider);

        Assert.Equal("Npgsql.EntityFrameworkCore.PostgreSQL", providerName);
        Assert.Contains("Host=localhost", connectionString, StringComparison.Ordinal);
        Assert.DoesNotContain("appsettings", connectionString, StringComparison.Ordinal);
    }

    [Fact]
    public void The_appsettings_connection_string_is_used_when_nothing_was_injected()
    {
        // Standalone `dotnet run`: no orchestrator, so the local convenience
        // setting is still what configures the database.
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = PostgresConnectionString,
        });

        var (providerName, connectionString) = ResolvedBy(provider);

        Assert.Equal("Npgsql.EntityFrameworkCore.PostgreSQL", providerName);
        Assert.Contains("Host=localhost", connectionString, StringComparison.Ordinal);
    }

    [Fact]
    public void Without_a_connection_string_the_failure_says_which_settings_to_set()
    {
        var ex = Assert.Throws<InvalidOperationException>(() => Build([]));

        Assert.Contains("ConnectionStrings:gamedb", ex.Message, StringComparison.Ordinal);
        Assert.Contains("Database:ConnectionString", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void A_malformed_connection_string_fails_with_a_message_naming_the_settings()
    {
        var ex = Assert.Throws<InvalidOperationException>(() => Build(new Dictionary<string, string?>
        {
            [$"ConnectionStrings:{DatabaseServiceCollectionExtensions.ConnectionName}"] = "Host=localhost;Port=notaport",
        }));

        Assert.Contains("ConnectionStrings:gamedb", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void The_failure_message_never_repeats_the_connection_string()
    {
        var ex = Assert.Throws<InvalidOperationException>(() => Build(new Dictionary<string, string?>
        {
            [$"ConnectionStrings:{DatabaseServiceCollectionExtensions.ConnectionName}"] =
                "Host=localhost;Username=postgres;Password=hunter2;Timeout=notanumber",
        }));

        // Connection strings carry passwords; a startup error routinely ends up
        // in a log aggregator.
        Assert.DoesNotContain("hunter2", ex.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("hunter2", ex.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void A_connection_string_without_a_pool_size_gets_one_well_below_postgres_max_connections()
    {
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = PostgresConnectionString,
        });

        var (_, connectionString) = ResolvedBy(provider);

        Assert.Equal(
            DatabaseServiceCollectionExtensions.DefaultMaxPoolSize,
            new Npgsql.NpgsqlConnectionStringBuilder(connectionString).MaxPoolSize);
    }

    [Theory]
    [InlineData("Maximum Pool Size=80")]
    [InlineData("maximum pool size=80")]
    [InlineData("MaxPoolSize=80")]
    public void A_pool_size_set_in_the_connection_string_is_kept(string poolSetting)
    {
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = $"{PostgresConnectionString};{poolSetting}",
        });

        var (_, connectionString) = ResolvedBy(provider);

        Assert.Equal(80, new Npgsql.NpgsqlConnectionStringBuilder(connectionString).MaxPoolSize);
    }

    [Fact]
    public void A_connection_string_without_auto_prepare_gets_it_turned_on()
    {
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = PostgresConnectionString,
        });

        var (_, connectionString) = ResolvedBy(provider);

        Assert.Equal(
            DatabaseServiceCollectionExtensions.DefaultMaxAutoPrepare,
            new Npgsql.NpgsqlConnectionStringBuilder(connectionString).MaxAutoPrepare);
    }

    [Theory]
    [InlineData("Max Auto Prepare=0", 0)]
    [InlineData("max auto prepare=50", 50)]
    [InlineData("MaxAutoPrepare=50", 50)]
    public void An_auto_prepare_setting_in_the_connection_string_is_kept(string setting, int expected)
    {
        using var provider = Build(new Dictionary<string, string?>
        {
            ["Database:ConnectionString"] = $"{PostgresConnectionString};{setting}",
        });

        var (_, connectionString) = ResolvedBy(provider);

        Assert.Equal(expected, new Npgsql.NpgsqlConnectionStringBuilder(connectionString).MaxAutoPrepare);
    }
}
