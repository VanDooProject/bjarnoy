using Microsoft.AspNetCore.DataProtection;
using System.Text;
using Asp.Versioning;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Endpoints;
using Bjarnoy.Api.Hosting;
using Bjarnoy.Api.Json;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.Services.PlotReservations;
using Bjarnoy.Infrastructure.World;
using Bjarnoy.ServiceDefaults;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Scalar.AspNetCore;
using ApiKeyOptions = Bjarnoy.Api.Auth.ApiKeys.ApiKeyOptions;

// Migrator mode: this executable applies (or reports on) migrations and exits,
// so a deployment can bring the schema forward with the exact image it is about
// to roll out, before the new containers take over. See MigrationCommand.
var migrationCommand = MigrationCommand.Parse(args);

var builder = WebApplication.CreateBuilder(args);

if (migrationCommand != MigrationCommandKind.None)
{
    // The output of a CLI run is its report; EF's per-statement logging would
    // bury it. The migrator's own progress logs stay at Information.
    builder.Logging.AddFilter("Microsoft.EntityFrameworkCore", LogLevel.Warning);
}

builder.AddServiceDefaults();

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddGameDatabase(builder.Configuration);
if (builder.Configuration.GetSection("Push").Get<PushBusOptions>()?.Bus == PushBusMode.PgNotify)
{
    builder.Services.AddHealthChecks().AddCheck<PushBusHealthCheck>("push-bus");
}

builder.Services.AddScoped<WorldService>();
builder.Services.AddScoped<CampService>();
builder.Services.AddScoped<WorldClaims>();
builder.Services.AddScoped<LinkedGroupLoader>();
builder.Services.AddScoped<SettlementService>();
builder.Services.AddScoped<RealmDirectory>();
builder.Services.AddScoped<IPlayerDirectory, UserPlayerDirectory>();
builder.Services.AddScoped<TradeService>();
builder.Services.AddScoped<FieldBattleService>();
builder.Services.AddScoped<CampAmbushService>();
builder.Services.AddScoped<CampAggressionService>();

// The server-side schedulers of what becomes due without a request (build, training, trade, camps; docs/tech/backend.md,
// "Due schedulers"). Tests that drive them by hand switch the loop off with DueSchedulers:Enabled=false.
builder.Services.AddSettlementDueScheduler(builder.Configuration);
builder.Services.AddArmyDueScheduler(builder.Configuration);
builder.Services.AddScoped<ArmyService>();
builder.Services.AddScoped<BattleReportService>();
builder.Services.AddScoped<FieldBattleReportService>();
builder.Services.AddScoped<CampReportService>();
builder.Services.AddScoped<ArmyReportService>();
builder.Services.AddScoped<ReportReadService>();
builder.Services.AddScoped<Bjarnoy.Api.Chat.SharedReportRenderer>();
builder.Services.AddScoped<GuestIslandClaim>();
builder.Services.AddScoped<AuthService>();
builder.Services.AddScoped<TwoFactorService>();
// Encrypts the TOTP secrets. The key ring lives in the database so it survives redeploys and is shared by instances.
builder.Services.AddDataProtection()
    .SetApplicationName("Bjarnoy")
    .PersistKeysToDbContext<GameDbContext>();
builder.Services.AddSingleton<ExternalLoginUrls>();
builder.Services.AddHttpClient<DiscordLoginProvider>(client => client.Timeout = ExternalLoginHttp.Timeout);
builder.Services.AddTransient<IExternalLoginProvider>(sp => sp.GetRequiredService<DiscordLoginProvider>());
builder.Services.AddHttpClient<SteamLoginProvider>(client => client.Timeout = ExternalLoginHttp.Timeout);
builder.Services.AddTransient<IExternalLoginProvider>(sp => sp.GetRequiredService<SteamLoginProvider>());
builder.Services.AddScoped<ExternalLoginService>();
builder.Services.AddScoped<UserService>();
builder.Services.AddScoped<AdminPermissionService>();
builder.Services.AddScoped<AdminRoleService>();
builder.Services.AddScoped<GuildService>();
builder.Services.AddScoped<ConversationService>();
builder.Services.AddScoped<ReportService>();
builder.Services.AddSingleton<PushStreamRegistry>();
builder.Services.AddScoped<ProfileService>();
builder.Services.AddScoped<LeaderboardService>();
builder.Services.AddScoped<RenownService>();

