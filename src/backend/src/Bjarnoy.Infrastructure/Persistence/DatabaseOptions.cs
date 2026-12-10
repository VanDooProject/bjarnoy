namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>How to reach the PostgreSQL database the game runs on.</summary>
public sealed class DatabaseOptions
{
    public const string SectionName = "Database";

    /// <summary>
    /// Overrides the <c>gamedb</c> connection string when set. Aspire supplies
    /// that connection string in a hosted run; this exists for running the API
    /// on its own and for tests.
    /// </summary>
    public string? ConnectionString { get; set; }

    /// <summary>
    /// Applies pending migrations during startup. Off by default: a deployment
    /// should run <c>Bjarnoy.Api --migrate</c> as a separate step before the new
    /// containers take over, so a failed migration fails the deploy rather than
    /// half the replicas. Handy for local runs.
    /// </summary>
    public bool MigrateOnStartup { get; set; }
}
