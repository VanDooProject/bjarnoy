using System.Collections.Concurrent;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// The ground a realm's claim discs can cover (<see cref="RealmClaims"/>, <c>docs/design/combat.md</c>): an island's land and lakes,
/// and its coastal ring (sea with a land neighbour). Open sea is never covered, so it is never held, never stored and never drawn.
/// </summary>
public interface IClaimGround
{
    /// <summary>Whether a claim disc covers <paramref name="hex"/>.</summary>
    bool Claimable(HexCoord hex);
}

/// <summary>Ready-made <see cref="IClaimGround"/>s.</summary>
public static class ClaimGround
{
    /// <summary>Every hex is claimable: for callers and tests that have no terrain.</summary>
    public static IClaimGround Everywhere { get; } = new AllGround();

    /// <summary>
    /// Land (<see cref="TerrainExtensions.IsLand"/>, the notion building placement uses), the island's lakes, and sea with at least one
    /// land neighbour.
    /// Islands are generated at least <c>IslandMinGap</c> hexes apart and claim radii stay well below it, so a land hex inside a disc
    /// always belongs to the realm's own island. Remembers what it has answered and is safe to share between threads, so one instance
    /// can serve every resolve of a world while its terrain stays the same.
    /// </summary>
    public static IClaimGround FromTerrain(Func<HexCoord, Terrain> terrainAt) => new TerrainGround(terrainAt);

    private sealed class AllGround : IClaimGround
    {
        public bool Claimable(HexCoord hex) => true;
    }

    private sealed class TerrainGround(Func<HexCoord, Terrain> terrainAt) : IClaimGround
    {
        private readonly ConcurrentDictionary<HexCoord, Terrain> _terrain = new();
        private readonly ConcurrentDictionary<HexCoord, bool> _claimable = new();
        private readonly Lock _sample = new();

        public bool Claimable(HexCoord hex) =>
            _claimable.TryGetValue(hex, out var known) ? known : _claimable[hex] = !IsSea(hex) || hex.Neighbours().Any(IsLand);

        private bool IsLand(HexCoord hex) => TerrainOf(hex).IsLand();

        private bool IsSea(HexCoord hex) => TerrainOf(hex).IsSea();

        private Terrain TerrainOf(HexCoord hex)
        {
            if (_terrain.TryGetValue(hex, out var terrain))
            {
                return terrain;
            }

            // The sampler is not made for concurrent use; a miss is rare once a world's claimed ground has been asked once.
            lock (_sample)
            {
                if (!_terrain.TryGetValue(hex, out terrain))
                {
                    terrain = terrainAt(hex);
                    _terrain[hex] = terrain;
                }
            }

            return terrain;
        }
    }
}
