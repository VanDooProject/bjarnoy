using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Settlers;

/// <summary>
/// Setting up a beach camp: the numbers and the site rule the dispatch (<see cref="Army.PlanDispatch"/>) and the arrival
/// (<c>ArmyService</c>) share. See <c>docs/design/skirmish/beach-camp.md</c>.
/// </summary>
public static class BeachCamp
{
    /// <summary>Camp builders that set a camp up: this many are used up doing it (one full set).</summary>
    public const int RequiredBuilders = 2;

    /// <summary>
    /// What a camp costs. Every army that sets out from a realm with camp builders takes one of these per full set of
    /// <see cref="RequiredBuilders"/> out of the stock (<see cref="CostFor"/>) and carries it in its <see cref="Army.Loot"/>
    /// until a camp is set up (one is consumed, the rest goes into the camp's piles) or the army comes home (deposited back).
    /// </summary>
    public static ResourceAmounts Cost { get; } = new(Wood: 200, Stone: 100, Food: 0, Iron: 0);

    /// <summary>How many camp builders <paramref name="stacks"/> hold.</summary>
    public static int BuildersIn(IEnumerable<UnitStack> stacks) =>
        stacks.Where(s => s.Type == UnitType.CampBuilder).Sum(s => s.Count);

    /// <summary>
    /// The camp materials an army with <paramref name="stacks"/> carries: one <see cref="Cost"/> per full set of
    /// <see cref="RequiredBuilders"/> builders (3 builders: one cost, 4: two). The one place this is computed.
    /// </summary>
    public static ResourceAmounts CostFor(IEnumerable<UnitStack> stacks) => Cost * (BuildersIn(stacks) / RequiredBuilders);

    /// <summary>How long the army stands on the site before the camp is up, at world speed 1.</summary>
    public static TimeSpan BuildDuration { get; } = TimeSpan.FromMinutes(10);

    /// <summary><see cref="BuildDuration"/> as it runs in a world: divided by the world's speed factor, like a building's.</summary>
    public static TimeSpan ScaledBuildDuration(double speedFactor) =>
        speedFactor == 1.0 ? BuildDuration : TimeSpan.FromTicks((long)(BuildDuration.Ticks / speedFactor));

    /// <summary>
    /// The site rule: a Sand hex on the shoreline (<see cref="Shoreline.IsShoreline"/>), not part of a giant, and free of
    /// anything else (<paramref name="isOccupied"/>: a building of any player, a settlement centre or a wildlife camp).
    /// A river hex (<paramref name="isRiver"/>, any shape and width) is never a site: the river replaces the sand under it.
    /// There is no spacing rule: a camp may stand inside another player's realm.
    /// </summary>
    /// <returns><see cref="DispatchRejection.None"/> when the site is fine, else the first rule broken.</returns>
    public static DispatchRejection CheckSite(
        HexCoord hex, Func<HexCoord, Terrain> terrainAt, IGiantIndex? giants, Func<HexCoord, bool>? isOccupied,
        Func<HexCoord, bool>? isRiver = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (isRiver?.Invoke(hex) == true || terrainAt(hex) != Terrain.Sand || !Shoreline.IsShoreline(hex, terrainAt))
        {
            return DispatchRejection.CampSiteNotSandShore;
        }

        if ((giants ?? GiantIndex.Empty).TryGetGiant(hex, out _) || isOccupied?.Invoke(hex) == true)
        {
            return DispatchRejection.CampSiteNotFree;
        }

        return DispatchRejection.None;
    }
}