builder.Services.AddSingleton<IPlotReservationStore, InMemoryPlotReservationStore>();
builder.Services.AddScoped<PlotReservationService>();
builder.Services.AddOptions<PlotReservationOptions>()
    .Bind(builder.Configuration.GetSection(PlotReservationOptions.SectionName))
    .ValidateOnStart();

// FogChunkService's per-chunk mask cache (map-fog-v2.md §3).
builder.Services.AddMemoryCache();
builder.Services.AddScoped<FogChunkService>();
builder.Services.AddScoped<FogOverviewService>();
// The fog-gated settlement/settlement-list reads (SettlementEndpoints.GetView/
// ListForWorld) need the same explored-area computation FogChunkService bakes
// its chunks from — see ExploredAreaService's own remarks for why it's a
// separate, shared service rather than something only FogChunkService owns.
builder.Services.AddScoped<ExploredAreaService>();
builder.Services.AddScoped<ForeignArmyService>();
builder.Services.AddOptions<UserActivityOptions>()
    .Bind(builder.Configuration.GetSection(UserActivityOptions.SectionName))
    .ValidateOnStart();
builder.Services.AddSingleton<UserActivityBuffer>();
builder.Services.AddScoped<IUserActivityTracker, UserActivityService>();
builder.Services.AddScoped<UserActivityFlusher>();
builder.Services.AddScoped<UserActivityQueryService>();
builder.Services.AddScoped<UserActivityRetentionService>();

// What this build is, for GET /api/v1/info. Bound unconditionally: the
// migrator never serves the endpoint, but binding costs nothing and keeps the
// two startup paths from diverging.
builder.Services.AddOptions<BuildInfoOptions>()
    .Bind(builder.Configuration.GetSection(BuildInfoOptions.SectionName));

builder.Services.AddOptions<DiagnosticsOptions>()
    .Bind(builder.Configuration.GetSection(DiagnosticsOptions.SectionName));

// Read once at startup: the attributes and the file timestamp cannot change
// while the process runs.
builder.Services.AddSingleton(AssemblyBuildStamp.FromAssembly(typeof(Program).Assembly));
builder.Services.AddSingleton<BuildInfo>();

// Which debugging surfaces this deployment opens. Read here rather than from
// IOptions later because both decisions are made while routes are being
// mapped, before there is a request to resolve anything against.
var buildInfo = builder.Configuration.GetSection(BuildInfoOptions.SectionName).Get<BuildInfoOptions>()
    ?? new BuildInfoOptions();
var diagnostics = builder.Configuration.GetSection(DiagnosticsOptions.SectionName).Get<DiagnosticsOptions>()
    ?? new DiagnosticsOptions();
var isProductionBuild = buildInfo.IsProductionBuild;
var publicBuildInfo = diagnostics.PublicBuildInfo ?? !isProductionBuild;
var exposeApiReference = diagnostics.ExposeApiReference ?? !isProductionBuild;

builder.Services.AddProblemDetails();
builder.Services.AddRoutePlanningRateLimit(builder.Configuration);
builder.Services.AddOpenApi();

// Lets a PATCH body (e.g. UpdateWorldSettingsRequest) distinguish "field
// omitted" from "field sent as null" for properties that are themselves
// nullable in the domain. See Bjarnoy.Api.Json.Optional.
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.Converters.Add(new OptionalJsonConverterFactory()));

