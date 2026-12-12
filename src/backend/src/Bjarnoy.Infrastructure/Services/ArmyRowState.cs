using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>Whether an army row tracked by a <see cref="WorldDbContext"/> is still there.</summary>
internal static class ArmyRowState
{
    /// <summary>
    /// The army was removed in this context (wiped out, folded home, ...), saved or not: a query in the same context can still hand
    /// back the tracked instance until the delete is saved, so code that loads armies must skip it.
    /// </summary>
    public static bool IsGone(this WorldDbContext dbContext, ArmyEntity army) =>
        dbContext.Entry(army).State is EntityState.Deleted or EntityState.Detached;
}
