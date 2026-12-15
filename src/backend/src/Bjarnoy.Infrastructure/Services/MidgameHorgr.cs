using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Places a world's hörgr when its midgame starts (<c>docs/design/runes.md</c>, "Hörgr"): reads what stands in the world right now,
/// hands it to <see cref="HorgrPlacement"/> and returns the rows to store.
/// </summary>
public static class MidgameHorgr
{
    /// <summary>
    /// The hörgr of <paramref name="world"/> as new rows (not yet added to the context). Islands that are wasted are left out (they
    /// are the endgame). A hex is free for a hörgr when it is land the camp generator also counts as ground (grass, forest, sand,
    /// mountain) and holds no building or building order, no camp, no giant, no river, no bog, no inland lake and is not a start
    /// position of its island.
    /// </summary>
    public static async Task<IReadOnlyList<HorgrEntity>> PlaceAsync(
        WorldDbContext db, WorldEntity world, IReadOnlyList<IslandSettlementState> states, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(world);
        ArgumentNullException.ThrowIfNull(states);

        var copies = world.RuneCopies ?? RuneWorldSettings.MinCopies;
        var stateById = states.ToDictionary(s => s.Id);

        var built = new HashSet<HexCoord>();
        foreach (var b in await db.PlacedBuildings.AsNoTracking()
                     .Where(b => b.Island!.WorldId == world.Id)
                     .Select(b => new { b.Q, b.R })
                     .ToListAsync(cancellationToken).ConfigureAwait(false))
        {
            built.Add(new HexCoord(b.Q, b.R));
        }

        foreach (var o in await db.BuildOrders.AsNoTracking()
                     .Where(o => o.Settlement!.WorldId == world.Id)
                     .Select(o => new { o.Q, o.R })
                     .ToListAsync(cancellationToken).ConfigureAwait(false))
        {
            built.Add(new HexCoord(o.Q, o.R));
        }

        var islands = await db.Islands.AsNoTracking()
            .Where(i => i.WorldId == world.Id && !i.IsWasted)
            .OrderBy(i => i.Index)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var sampler = new TerrainSampler(world.ToGenerationOptions());
        var input = new List<HorgrIsland>(islands.Count);
        foreach (var island in islands)
        {
            if (!stateById.TryGetValue(island.Id, out var state))
            {
                continue;
            }

            input.Add(new HorgrIsland(
                island.Id, island.Index, state.Free, state.FreeLandShare,
                FreeHexes(island, sampler.TerrainAt, built)));
        }

        var placed = HorgrPlacement.Place(input, copies, world.Seed);
        return [.. placed.Select(h => new HorgrEntity
        {
            WorldId = world.Id,
            IslandId = h.IslandId,
            Q = h.Coord.Q,
            R = h.Coord.R,
            Rune = h.Rune,
            State = HorgrState.Sleeping,
            CreatedAt = now,
            StateChangedAt = now,
        })];
    }

    /// <summary>The land hexes of <paramref name="island"/> a hörgr may stand on, in a stable order.</summary>
    internal static List<HexCoord> FreeHexes(IslandEntity island, Func<HexCoord, Terrain> terrainOf, IReadOnlySet<HexCoord> built)
    {
        var blocked = new HashSet<HexCoord>(built);
        foreach (var giant in island.Giants)
        {
            blocked.UnionWith(Giant.Footprint(new HexCoord(giant.Q, giant.R)));
        }

        blocked.UnionWith(island.Camps.Select(c => new HexCoord(c.Q, c.R)));
        blocked.UnionWith(island.RiverTiles.Select(t => new HexCoord(t.Q, t.R)));
        blocked.UnionWith(island.BogTiles.Select(t => new HexCoord(t.Q, t.R)));
        blocked.UnionWith(island.InlandLakeTiles.Select(t => new HexCoord(t.Q, t.R)));
        blocked.UnionWith(island.StartPositions.Select(p => new HexCoord(p.Q, p.R)));

        return [.. LandOf(new HexCoord(island.CentreQ, island.CentreR), terrainOf)
            .Where(h => !blocked.Contains(h) && terrainOf(h) is Terrain.Grass or Terrain.Forest or Terrain.Sand or Terrain.Mountain)
            .OrderBy(h => h.Q).ThenBy(h => h.R)];
    }

    /// <summary>
    /// Every land hex connected to <paramref name="start"/> by the seed's terrain: the flood fill the world generator used to find the
    /// island, run again from its centre because an island's hexes are not stored.
    /// </summary>
    internal static HashSet<HexCoord> LandOf(HexCoord start, Func<HexCoord, Terrain> terrainOf)
    {
        var land = new HashSet<HexCoord>();
        if (!terrainOf(start).IsLand())
        {
            return land;
        }

        var pending = new Stack<HexCoord>();
        land.Add(start);
        pending.Push(start);
        var sea = new HashSet<HexCoord>();
        while (pending.TryPop(out var coord))
        {
            foreach (var neighbour in coord.Neighbours())
            {
                if (land.Contains(neighbour) || sea.Contains(neighbour))
                {
                    continue;
                }

                if (!terrainOf(neighbour).IsLand())
                {
                    sea.Add(neighbour);
                    continue;
                }

                land.Add(neighbour);
                pending.Push(neighbour);
            }
        }

        return land;
    }
}
