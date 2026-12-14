namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Which database a world's events are sent through, and which databases a node listens on. One entry today (one database
/// for all worlds); with one database per world (docs/plans/per-world-databases.md) this is the place that grows.
/// </summary>
public interface IPushDatabases
{
    /// <summary>The connection string whose database carries the events of <paramref name="worldId"/>.</summary>
    string ConnectionStringFor(Guid worldId);

    /// <summary>The connection strings of every database this node must listen on.</summary>
    IReadOnlyList<string> ListenConnectionStrings { get; }
}

/// <summary>All worlds live in one database.</summary>
public sealed class SinglePushDatabase(string connectionString) : IPushDatabases
{
    public string ConnectionStringFor(Guid worldId) => connectionString;

    public IReadOnlyList<string> ListenConnectionStrings { get; } = [connectionString];
}
