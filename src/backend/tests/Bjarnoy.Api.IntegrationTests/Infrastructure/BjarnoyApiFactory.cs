using System.Globalization;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Hosting;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Hosts the real application over a real database.
/// </summary>
/// <remarks>
/// <para>
/// Nothing is substituted: the endpoints, the EF model, the migrations and the
/// SQL the provider emits are all exercised. That is the point — the legacy
/// suite replaced every repository with an in-memory fake, so it never ran a
/// query, while still paying for a migration run.
/// </para>
/// <para>
/// Each factory owns its own database, so test classes are independent and can
/// run in parallel. The legacy suite shared one database and migrated it in
/// <c>[OneTimeSetUp]</c>, which made it order-dependent.
/// </para>
/// </remarks>
public sealed class BjarnoyApiFactory : WebApplicationFactory<Program>
{
    private readonly string _connectionString;
    private readonly bool _ownsDatabase;

    /// <summary>Set by <see cref="WithBuild"/>; null means an unstamped build.</summary>
    private BuildInfoOptions? _build;

    /// <summary>Set by <see cref="WithBuildId"/>; a web root of its own holding <c>build-id.txt</c>.</summary>
    private string? _buildIdWebRoot;

    /// <summary>Set by <see cref="WithDiagnostics"/>; null leaves it to the build.</summary>
    private DiagnosticsOptions? _diagnostics;

    private BjarnoyApiFactory(string connectionString, bool ownsDatabase)
    {
        _connectionString = connectionString;
        _ownsDatabase = ownsDatabase;
    }

    /// <summary>
    /// A factory backed by a database of its own: a copy of the migrated template on the assembly's
    /// <see cref="PostgresTestServer"/>, dropped again when the factory is disposed.
    /// </summary>
    public static BjarnoyApiFactory Create() =>
        new(PostgresTestServer.Current.CreateDatabase(), ownsDatabase: true);

    /// <summary>
    /// A factory backed by a database with no schema at all, for the tests of the migrations themselves. Dropped again
    /// when the factory is disposed.
    /// </summary>
    public static BjarnoyApiFactory CreateUnmigrated() =>
        new(PostgresTestServer.Current.CreateEmptyDatabase(), ownsDatabase: true);

    /// <summary>A factory against a database somebody else owns; it is left alone on disposal.</summary>
    public static BjarnoyApiFactory PostgreSql(string connectionString) =>
        new(connectionString, ownsDatabase: false);

    /// <summary>The connection string of this factory's database.</summary>
    public string ConnectionString => _connectionString;

