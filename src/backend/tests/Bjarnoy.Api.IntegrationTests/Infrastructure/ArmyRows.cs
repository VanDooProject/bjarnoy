using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>Army rows a test writes straight to the database.</summary>
internal static class ArmyRows
{
    /// <summary>
    /// Adds <paramref name="armies"/> to the context with the world and owner of each one's home settlement, as a real dispatch
    /// gives them (<see cref="ArmyEntity.For"/>). The home is read from the army's navigation, the context's unsaved settlements or the database.
    /// </summary>
    public static void AddArmyRows(this BjarnoyDbContext db, params ArmyEntity[] armies)
    {
        foreach (var army in armies)
        {
            var home = army.Settlement
                ?? db.Set<SettlementEntity>().Local.FirstOrDefault(s => s.Id == army.SettlementId)
                ?? db.Set<SettlementEntity>().AsNoTracking().Single(s => s.Id == army.SettlementId);
            army.WorldId = home.WorldId;
            army.OwnerId = home.OwnerId;
            army.UserId = home.UserId;
            db.Set<ArmyEntity>().Add(army);
        }
    }
}
