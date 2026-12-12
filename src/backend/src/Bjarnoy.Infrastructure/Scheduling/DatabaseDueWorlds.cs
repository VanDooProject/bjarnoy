using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>Every world in the database, with its clock.</summary>
public sealed class DatabaseDueWorlds(WorldDbContext dbContext) : IDueWorlds
{
    public async Task<IReadOnlyList<DueWorld>> ListAsync(CancellationToken cancellationToken)
    {
        var worlds = await dbContext.Worlds.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. worlds.Select(w => new DueWorld(w.Id, w.ToClock()))];
    }
}
