using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The due scheduler's scenarios (<see cref="DueSchedulerScenarios"/>) on the provider production runs on. Skipped, not failed,
/// when Docker is unavailable (<see cref="PostgreSqlFixture.SkipReason"/>); CI has Docker.
/// </summary>
public sealed class DueSchedulerPostgreSqlTests(PostgreSqlFixture postgres) : DueSchedulerScenarios, IClassFixture<PostgreSqlFixture>
{
    protected override BjarnoyApiFactory CreateFactory()
    {
        Assert.SkipWhen(postgres.SkipReason is not null, postgres.SkipReason ?? string.Empty);
        return BjarnoyApiFactory.PostgreSql(postgres.ConnectionString);
    }
}
