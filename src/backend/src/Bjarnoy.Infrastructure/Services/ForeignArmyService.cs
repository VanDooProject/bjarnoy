using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.World;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// A foreign army a viewer sees marching: where it stands and the short stretch of its route ahead — its exact unit stacks, and nothing of its mission, target,
/// provisions or the part of the route behind it.
/// </summary>
/// <param name="UserId">The owner's account, for working out how it stands to the viewer; never sent to the viewer.</param>
/// <param name="SharedVisionRadius">
/// How far the army sees (<see cref="FogVisionRadii.ArmyVisionRadius"/>, Odin's Ravens of its home included) when its owner shares vision with
/// the viewer (a guildmate, <c>docs/design/map-fog-v2.md</c> §1a), so the viewer's live fog can open around it; null for everyone else.
/// </param>
public sealed record ForeignArmy(Guid Id, Guid? SettlementId, Guid UserId, bool IsFleet, HexCoord Position, ForeignRouteStretch Stretch,
    IReadOnlyList<UnitStack> Stacks, int? SharedVisionRadius = null);

/// <summary>
/// "Foreign armies in sight" (<c>docs/design/map-fog-v2.md</c> §1g): the marching armies of other players that stand inside the
/// viewer's sight right now (<see cref="ExploredArea.SightDiscs"/>), each reduced to <see cref="ForeignRouteStretch"/>.
/// Armies at home or standing as a guest garrison are never listed.
/// </summary>
public sealed class ForeignArmyService(WorldDbContext dbContext, ExploredAreaService exploredArea)
{
    private readonly WorldDbContext _dbContext = dbContext;
    private readonly ExploredAreaService _exploredArea = exploredArea;

    public async Task<IReadOnlyList<ForeignArmy>> GetAsync(
        Guid worldId, string viewerOwnerId, DateTimeOffset gameNow, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(viewerOwnerId);

        var area = await _exploredArea.GetAsync(worldId, viewerOwnerId, persist: false, cancellationToken).ConfigureAwait(false);
        if (area is null)
        {
            return [];
        }

        var sight = area.SightDiscs;
        if (ArmyRouteBox.Around(sight) is not { } sightBox)
        {
            return [];
        }

        // Only armies whose route comes near the viewer's sight: the rest of the world's armies cannot stand in it.
        var candidates = await _dbContext.Armies
            .AsNoTracking()
            .Include(a => a.Stacks)
            .Where(a => !a.AtHome && !a.IsSupporting && a.WorldId == worldId && a.OwnerId != viewerOwnerId)
            .Where(sightBox.Touches())
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        // Only a guildmate's army lifts the viewer's fog, so only their home settlements are loaded (for Odin's Ravens).
        var mateSettlementIds = candidates
            .Where(a => a.SettlementId is not null && area.MemberOwnerIds.Contains(a.OwnerId))
            .Select(a => a.SettlementId!.Value)
            .Distinct()
            .ToList();
        var mateRavens = mateSettlementIds.Count == 0
            ? []
            : (await _dbContext.Settlements
                .AsNoTracking()
                .Include(s => s.Buildings)
                .Where(s => mateSettlementIds.Contains(s.Id))
                .ToListAsync(cancellationToken).ConfigureAwait(false))
                .ToDictionary(s => s.Id, s => s.ToDomain().VisionBonusRings);

        var seen = new List<ForeignArmy>();
        foreach (var entity in candidates)
        {
            var domain = entity.ToDomain();
            if (domain.Location is not ArmyLocation.InTransit transit)
            {
                continue;
            }

            var position = transit.Movement.PositionAt(gameNow);
            if (!Sight.Contains(sight, position))
            {
                continue;
            }

            var stretch = ForeignRouteStretch.Clip(transit.Movement, gameNow, hex => Sight.Contains(sight, hex));
            int? sharedVision = null;
            if (area.MemberOwnerIds.Contains(entity.OwnerId))
            {
                // An army without a home has no Odin's Ravens behind it.
                var ravens = entity.SettlementId is { } home && mateRavens.TryGetValue(home, out var rings) ? rings : 0;
                sharedVision = FogVisionRadii.ArmyVisionRadius(domain.Stacks, ravens);
            }

            seen.Add(new ForeignArmy(
                entity.Id, entity.SettlementId, entity.UserId, domain.IsFleet, position, stretch, domain.Stacks, sharedVision));
        }

        return seen;
    }
}
