using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;

namespace Bjarnoy.Infrastructure.Persistence;

public static class DatabaseServiceCollectionExtensions
{
    /// <summary>Name of the connection string Aspire wires up for the database.</summary>
    public const string ConnectionName = "gamedb";

    /// <summary>
    /// Registers <see cref="GameDbContext"/> and <see cref="WorldDbContext"/> against PostgreSQL, along with the migrator and the
    /// <see cref="ConcurrentWriteExecutor"/> that endpoints wrap writes in.
    /// </summary>
    /// <remarks>
    /// The migrations live in their own assembly, referenced by name so the API
    /// does not have to reference it.
    /// </remarks>
    public static IServiceCollection AddGameDatabase(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<DatabaseOptions>()
            .Bind(configuration.GetSection(DatabaseOptions.SectionName))
            .ValidateOnStart();

        var options = configuration.GetSection(DatabaseOptions.SectionName).Get<DatabaseOptions>()
            ?? new DatabaseOptions();
        var connectionString = ResolveConnectionString(configuration, options);
        ValidateConnectionString(connectionString);

        // The push channel's bus (docs/tech/backend.md, "Push stream"); a host that registered its own keeps it. The in-process bus is
        // the node's local fan-out in both modes; with Push:Bus=PgNotify the events reach it through the database (NOTIFY/LISTEN)
        // and it leaves counting events_published to the publishing side.
        var push = configuration.GetSection(PushBusOptions.SectionName).Get<PushBusOptions>() ?? new PushBusOptions();
        services.AddOptions<PushBusOptions>().Bind(configuration.GetSection(PushBusOptions.SectionName));
        services.TryAddSingleton<DueNudges>();
        services.TryAddSingleton(provider => new InProcessEventBus(
            provider.GetService<TimeProvider>() ?? TimeProvider.System,
            provider.GetRequiredService<DueNudges>(),
            countPublished: push.Bus == PushBusMode.InProcess));
        if (push.Bus == PushBusMode.PgNotify)
        {
            services.TryAddSingleton<IPushDatabases>(new SinglePushDatabase(connectionString));
            services.TryAddSingleton(provider => new PushBusState(provider.GetService<TimeProvider>() ?? TimeProvider.System));
            services.TryAddSingleton<PgNotifySender>();
            services.TryAddSingleton<IEventBus, PgNotifyEventBus>();
            services.AddHostedService(provider => provider.GetRequiredService<PgNotifySender>());
            services.AddSingleton<PgNotifyListener>();
            services.AddHostedService(provider => provider.GetRequiredService<PgNotifyListener>());
        }
        else
        {
            services.TryAddSingleton<IEventBus>(provider => provider.GetRequiredService<InProcessEventBus>());
        }

        services.TryAddSingleton<PushOutboxInterceptor>();

        services.AddDbContext<GameDbContext>((provider, builder) =>
            builder
                .AddInterceptors(provider.GetRequiredService<PushOutboxInterceptor>())
                .UseNpgsql(connectionString, npgsql =>
                    npgsql.MigrationsAssembly(MigrationAssemblies.PostgreSql)));

        // Same database as GameDbContext for now: the world tables are read and written through this context,
        // the schema (migrations) stays with GameDbContext.
        services.AddDbContext<WorldDbContext>((provider, builder) =>
            builder
                .AddInterceptors(provider.GetRequiredService<PushOutboxInterceptor>())
                .UseNpgsql(connectionString));

        services.AddScoped<DatabaseMigrator>();
        services.AddScoped<ConcurrentWriteExecutor>();
        services.AddSingleton<SettlementWriteGate>();

        return services;
    }

    /// <summary>Picks the connection string.</summary>
    /// <remarks>
    /// <c>ConnectionStrings:gamedb</c> wins over
    /// <c>Database:ConnectionString</c>. That order matters: the named
    /// connection string is what an orchestrator actually wired up for this
    /// process (Aspire injects it from <c>WithReference(gamedb)</c>, a
    /// deployment from its own secret store), whereas
    /// <c>Database:ConnectionString</c> is a static convenience for running the
    /// API on its own. The other way round, a value baked into appsettings
    /// would silently outrank the live one.
    /// </remarks>
    private static string ResolveConnectionString(IConfiguration configuration, DatabaseOptions options)
    {
        var fromConnectionStrings = configuration.GetConnectionString(ConnectionName);
        if (!string.IsNullOrWhiteSpace(fromConnectionStrings))
        {
            return fromConnectionStrings;
        }

        if (!string.IsNullOrWhiteSpace(options.ConnectionString))
        {
            return options.ConnectionString;
        }

        throw new InvalidOperationException(
            $"No database connection string. Set ConnectionStrings:{ConnectionName} " +
            $"or {DatabaseOptions.SectionName}:ConnectionString.");
    }

    /// <summary>
    /// Checks that the connection string parses, so a malformed one is
    /// reported here, naming the setting, rather than surfacing later as a
    /// driver error from deep inside the migrator.
    /// </summary>
    private static void ValidateConnectionString(string connectionString)
    {
        try
        {
            _ = new NpgsqlConnectionStringBuilder(connectionString);
        }
        catch (Exception ex) when (ex is ArgumentException or FormatException)
        {
            // Deliberately does not include the connection string itself, which
            // routinely carries a password.
            throw new InvalidOperationException(
                "The database connection string is not a valid PostgreSQL connection string. "
                + $"Check whichever of ConnectionStrings:{ConnectionName} or "
                + $"{DatabaseOptions.SectionName}:ConnectionString is in effect.",
                ex);
        }
    }
}

/// <summary>
/// Assembly name of the migrations project. Referenced by name rather than by
/// type so the API does not have to reference it.
/// </summary>
public static class MigrationAssemblies
{
    public const string PostgreSql = "Bjarnoy.Migrations.PostgreSql";
}
