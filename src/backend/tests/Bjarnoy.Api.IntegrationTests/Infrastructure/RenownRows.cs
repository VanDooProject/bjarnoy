using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>Seeds and reads a player's renown row in a world (renown lives on the world side, one row per world and player).</summary>
internal static class RenownRows
{
    /// <summary>Sets the player's stored total in the world, creating the row (settled as of <paramref name="settledAt"/>) when there is none.</summary>
    public static async Task SetAsync(
        IServiceProvider services, Guid worldId, Guid userId, double total, DateTimeOffset settledAt, CancellationToken cancellationToken)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var row = await db.PlayerRenown.SingleOrDefaultAsync(r => r.WorldId == worldId && r.UserId == userId, cancellationToken);
        if (row is null)
        {
            db.PlayerRenown.Add(new PlayerRenownEntity { WorldId = worldId, UserId = userId, Total = total, SettledAt = settledAt });
        }
        else
        {
            row.Total = total;
        }

        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>The stored row, or <c>null</c> when the player has none in the world.</summary>
    public static async Task<PlayerRenownEntity?> FindAsync(
        IServiceProvider services, Guid worldId, Guid userId, CancellationToken cancellationToken)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.PlayerRenown.AsNoTracking().SingleOrDefaultAsync(r => r.WorldId == worldId && r.UserId == userId, cancellationToken);
    }
}
