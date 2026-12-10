using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>The army due scheduler's scenarios (<see cref="ArmyDueSchedulerScenarios"/>) on SQLite.</summary>
public sealed class ArmyDueSchedulerSqliteTests : ArmyDueSchedulerScenarios
{
    protected override BjarnoyApiFactory CreateFactory() => BjarnoyApiFactory.Sqlite();
}
