using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>The sight items' scenarios (<see cref="ForeignSightSchedulerScenarios"/>) on SQLite.</summary>
public sealed class ForeignSightSchedulerSqliteTests : ForeignSightSchedulerScenarios
{
    protected override BjarnoyApiFactory CreateFactory() => BjarnoyApiFactory.Sqlite();
}