// Short-lived signed access tokens plus a server-side revocable refresh token
// (RefreshTokenEntity) — see docs/tech/backend.md, "Not in here yet: Auth".
// Jwt:SigningKey/Issuer/Audience follow the same config convention as
// Database:ConnectionString (DatabaseOptions): appsettings.Development.json
// has a dev default, a real deployment sets Jwt__SigningKey itself.
//
// None of this is needed in migrator mode: the migrator only touches the
// database schema, never serves a request, so it must not fail to start just
// because no JWT signing key was configured (e.g. the Docker image's CI
// smoke test, which runs `--migrate` with no Jwt__SigningKey at all).
if (migrationCommand == MigrationCommandKind.None)
{
    builder.Services.AddOptions<JwtOptions>()
        .Bind(builder.Configuration.GetSection(JwtOptions.SectionName))
        .ValidateOnStart();
    builder.Services.AddSingleton<JwtTokenService>();

    var jwtSection = builder.Configuration.GetSection(JwtOptions.SectionName);
    var jwtSigningKey = jwtSection["SigningKey"]
        ?? throw new InvalidOperationException(
            $"{JwtOptions.SectionName}:SigningKey is required to sign access tokens.");

    // Debug API keys (docs/tech/api-keys.md): a "bjk_..." token authenticates as the key's owner, narrowed by
    // ApiKeyScopeMiddleware. The default scheme is a policy scheme that picks per request, so every existing
    // [Authorize]/RequireAuthorization endpoint accepts either credential without knowing about keys.
    builder.Services.AddOptions<ApiKeyOptions>()
        .Bind(builder.Configuration.GetSection(ApiKeyOptions.SectionName))
        .ValidateOnStart();
    builder.Services.AddSingleton<ApiKeyRateLimiter>();
    builder.Services.AddScoped<RequestWorldResolver>();
    builder.Services.AddScoped<ApiKeyService>();
    builder.Services.AddScoped<ApiKeyRequestService>();

    const string jwtOrApiKeyScheme = "JwtOrApiKey";
    builder.Services.AddAuthentication(jwtOrApiKeyScheme)
        .AddPolicyScheme(jwtOrApiKeyScheme, "JWT or API key", options =>
        {
            options.ForwardDefaultSelector = context =>
                ApiKeyAuthenticationHandler.ExtractToken(context.Request) is not null
                    ? ApiKeyAuthenticationHandler.SchemeName
                    : JwtBearerDefaults.AuthenticationScheme;
        })
        .AddScheme<AuthenticationSchemeOptions, ApiKeyAuthenticationHandler>(
            ApiKeyAuthenticationHandler.SchemeName, configureOptions: null)
        .AddJwtBearer(options =>
        {
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidIssuer = jwtSection["Issuer"] ?? "bjarnoy",
                ValidateAudience = true,
                ValidAudience = jwtSection["Audience"] ?? "bjarnoy",
                ValidateIssuerSigningKey = true,
                IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtSigningKey)),
                ValidateLifetime = true,
                ClockSkew = TimeSpan.FromSeconds(30),
            };
        });

    // Token expiry is otherwise checked against the real wall clock, not the
    // app's injected TimeProvider (the same one JwtTokenService mints tokens
    // from) — harmless in production, where they're the same clock, but it means
    // a test that moves TimeProvider away from "now" mints tokens that instantly
    // read as expired or not-yet-valid. A custom LifetimeValidator keeps
    // validation on the one clock the rest of the app uses.
    builder.Services.AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
        .Configure<TimeProvider>((options, time) =>
        {
            options.TokenValidationParameters.LifetimeValidator = (notBefore, expires, _, parameters) =>
            {
                var now = time.GetUtcNow().UtcDateTime;
                return (notBefore is null || notBefore <= now + parameters.ClockSkew)
                    && (expires is null || expires >= now - parameters.ClockSkew);
            };
        });

    // Admin rights are not a role claim: every admin endpoint carries a permission (RequireAdminPermission) that
    // AdminPermissionEndpointFilter checks against the caller's role assignments on each request. Authorization itself only
    // demands a signed-in caller; locked/banned enforcement on game endpoints is separate — see ActiveUserEndpointFilter —
    // because anonymous play must keep working, which rules out a policy that itself demands authentication.
    builder.Services.AddAuthorization();

    // The one active poll in an otherwise lazy backend (issue #27's endboss
    // trigger) — the migrator never serves requests, so it has no business
    // running this. See WorldPhaseTriggerHostedService.
    builder.Services.AddHostedService<WorldPhaseTriggerHostedService>();

    // Generates the worlds the admin endpoint stores as "creating" and answers 202 for; see WorldCreationHostedService.
    builder.Services.AddSingleton<WorldCreationQueue>();
    builder.Services.AddHostedService<WorldCreationHostedService>();

    // Strong wildlife camps attacking towers inside their guard range — same reasoning as above; the scan is
    // CampAggressionService.ProcessDueWorldsAsync. Tests that drive it by hand switch the timer off with
    // CampAggression:Enabled=false so a tick cannot race them.
    if (builder.Configuration.GetValue("CampAggression:Enabled", true))
    {
        builder.Services.AddHostedService<CampAggressionHostedService>();
    }

    // Buildings outside the realm decay: the sweep that applies the realm state to settlements nobody is looking at
    // (SettlementService.SweepRealmStateAsync). Tests that drive it by hand switch the timer off with RealmSweep:Enabled=false.
    if (builder.Configuration.GetValue("RealmSweep:Enabled", true))
    {
        builder.Services.AddHostedService<RealmStateHostedService>();
    }

    // The leaderboard/weekly-stats aggregation job (issue #43) — same "the
    // migrator never serves requests" reasoning as the endboss trigger above.
    // Tests that drive LeaderboardService by hand switch the timer off with
    // LeaderboardAggregation:Enabled=false: a tick landing mid-test would refresh the boards from a half-seeded
    // world and stamp the watermark, making the test's own explicit refresh a no-op (RefreshInterval).
    if (builder.Configuration.GetValue("LeaderboardAggregation:Enabled", true))
    {
        builder.Services.AddHostedService<WeeklyAggregationHostedService>();
    }

    // Prunes expired UserActivitySessionEntity rows on a schedule — same "the
    // migrator never serves requests" reasoning as the endboss trigger above.
    builder.Services.AddHostedService<UserActivityRetentionHostedService>();

    // Writes the in-memory user activity to the database once per UserActivity:FlushInterval (and on shutdown).
    // Tests that drive UserActivityFlusher by hand switch the timer off with UserActivity:FlushEnabled=false.
    if (builder.Configuration.GetValue("UserActivity:FlushEnabled", true))
    {
        builder.Services.AddHostedService<UserActivityFlushHostedService>();
    }
}

