using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The one test of the sight items with the army scheduler's hosted loop switched on (<c>DueSchedulers:Enabled</c>): a foreign army walks
/// into somebody's sight and the viewer is told, with nobody calling the scheduler and nobody reading anything.
/// </summary>
public sealed class ForeignSightHostedTests : ArmyScenarioBase
{
    protected override BjarnoyApiFactory CreateFactory() => BjarnoyApiFactory.Sqlite();

    protected override void Configure(BjarnoyApiFactory factory) => factory.DueSchedulersEnabled = true;

    [Fact]
    public async Task The_hosted_loop_publishes_a_foreign_army_that_walks_into_sight_on_its_own()
    {
        var plant = await PlantWorldAsync();
        var marcherHome = NewSettlement(plant, Marcher, new HexCoord(-35, 6));
        var defender = NewSettlement(plant, Defender, new HexCoord(0, -2));
        var army = NewArmy(marcherHome, Line(-30, 30), [(UnitType.Axeman, 15)]);
        await PlantAsync([marcherHome, defender], army);

        // The loop sleeps on the test clock, so moving it wakes the loop. First it has to find the world and index the army.
        var index = Factory.Services.GetRequiredService<SightIndex>();
        var deadline = DateTime.UtcNow.AddSeconds(60);
        while (index.ArmyCount(plant.WorldId) == 0 && DateTime.UtcNow < deadline)
        {
            Factory.Time.Advance(TimeSpan.FromSeconds(5));
            await Task.Delay(100, Ct);
        }

        Assert.Equal(1, index.ArmyCount(plant.WorldId));

        // The army steps onto the first hex in the defender's sight 27 hours after it set out.
        Factory.Time.Advance(plant.Start + TimeSpan.FromHours(27) - TimeSpan.FromMinutes(1) - Factory.Time.GetUtcNow());
        await Task.Delay(500, Ct);
        Factory.Events.Clear();

        var told = false;
        deadline = DateTime.UtcNow.AddSeconds(60);
        while (!told && DateTime.UtcNow < deadline)
        {
            Factory.Time.Advance(TimeSpan.FromSeconds(10));
            await Task.Delay(100, Ct);
            told = Factory.Events.KindsFor(plant.WorldId, Defender).Contains(PushKind.ForeignArmies);
        }

        Assert.True(told, "the hosted scheduler did not publish the army that walked into the defender's sight");
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, Marcher));
    }
}
