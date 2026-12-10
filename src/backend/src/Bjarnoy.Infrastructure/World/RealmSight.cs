using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Infrastructure.World;

/// <summary>What one realm sees and explores: see <see cref="RealmSight.For"/>.</summary>
/// <param name="Sources">The settlement and tower vision sources (their <see cref="FogVisionSource.VisibleRadius"/> is the standing sight).</param>
/// <param name="Discs">Every explored disc: the sources' explored rings and every hex each army reached on its active leg.</param>
/// <param name="LiveArmyDiscs">The disc around the hex each travelling army stands on now.</param>
/// <param name="ArmyRadii">The vision radius of each travelling army (Odin's Ravens of its home included), by army id.</param>
public sealed record RealmVision(
    IReadOnlyList<FogVisionSource> Sources,
    IReadOnlyList<ExploredDisc> Discs,
    IReadOnlyList<ExploredDisc> LiveArmyDiscs,
    IReadOnlyDictionary<Guid, int> ArmyRadii);

/// <summary>
/// The one place a realm's sight is derived from its settlements and travelling armies, for the viewer and for every guildmate alike
/// (<c>ExploredAreaService</c>) and for the scheduler's sight index, so what a viewer reads and what the scheduler announces cannot disagree.
/// </summary>
public static class RealmSight
{
    /// <summary>
    /// The connected realm of every settlement in <paramref name="settlements"/> (a tower cut off from every Longhouse of its player's realm
    /// on its island sees nothing). Realms are per player, so resolving a whole group's settlements in one pass keeps each one's connectivity its own.
    /// </summary>
    public static IReadOnlyDictionary<Guid, ConnectedRealm> ResolveRealms(IEnumerable<SettlementEntity> settlements)
    {
        ArgumentNullException.ThrowIfNull(settlements);
        return PlayerRealms.Resolve(settlements.Select(s => new PlayerRealms.Row(
            s.Id, s.UserId, s.OwnerId, s.IslandId, new HexCoord(s.CentreQ, s.CentreR),
            [.. s.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])));
    }

    /// <summary>
    /// One owner's vision sources, explored discs and live army discs at <paramref name="gameNow"/>. Pure: no database, no clock.
    /// </summary>
    /// <param name="settlements">The owner's settlements, buildings loaded.</param>
    /// <param name="travellingArmies">The owner's armies in the field (not at home, not supporting).</param>
    /// <param name="realms">The connected realms of every settlement in <paramref name="settlements"/> (tower connectivity).</param>
    public static RealmVision For(
        IReadOnlyList<SettlementEntity> settlements,
        IReadOnlyList<ArmyEntity> travellingArmies,
        IReadOnlyDictionary<Guid, ConnectedRealm> realms,
        DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(settlements);
        ArgumentNullException.ThrowIfNull(travellingArmies);
        ArgumentNullException.ThrowIfNull(realms);

        var sources = new List<FogVisionSource>();
        var discs = new List<ExploredDisc>();
        var liveArmyDiscs = new List<ExploredDisc>();
        var armyRadii = new Dictionary<Guid, int>();

        var ravensBySettlement = new Dictionary<Guid, int>();
        foreach (var settlement in settlements)
        {
            var domain = settlement.ToDomain();
            var level = domain.LonghouseLevel;
            // Odin's Ravens: extra rings on the claim's own disc and on every tower's.
            var ravens = domain.VisionBonusRings;
            ravensBySettlement[settlement.Id] = ravens;
            var centre = new HexCoord(settlement.CentreQ, settlement.CentreR);
            // A settlement whose Longhouse is destroyed sees nothing around its centre (no source, no explored disc).
            if (FogVisionRadii.ToVisionSource(centre, level, ravens, domain.IsBeachCamp) is { } centreSource)
            {
                sources.Add(centreSource);
                discs.Add(new ExploredDisc(centre, centreSource.ExploredRadius));
            }

            foreach (var tower in settlement.Buildings.Where(b => b.Type == BuildingType.Tower))
            {
                var towerCoord = new HexCoord(tower.Q, tower.R);
                if (!realms[settlement.Id].IsTowerConnected(settlement.Id, towerCoord))
                {
                    continue;
                }

                sources.Add(FogVisionRadii.ToTowerVisionSource(towerCoord, tower.Level, ravens));
                discs.Add(new ExploredDisc(towerCoord, FogVisionRadii.TowerExploredRadius(tower.Level) + ravens));
            }
        }

        // Every hex an army has crossed on its active leg counts, not only the one it stands on: a poll that comes
        // late (server restart, closed browser) must not leave gaps in the trail. Hexes are deduped per radius, so
        // overlapping armies of one realm cost one disc per hex.
        var armyHexes = new HashSet<(HexCoord Hex, int Radius)>();
        foreach (var armyEntity in travellingArmies)
        {
            // The army's origin settlement's Ravens widen its walked-ground reveal too (an army without a home has none).
            var domainArmy = armyEntity.ToDomain();
            var ravens = armyEntity.SettlementId is { } homeId ? ravensBySettlement.GetValueOrDefault(homeId) : 0;
            var armyRadius = FogVisionRadii.ArmyVisionRadius(domainArmy.Stacks, ravens);
            armyRadii[armyEntity.Id] = armyRadius;
            var reached = domainArmy.HexesReachedBy(domainArmy.HomeSpot, gameNow);
            foreach (var hex in reached)
            {
                armyHexes.Add((hex, armyRadius));
            }

            // The last hex reached is where the army stands now: what it sees right now.
            liveArmyDiscs.Add(new ExploredDisc(reached[^1], armyRadius));
        }

        discs.AddRange(armyHexes.Select(h => new ExploredDisc(h.Hex, h.Radius)));
        return new RealmVision(sources, discs, liveArmyDiscs, armyRadii);
    }
}