// Validates the DataAnnotations on request records before a handler runs, so a
// malformed request is a 400 with per-field detail rather than an exception from
// a guard clause deeper in.
builder.Services.AddValidation();

// Versions are literal path segments (/api/v1/...) rather than a
// {version:apiVersion} route parameter. Both are supported by Asp.Versioning,
// but only the literal form produces concrete paths in the OpenAPI document —
// which is what the frontend generates its typed client from. A future v2 adds
// a second group beside the first.
builder.Services.AddApiVersioning(options =>
{
    options.DefaultApiVersion = new ApiVersion(1, 0);
    options.AssumeDefaultVersionWhenUnspecified = true;
    options.ReportApiVersions = true;
});

// ASP.NET reads the key ring eagerly at host start. Here that would query the database before the migrations ran (and
// fail when the database is not there yet), so the ring is only read when a secret is first protected.
foreach (var eagerKeyRing in builder.Services
             .Where(d => d.ServiceType == typeof(IHostedService) && d.ImplementationType?.Name == "DataProtectionHostedService")
             .ToList())
{
    builder.Services.Remove(eagerKeyRing);
}

var app = builder.Build();

if (migrationCommand != MigrationCommandKind.None)
{
    return await MigrationCommand.RunAsync(app.Services, migrationCommand, Console.Out);
}

