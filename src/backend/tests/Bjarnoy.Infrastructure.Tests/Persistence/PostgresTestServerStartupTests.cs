using Bjarnoy.TestSupport;

namespace Bjarnoy.Infrastructure.Tests.Persistence;

public sealed class PostgresTestServerStartupTests
{
    private const int Starts = 10;

    /// <summary>
    /// The server's first connection must never hit the temporary server the image entrypoint runs during initdb:
    /// it shuts down and restarts, which used to drop the first admin connection of the fixture at random.
    /// </summary>
    [Fact]
    public async Task EveryFreshServerAcceptsItsFirstAdminConnection()
    {
        for (var i = 0; i < Starts; i++)
        {
            await using var server = new PostgresTestServer();
            await server.InitializeAsync();

            var connectionString = await server.CreateDatabaseAsync();
            await server.DropDatabaseAsync(connectionString);
        }
    }
}