    /// <summary>
    /// The clock the application sees. Tests advance it to ask what the world
    /// looks like later, rather than waiting.
    /// </summary>
    public TestTimeProvider Time { get; } =
        new(new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero));

    /// <summary>Directory used as the application's web root during tests.</summary>
    public static string TestWebRootPath { get; } =
        Path.Combine(AppContext.BaseDirectory, "TestWebRoot");

    /// <summary>The marker in the stub <c>index.html</c>, asserted by the fallback tests.</summary>
    public const string SpaStubMarker = "bjarnoy-spa-stub";

    /// <summary>Fixed test signing key — long enough for HS256's minimum key size.</summary>
    public const string TestSigningKey = "integration-test-signing-key-do-not-use-in-production-0123456789";

    /// <summary>Applies migrations, exactly as a deployment's migrator step would.</summary>
    public async Task MigrateAsync(CancellationToken cancellationToken = default)
    {
        await using var scope = Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<DatabaseMigrator>()
            .MigrateAsync(cancellationToken);
    }

    /// <summary>
    /// Stamps this host with the build information <c>deploy/Dockerfile</c>'s
    /// build args would supply, for the <c>/api/v1/info</c> tests.
    /// </summary>
    public BjarnoyApiFactory WithBuild(
        string version, string commit, string branch, string builtAt,
        string runtimeCommit = BuildInfoOptions.Unknown)
    {
        _build = new BuildInfoOptions
        {
            Version = version,
            Commit = commit,
            Branch = branch,
            BuiltAt = builtAt,
            RuntimeCommit = runtimeCommit,
        };

        return this;
    }

    /// <summary>
    /// Serves a web root that holds a <c>build-id.txt</c> with this content,
    /// as the Docker image does after the frontend build.
    /// </summary>
    public BjarnoyApiFactory WithBuildId(string content)
    {
        _buildIdWebRoot = Path.Combine(Path.GetTempPath(), $"bjarnoy-webroot-{Guid.CreateVersion7():N}");
        Directory.CreateDirectory(_buildIdWebRoot);
        File.Copy(Path.Combine(TestWebRootPath, "index.html"), Path.Combine(_buildIdWebRoot, "index.html"));
        File.WriteAllText(Path.Combine(_buildIdWebRoot, "build-id.txt"), content);

        return this;
    }

    /// <summary>
    /// Overrides what the build's branch would otherwise decide about the
    /// diagnostic surfaces — the per-deployment escape hatch, as an env var
    /// would supply it.
    /// </summary>
    public BjarnoyApiFactory WithDiagnostics(
        bool? publicBuildInfo = null, bool? exposeApiReference = null)
    {
        _diagnostics = new DiagnosticsOptions
        {
            PublicBuildInfo = publicBuildInfo,
            ExposeApiReference = exposeApiReference,
        };

        return this;
    }

    /// <summary>The worlds the database holds, in creation order.</summary>
    public async Task<IReadOnlyList<WorldEntity>> GetWorldsAsync(
        CancellationToken cancellationToken = default)
    {
        await using var scope = Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<WorldService>()
            .GetWorldsAsync(cancellationToken);
    }

    /// <summary>
    /// Creates a world directly through <see cref="WorldService"/> rather than
    /// over HTTP. World creation now requires an admin session
    /// (<c>POST /api/v1/admin/worlds</c> — <c>POST /api/v1/worlds</c> was
    /// removed, see WorldEndpoints), and most tests only need <em>a</em> world
    /// to exist as setup for whatever they actually mean to exercise; minting
    /// and promoting an admin account in every one of them would be pure
    /// boilerplate for no more coverage, since this calls the exact same
    /// <see cref="WorldService.CreateWorldAsync"/> the admin endpoint itself
    /// calls. Tests of the admin creation endpoint's own HTTP behaviour
    /// (validation, the 409 on a duplicate name, the 401/403 matrix) still go
    /// through <c>POST /api/v1/admin/worlds</c> directly — see
    /// AdminGodModeEndpointsTests.
    /// </summary>
    public async Task<WorldEntity> CreateWorldAsync(
        string name,
        int? seed = null,
        int radius = 60,
        int maxPlayers = 500,
        CancellationToken cancellationToken = default)
    {
        var options = TestWorlds.For(seed ?? Random.Shared.Next(), radius);
        options.Validate();

        await using var scope = Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<WorldService>()
            .CreateWorldAsync(name, options, maxPlayers, autoSeed: seed is null, cancellationToken);
    }

    public async Task<MigrationStatus> GetMigrationStatusAsync(CancellationToken cancellationToken = default)
    {
        await using var scope = Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<DatabaseMigrator>()
            .GetStatusAsync(cancellationToken);
    }

    /// <summary>
    /// Dormant unless a test arms it: provokes a lost write race on one settlement (see
    /// <see cref="SettlementRaceInterceptor"/>), for the background jobs that run outside any request.
    /// </summary>
    public SettlementRaceInterceptor Race { get; } = new();

    /// <summary>Dormant unless a test arms it: holds the push stream's seen-islands check (see <see cref="SeenIslandsReadGate"/>).</summary>
    public SeenIslandsReadGate SeenIslandsReads { get; } = new();

    /// <summary>
    /// Runs the due schedulers' hosted loops (<c>DueSchedulers:Enabled</c>) instead of leaving them to the test. Set before the host
    /// starts (before the first <c>CreateClient</c> or <c>Services</c>).
    /// </summary>
    public bool DueSchedulersEnabled { get; set; }

    /// <summary>
    /// The bus the application runs: <see cref="PushBusMode.InProcess"/> (synchronous delivery, what nearly every test wants) unless
    /// a test asks for <see cref="PushBusMode.PgNotify"/>. Set before the host starts.
    /// </summary>
    public PushBusMode PushBus { get; set; } = PushBusMode.InProcess;

    /// <summary>The push events the application published, see <see cref="RecordingEventBus"/>.</summary>
    public RecordingEventBus Events => Services.GetRequiredService<RecordingEventBus>();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);

        builder.UseEnvironment(Environments.Production);

        builder.UseSetting($"{DatabaseOptions.SectionName}:ConnectionString", _connectionString);
        builder.UseSetting($"{DatabaseOptions.SectionName}:MigrateOnStartup", "false");

        // Camp aggression is driven by hand in the tests that cover it (CampAggressionService.ProcessWorldAsync);
        // the hosted scan would only race them on the test clock.
        builder.UseSetting("CampAggression:Enabled", "false");
        builder.UseSetting("RealmSweep:Enabled", "false");

        // User activity is flushed by hand (UserActivityFlusher.FlushAsync); the hosted loop would only race the tests.
        builder.UseSetting("UserActivity:FlushEnabled", "false");

        // The due schedulers are driven by hand (SettlementDueService.ProcessWorldAsync); their hosted loop would only race the
        // tests. The one test that proves the loop runs turns it on through its own factory (EnableDueSchedulers).
        builder.UseSetting("DueSchedulers:Enabled", DueSchedulersEnabled ? "true" : "false");

        // The appsettings default is PgNotify; the tests run in-process unless one asks for the real bus.
        builder.UseSetting($"{PushBusOptions.SectionName}:Bus", PushBus.ToString());

        // Same for the leaderboard poll: its real 60 s wall-clock timer can fire mid-test on a loaded machine,
        // refresh a half-seeded world and stamp the watermark, so the test's explicit RefreshCurrentBoardsAsync
        // is then skipped as "still fresh" (the fake clock has not moved) and the board misses entries.
        builder.UseSetting("LeaderboardAggregation:Enabled", "false");

        // The default world (MigrationCommand's --ensure-world, Program.cs's startup seeding) is otherwise
        // generated at the production radius of 4000: minutes of every core, during which every other
        // test's requests starve into HttpClient's 100 s timeout. The tests only need *a* world there.
        builder.UseSetting(MigrationCommand.DefaultWorldRadiusKey, TestWorlds.DefaultWorldRadius.ToString(CultureInfo.InvariantCulture));

        // A fixed key so tokens minted by one test are still valid tokens (not
        // that any test relies on that) and so the app has something to sign
        // with — Program.cs requires Jwt:SigningKey to be set, same as it
        // requires a database connection string.
        builder.UseSetting($"{JwtOptions.SectionName}:SigningKey", TestSigningKey);

        // Health endpoints are opt-in outside development; the tests assert on them.
        builder.UseSetting("ExposeHealthChecks", "true");

        // Unset unless a test asked for it, so /api/v1/info's "unstamped build"
        // case is the default here exactly as it is for a plain `dotnet run`.
        if (_build is not null)
        {
            builder.UseSetting($"{BuildInfoOptions.SectionName}:Version", _build.Version);
            builder.UseSetting($"{BuildInfoOptions.SectionName}:Commit", _build.Commit);
            builder.UseSetting($"{BuildInfoOptions.SectionName}:Branch", _build.Branch);
            builder.UseSetting($"{BuildInfoOptions.SectionName}:BuiltAt", _build.BuiltAt);
            builder.UseSetting($"{BuildInfoOptions.SectionName}:RuntimeCommit", _build.RuntimeCommit);
        }

        if (_diagnostics?.PublicBuildInfo is { } publicBuildInfo)
        {
            builder.UseSetting(
                $"{DiagnosticsOptions.SectionName}:PublicBuildInfo",
                publicBuildInfo.ToString());
        }

        if (_diagnostics?.ExposeApiReference is { } exposeApiReference)
        {
            builder.UseSetting(
                $"{DiagnosticsOptions.SectionName}:ExposeApiReference",
                exposeApiReference.ToString());
        }

        // Stand in for the built frontend the Docker image bakes into wwwroot,
        // so the SPA-fallback tests do not depend on whether anyone has run a
        // frontend build.
        builder.UseWebRoot(_buildIdWebRoot ?? TestWebRootPath);

        // SetMinimumLevel only sets a fallback used when no rule matches, and
        // appsettings.json's "Logging:LogLevel:Default": "Information" is
        // itself a category-less rule, so it wins over that fallback and the
        // app's own info logs (world generation, migrations, settlement
        // service) still reach the console. AddFilter registers an explicit
        // rule instead, which — being added after the configuration-based
        // one — actually takes effect and keeps CI logs down to what a
        // failing test needs to be findable in them.
        builder.ConfigureLogging(logging => logging.AddFilter(null, LogLevel.Warning));

        builder.ConfigureServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(Time);
            services.ConfigureDbContext<WorldDbContext>(options => options.AddInterceptors(Race, SeenIslandsReads));

            if (PushBus == PushBusMode.PgNotify)
            {
                // The sender's and listener's backoff waits on the TimeProvider, which would never elapse on the fake test clock
                // (nothing advances it here) and a lost connection would never be retried. They run on real time; the in-process
                // bus keeps the fake clock for its throttles.
                services.RemoveAll<PushBusState>();
                services.AddSingleton(new PushBusState(TimeProvider.System));
                services.RemoveAll<PgNotifySender>();
                services.AddSingleton(provider => ActivatorUtilities.CreateInstance<PgNotifySender>(provider, TimeProvider.System));
                services.RemoveAll<PgNotifyListener>();
                services.AddSingleton(provider => ActivatorUtilities.CreateInstance<PgNotifyListener>(provider, TimeProvider.System));
            }

            // Every push event the app publishes is recorded (and still handed to the registered bus), for the tests that assert on them.
            var registered = services.Single(d => d.ServiceType == typeof(IEventBus));
            services.Remove(registered);
            services.AddSingleton(provider => new RecordingEventBus(CreateRegisteredBus(provider, registered)));
            services.AddSingleton<IEventBus>(provider => provider.GetRequiredService<RecordingEventBus>());
        });
    }

    /// <summary>Builds the bus the application registered, which <see cref="RecordingEventBus"/> decorates.</summary>
    private static IEventBus CreateRegisteredBus(IServiceProvider provider, ServiceDescriptor registered) =>
        registered switch
        {
            { ImplementationFactory: { } factory } => (IEventBus)factory(provider),
            { ImplementationType: { } type } => (IEventBus)ActivatorUtilities.CreateInstance(provider, type),
            _ => (IEventBus)registered.ImplementationInstance!,
        };

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);

        if (disposing && _buildIdWebRoot is not null)
        {
            try
            {
                Directory.Delete(_buildIdWebRoot, recursive: true);
            }
            catch (IOException)
            {
                // A leftover temp directory is not worth failing a test run over.
            }
        }

        if (disposing && _ownsDatabase)
        {
            PostgresTestServer.Current.DropDatabase(_connectionString);
        }
    }
}