var databaseOptions = app.Services.GetRequiredService<IOptions<DatabaseOptions>>().Value;
if (databaseOptions.MigrateOnStartup)
{
    await using var scope = app.Services.CreateAsyncScope();
    await scope.ServiceProvider.GetRequiredService<DatabaseMigrator>().MigrateAsync();

    // Seeds one default world if the server has none at all — only reachable
    // here, where the schema is guaranteed to actually exist yet (an app
    // instance that does *not* migrate itself — MigrateOnStartup false, e.g.
    // every test host in this repo, or a deployment using the separate
    // migrator container/CLI — cannot assume that at this point in startup).
    // Unconditional otherwise, unlike the admin bootstrap below: a client no
    // longer creates a world itself (see
    // WorldService.SeedDefaultWorldIfNoneAsync), so an empty server with
    // nothing to join is never a state anyone wants. A deployment that runs
    // the separate migrator instead gets the same world from `--migrate
    // --ensure-world` (MigrationCommand.EnsureWorldAsync), for that reason.
    var worldService = scope.ServiceProvider.GetRequiredService<WorldService>();
    var worldSeedLogger = scope.ServiceProvider.GetRequiredService<ILogger<Program>>();
    var defaultWorldRadius = MigrationCommand.ReadDefaultWorldRadius(
        scope.ServiceProvider.GetRequiredService<IConfiguration>());
    await worldService.SeedDefaultWorldIfNoneAsync(
        MigrationCommand.DefaultWorldName, worldSeedLogger, defaultWorldRadius);
}

// Seeds the first Admin from ADMIN_BOOTSTRAP_USERNAME/ADMIN_BOOTSTRAP_PASSWORD
// if neither an Admin nor that username already exists. A no-op (with a
// logged warning) when either variable is unset, so the app still starts
// fine with no bootstrap admin configured — e.g. in tests.
await using (var adminSeedScope = app.Services.CreateAsyncScope())
{
    var authService = adminSeedScope.ServiceProvider.GetRequiredService<AuthService>();
    var logger = adminSeedScope.ServiceProvider.GetRequiredService<ILogger<Program>>();
    await authService.SeedAdminIfConfiguredAsync(
        Environment.GetEnvironmentVariable("ADMIN_BOOTSTRAP_USERNAME"),
        Environment.GetEnvironmentVariable("ADMIN_BOOTSTRAP_PASSWORD"),
        logger);
}

// The frontend build writes build-id.txt next to index.html (build/buildId.ts). Stamping it on every
// response lets an open tab notice a deploy happened and load the new build. Absent in a local run
// (empty wwwroot), where there is no header.
var buildIdFile = app.Environment.WebRootFileProvider.GetFileInfo("build-id.txt");
if (buildIdFile.Exists)
{
    using var buildIdReader = new StreamReader(buildIdFile.CreateReadStream());
    var appBuildId = (await buildIdReader.ReadToEndAsync()).Trim();
    if (appBuildId.Length > 0)
    {
        app.Use((context, next) =>
        {
            context.Response.OnStarting(() =>
            {
                context.Response.Headers["X-App-Build"] = appBuildId;
                return Task.CompletedTask;
            });
            return next(context);
        });
    }
}

app.UseExceptionHandler();
app.UseStatusCodePages();

