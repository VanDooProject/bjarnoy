namespace Bjarnoy.Domain.World;

/// <summary>A single classified hex, with the rendering facts derived alongside its terrain.</summary>
public readonly record struct GeneratedTile(
    HexCoord Coord,
    Terrain Terrain,
    bool IsCoastalWater,
    TileOrientation Orientation,
    int Variant);

/// <summary>
/// A connected landmass found in a generated world, with the facts about it that
/// a client cannot derive from the seed on its own.
/// </summary>
public sealed record GeneratedIsland
{
    /// <summary>
    /// Stable index within the world, assigned in a deterministic scan order so
    /// the same seed always numbers islands the same way.
    /// </summary>
    public required int Index { get; init; }

    public required string Name { get; init; }

    /// <summary>Every land hex of this island.</summary>
    public required IReadOnlyList<HexCoord> Tiles { get; init; }

    /// <summary>
    /// The hex nearest the island's average position — what the world map points
    /// a label at, and what fleet travel times are measured between.
    /// </summary>
    public required HexCoord Centre { get; init; }

    /// <summary>
    /// Buildable plots for founding a first settlement, best first. Empty for an
    /// island whose terrain never satisfies the rules.
    /// </summary>
    public required IReadOnlyList<HexCoord> StartPositions { get; init; }

    /// <summary>
    /// This island's rivers, one entry per river tile. Empty for an island
    /// with no qualifying mountain cluster. See <see cref="RiverGenerator"/>
    /// and <c>docs/design/river-generation.md</c>.
    /// </summary>
    public required IReadOnlyList<RiverTile> RiverTiles { get; init; }

    /// <summary>
    /// This island's 7-hex giant features, best-scored first. Empty for an
    /// island too small to qualify (<see cref="GiantGenerator.SmallIslandGiantThreshold"/>).
    /// See <see cref="GiantGenerator"/> and the territory rule in
    /// <c>Bjarnoy.Domain.Buildings.Territory</c>.
    /// </summary>
    public required IReadOnlyList<Giant> Giants { get; init; }

    /// <summary>
    /// This island's bogland: moss, lakes with a river through them, shores, creeks and mouths (one entry per hex; a
    /// lake tile is <see cref="Terrain.Lake"/>, every other entry <see cref="Terrain.Bog"/>), plus the tiles of any enclosed sea
    /// pocket turned into a lake (a pocket the bog did not fill is in <see cref="InlandLakeTiles"/>). Empty for an island with no room for a bog. See <see cref="BogGenerator"/> and
    /// <c>docs/design/bog.md</c>.
    /// </summary>
    public IReadOnlyList<BogTile> BogTiles { get; init; } = [];

    /// <summary>
    /// The water this island encloses that is not a bog lake (<see cref="Terrain.InlandLake"/>): an enclosed sea pocket the
    /// bog did not fill, sorted by (Q, R). Not sea (no ship), not land. Wasted islands list all of their enclosed water.
    /// </summary>
    public IReadOnlyList<HexCoord> InlandLakeTiles { get; init; } = [];

    /// <summary>
    /// Mountain generation version 2: every spring tile that starts one of this island's rivers, with the peak plan's spring
    /// slot (its look and edge) it sits on. Empty on version 1 and on wasted islands.
    /// </summary>
    public IReadOnlyDictionary<HexCoord, Peaks.PeakSpring> PeakSprings { get; init; } = new Dictionary<HexCoord, Peaks.PeakSpring>();

    /// <summary>
    /// This island's wildlife camps. Empty for an island with no tile a camp can stand on.
    /// See <see cref="CampGenerator"/> and <c>docs/design/wildlife-camps.md</c>.
    /// </summary>
    public IReadOnlyList<Camp> Camps { get; init; } = [];

    /// <summary>
    /// The Utgard wall rings around a wasted island's Utgard (none, one or two rings; inner ring level 2, outer level 1).
    /// Empty for every green island and for a wasted island without Utgard. See <see cref="EndgameGenerator"/> and
    /// <c>docs/design/endgame.md</c>.
    /// </summary>
    public IReadOnlyList<UtgardWall> UtgardWalls { get; init; } = [];

    /// <summary>This wasted island's Jötun watchtowers. Empty like <see cref="UtgardWalls"/>.</summary>
    public IReadOnlyList<JotunTower> JotunTowers { get; init; } = [];

    /// <summary>
    /// True for an island generated from the wasted-island terrain layer
    /// (see <see cref="TerrainSampler.WastedTerrainAt"/>): hidden as sea
    /// until the world's endboss triggers, no start positions, its rivers
    /// (if any) are lava streams and its "shrine" giant is
    /// <see cref="GiantGenerator.UtgardFamily"/> rather than
    /// <see cref="GiantGenerator.ShrineFamily"/>. False for an ordinary
    /// green island.
    /// </summary>
    public bool IsWasted { get; init; }

    public int TileCount => Tiles.Count;
}

/// <summary>The result of generating a world: its islands and the sea they sit in.</summary>
public sealed record GeneratedWorld
{
    public required WorldGenerationOptions Options { get; init; }

    public required IReadOnlyList<GeneratedIsland> Islands { get; init; }

    /// <summary>Total land hexes across all islands, discarded ones included.</summary>
    public required int LandTileCount { get; init; }
}
