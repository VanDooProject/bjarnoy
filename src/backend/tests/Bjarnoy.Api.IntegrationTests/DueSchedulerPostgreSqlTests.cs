using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The due scheduler's scenarios (<see cref="DueSchedulerScenarios"/>) on the provider production runs on. Skipped, not failed,
/// when Docker is unavailable (<see cref="PostgreSqlFixture.SkipReason"/>); CI has Docker. Each test gets its own database: the
/// scheduler's pass covers every world of the database, so worlds left by other tests (with due items of their own) would be
/// settled and counted in the test that happens to run after them.
/// </summary>
public sealed class DueSchedulerPostgreSqlTests(PostgreSqlFixture postgres) : DueSchedulerScenarios, IClassFixture<PostgreSqlFixture>
{
    protected override BjarnoyApiFactory CreateFactory()
    {
        Assert.SkipWhen(postgres.SkipReason is not null, postgres.SkipReason ?? string.Empty);
        return BjarnoyApiFactory.PostgreSql(postgres.CreateIsolatedDatabase());
    }
}