// Recovers what the proxy in front of us knows and Kestrel cannot see.
//
// X-Forwarded-For becomes Connection.RemoteIpAddress, which
// PlotReservationService's per-IP abuse cap (a soft signal, not a security
// boundary) reads — without it every visitor shares the proxy's own address
// and the cap throttles the whole internet as one caller.
//
// X-Forwarded-Proto becomes Request.Scheme. The proxy terminates TLS and
// speaks plain HTTP to the container, so without it the app believes every
// request is http:// — and anything that builds an absolute URL from the
// request builds a wrong one. The OpenAPI document does exactly that for its
// `servers` entry, which is what Scalar then calls: an https:// page fetching
// an http:// URL is blocked as mixed content, so the reference a branch
// deployment serves would come up empty behind TLS.
//
// KnownNetworks/KnownProxies are cleared because this deployment's proxy
// topology isn't fixed; that means both headers are trusted from wherever they
// arrive. Fine for a generous, non-authoritative cap and for link generation —
// nothing here grants access or sets a Secure-only cookie on the strength of
// the scheme or host. It would not be fine for anything security-sensitive:
// the external login's callback URL (OAuth redirect_uri, OpenID return_to) is
// therefore never built from the request, it comes from the configured
// Auth:External:PublicBaseUrl (ExternalLoginUrls).
var forwardedHeadersOptions = new ForwardedHeadersOptions
{
    ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
};
forwardedHeadersOptions.KnownIPNetworks.Clear();
forwardedHeadersOptions.KnownProxies.Clear();
app.UseForwardedHeaders(forwardedHeadersOptions);

app.UseAuthentication();

// Narrows a request authenticated with an API key to its features, worlds and rate limit (and 401s a key that
// failed authentication). A no-op for every other request.
app.UseMiddleware<ApiKeyScopeMiddleware>();
app.UseAuthorization();
app.UseRateLimiter();

// Development always; otherwise whatever DiagnosticsOptions decided — which
// leaves a branch deployment's API reference reachable (the point: a PR build
// deployed to Coolify is something to poke at) and a production one's closed.
if (app.Environment.IsDevelopment() || exposeApiReference)
{
    app.MapOpenApi();
    app.MapScalarApiReference();
}

var versionSet = app.NewApiVersionSet()
    .HasApiVersion(new ApiVersion(1, 0))
    .ReportApiVersions()
    .Build();

app.MapDefaultEndpoints();
app.MapInfoEndpoints(versionSet, publicBuildInfo);
app.MapAuthEndpoints(versionSet);
app.MapWorldEndpoints(versionSet);
app.MapSettlementEndpoints(versionSet);
app.MapGuildEndpoints(versionSet);
app.MapTradeEndpoints(versionSet);
app.MapProfileEndpoints(versionSet);
app.MapLeaderboardEndpoints(versionSet);
app.MapArmyEndpoints(versionSet);
app.MapReportReadEndpoints(versionSet);
app.MapSettlerEndpoints(versionSet);
app.MapPushEndpoints(versionSet);
app.MapActivityEndpoints(versionSet);
app.MapSimulatorEndpoints(versionSet);
app.MapAdminWorldEndpoints(versionSet);
app.MapAdminUserEndpoints(versionSet);
app.MapAdminRoleEndpoints(versionSet);
app.MapAdminSettlementEndpoints(versionSet);
app.MapAdminArmyEndpoints(versionSet);
app.MapChatEndpoints(versionSet);
app.MapConversationEndpoints(versionSet);
app.MapAdminReportEndpoints(versionSet);
app.MapAdminActivityEndpoints(versionSet);
app.MapApiKeyEndpoints(versionSet);
app.MapApiKeyRequestEndpoints(versionSet);
app.MapAdminApiKeyEndpoints(versionSet);

// The built Vue frontend is copied into wwwroot by the Docker build, so one
// container serves both the API and the app it talks to. In a local run wwwroot
// is empty and Aspire runs Vite separately, so this is a no-op.
app.UseDefaultFiles();
app.MapStaticAssets();

// An unmatched /api route must not be answered with the SPA shell: a caller
// expecting JSON would get HTML and a parse error instead of a 404. This is a
// fallback too, but a more specific one, so it outranks the SPA fallback below.
app.MapFallback("/api/{**segment}", () => Results.NotFound());

// Anything else that is neither a real file nor an endpoint is a client-side
// route, and belongs to the SPA router (the frontend uses HTML5 history mode).
app.MapFallbackToFile("index.html");

await app.RunAsync();
return 0;

/// <summary>Exposed so the integration tests can host this application.</summary>
public partial class Program;
