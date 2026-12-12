using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Armies;

/// <summary>
/// What happens to the units in the other garrison spots (towers, docks) of a settlement that ends with its Longhouse
/// (<c>docs/design/economy.md</c> section 5): they leave the building and stand on its hex as an army. The units in the centre are not
/// part of it: the Longhouse cannot fall while any are left.
/// </summary>
public static class GarrisonStandDown
{
    /// <summary>
    /// One standing army per garrison spot of <paramref name="state"/> other than <paramref name="centre"/> that holds units, in a fixed
    /// order (by hex), standing on that spot's hex at <paramref name="at"/>. Each is homed to <paramref name="settlementId"/> for now (the
    /// caller gives it a new home or none) and carries the food the settlement had for it, up to what it can carry.
    /// </summary>
    public static IReadOnlyList<Army> Armies(Guid settlementId, Settlement state, HexCoord centre, DateTimeOffset at)
    {
        var food = state.Resources.At(at).Food;
        var armies = new List<Army>();
        foreach (var spot in state.SpotStacks.Where(s => s.Count > 0 && s.Coord != centre)
            .GroupBy(s => s.Coord).OrderBy(g => g.Key.Q).ThenBy(g => g.Key.R))
        {
            var army = new Army
            {
                Id = Guid.CreateVersion7(),
                SettlementId = settlementId,
                HomeSpot = spot.Key,
                Stacks = [.. spot.OrderBy(s => (int)s.Type).Select(s => new UnitStack(s.Type, s.Count))],
                Location = new ArmyLocation.AtHome(),
            };
            var provisions = Math.Max(0, Math.Min(army.TotalFoodCarryCapacity, food));
            food -= provisions;
            armies.Add((army with { Provisions = provisions }).Strand(at, spot.Key));
        }

        return armies;
    }
}
