using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>The due scheduler's scenarios (<see cref="DueSchedulerScenarios"/>) on SQLite.</summary>
public sealed class DueSchedulerSqliteTests : DueSchedulerScenarios
{
    protected override BjarnoyApiFactory CreateFactory() => BjarnoyApiFactory.Sqlite();
}
