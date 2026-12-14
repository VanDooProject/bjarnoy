using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// The ground a realm's claim discs can cover (<see cref="RealmClaims"/>, <c>docs/design/combat.md</c>): an island's land and its
/// coastal ring (water with a land neighbour). Open sea is never covered, so it is never held, never stored and never drawn.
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
    /// Land (<see cref="TerrainExtensions.IsLand"/>, the notion building placement uses) and water with at least one land neighbour.
    /// Islands are generated at least <c>IslandMinGap</c> hexes apart and claim radii stay well below it, so a land hex inside a disc
    /// always belongs to the realm's own island. Remembers what it has answered: made per resolve, not shared between threads.
    /// </summary>
    public static IClaimGround FromTerrain(Func<HexCoord, Terrain> terrainAt) => new TerrainGround(terrainAt);

    private sealed class AllGround : IClaimGround
    {
        public bool Claimable(HexCoord hex) => true;
    }

    private sealed class TerrainGround(Func<HexCoord, Terrain> terrainAt) : IClaimGround
    {
        private readonly Dictionary<HexCoord, bool> _land = [];
        private readonly Dictionary<HexCoord, bool> _claimable = [];

        public bool Claimable(HexCoord hex)
        {
            if (_claimable.TryGetValue(hex, out var known))
            {
                return known;
            }

            var result = IsLand(hex) || hex.Neighbours().Any(IsLand);
            _claimable[hex] = result;
            return result;
        }

        private bool IsLand(HexCoord hex)
        {
            if (!_land.TryGetValue(hex, out var land))
            {
                _land[hex] = land = terrainAt(hex).IsLand();
            }

            return land;
        }
    }
}
