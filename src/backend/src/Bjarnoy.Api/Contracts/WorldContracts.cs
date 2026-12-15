using System.ComponentModel.DataAnnotations;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Palisades;
using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;

namespace Bjarnoy.Api.Contracts;

/// <param name="Seed">
/// Omit to have one drawn at random. The seed is the world: with the generation
/// constants it is enough to reproduce every hex of terrain.
/// </param>
/// <param name="Generation">
/// Overrides for the island/mountain generation constants — any field left
/// <see langword="null"/> keeps the library default (see
/// <see cref="WorldGenerationSettingsOverrides"/>). Omit entirely for the default world.
/// </param>
public sealed record CreateWorldRequest(
    [property: Required, MinLength(3), MaxLength(100)] string Name,
    int? Seed = null,
    [property: Range(1, WorldGenerationOptions.MaxRadius)] int Radius = 4000,
    [property: Range(1, 100000)] int MaxPlayers = 500,
    WorldGenerationSettingsOverrides? Generation = null);

public sealed record WorldResponse(
    Guid Id,
    string Name,
    int Seed,
    int Radius,
    int MaxPlayers,
    string Status,
    int IslandCount,
    DateTimeOffset CreatedAt,
    bool Joinable,
    string JoinableReason,
    DateTimeOffset? StartsAt,
    bool EndbossTriggered,
    bool FrozenIslesEnabled,
    string MountainStyle,
    double SpeedFactor,
    WorldGenerationResponse Generation,
    WorldMovementResponse Movement)
{
    public static WorldResponse From(WorldEntity world, int islandCount, int playerCount, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(world);

        var joinability = world.DetermineJoinability(playerCount, now);

        return new WorldResponse(
            world.Id,
            world.Name,
            world.Seed,
            world.Radius,
            world.MaxPlayers,
            world.Status.ToString().ToLowerInvariant(),
            islandCount,
            world.CreatedAt,
            joinability.Joinable,
            joinability.Reason.ToString().ToLowerInvariant(),
            world.StartsAt,
            world.EndbossTriggeredAt is not null,
            world.FrozenIslesEnabled,
            world.MountainStyle.ToWireName(),
            world.SpeedFactor,
            WorldGenerationResponse.From(world.ToGenerationOptions()),
            WorldMovementResponse.Current);
    }
}

/// <summary>
/// A world as offered to a player choosing where to join (the "join another
/// world" flow) — deliberately narrower than <see cref="WorldResponse"/>: no
/// seed, generation parameters, or radius, since none of that is map-reproducing
/// data a player picking a world from a list needs, and handing it out would
/// let a client precompute the whole map before ever landing on it.
/// </summary>
/// <param name="Hidden">The world is hidden from players; only admins are sent hidden worlds, so it is only ever true for them.</param>
/// <param name="FreeSlots"><c>max(0, MaxPlayers - PlayerCount)</c> — what the picker actually needs to show, without making every caller re-derive it.</param>
public sealed record JoinableWorldResponse(
    Guid Id,
    string Name,
    int PlayerCount,
    int MaxPlayers,
    int FreeSlots,
    bool Joinable,
    string JoinableReason,
    DateTimeOffset? StartsAt,
    double SpeedFactor,
    DateTimeOffset CreatedAt,
    string Status,
    bool Hidden)
{
    public static JoinableWorldResponse From(WorldEntity world, int playerCount, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(world);

        var joinability = world.DetermineJoinability(playerCount, now);

        return new JoinableWorldResponse(
            world.Id,
            world.Name,
            playerCount,
            world.MaxPlayers,
            Math.Max(0, world.MaxPlayers - playerCount),
            joinability.Joinable,
            joinability.Reason.ToString().ToLowerInvariant(),
            world.StartsAt,
            world.SpeedFactor,
            world.CreatedAt,
            world.Status.ToString().ToLowerInvariant(),
            world.Hidden);
    }
}

/// <summary>
/// The minimal public listing for <c>GET /api/v1/worlds</c> — world creation
/// moved to admin-only, so the old listing reusing <see cref="WorldResponse"/>
/// (the very shape that carried seed/radius/generation to any anonymous
/// caller) stopped making sense. Same idea as <see cref="JoinableWorldResponse"/>,
/// one level up: a player choosing which world to look at needs its name,
/// whether it's open, and how full it is — nothing that would let a client
/// precompute its map. <c>GET /worlds/{worldId}</c> (<see cref="WorldResponse"/>)
/// is still where the game client fetches the full config once a world is
/// actually picked.
/// </summary>
public sealed record WorldSummaryResponse(
    Guid Id,
    string Name,
    string Status,
    bool Joinable,
    string JoinableReason,
    int PlayerCount,
    int MaxPlayers,
    int FreeSlots,
    DateTimeOffset? StartsAt)
{
    public static WorldSummaryResponse From(WorldEntity world, int playerCount, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(world);

        var joinability = world.DetermineJoinability(playerCount, now);

        return new WorldSummaryResponse(
            world.Id,
            world.Name,
            world.Status.ToString().ToLowerInvariant(),
            joinability.Joinable,
            joinability.Reason.ToString().ToLowerInvariant(),
            playerCount,
            world.MaxPlayers,
            Math.Max(0, world.MaxPlayers - playerCount),
            world.StartsAt);
    }
}

/// <summary>
/// Whether the requesting owner already has a settlement in a given world —
/// the "join another world" flow's per-world check before offering a plot.
/// </summary>
/// <param name="SettlementId">
/// Null when this owner has no settlement in this world; a non-null value
/// (with <see cref="SettlementName"/> also set) means they do.
/// </param>
public sealed record WorldMembershipResponse(Guid WorldId, string? SettlementId, string? SettlementName);

/// <summary>
/// The generation constants a world was created with (issue #159 part B) — a
/// world's <see cref="Bjarnoy.Domain.World.WorldGenerationOptions"/>, projected
/// so the client can mirror the exact terrain the server paths over instead of
/// the hardcoded module constants <c>lib/map/worldGenerator.ts</c> used before
/// this, which silently went stale for any world reseeded with non-default
/// options (<c>POST /api/v1/admin/worlds/{id}/preview-seed</c>).
/// </summary>
public sealed record WorldGenerationResponse(
    int WorldRadius,
    int IslandCellSize,
    double IslandChance,
    double IslandMaxReach,
    double IslandMinGap,
    double IslandMinWidth,
    double IslandMaxWidth,
    int IslandMinSegments,
    int IslandMaxSegments,
    double IslandMinElongation,
    double IslandMaxElongation,
    double IslandMinBend,
    double IslandMaxBend,
    double IslandCoastWarp,
    double IslandCoastWarpScale,
    double IslandCoastNoise,
    double IslandCoastNoiseScale,
    double IslandSmallShare,
    double IslandLargeShare,
    double BeachThreshold,
    double MountainThreshold,
    double MountainRockiness,
    double ForestRockiness,
    int GenerationVersion,
    int BogReach,
    int BogGuaranteeMinTiles)
{
    public static WorldGenerationResponse From(WorldGenerationOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        return new WorldGenerationResponse(
            options.Radius,
            options.IslandCellSize,
            options.IslandChance,
            options.IslandMaxReach,
            options.IslandMinGap,
            options.IslandMinWidth,
            options.IslandMaxWidth,
            options.IslandMinSegments,
            options.IslandMaxSegments,
            options.IslandMinElongation,
            options.IslandMaxElongation,
            options.IslandMinBend,
            options.IslandMaxBend,
            options.IslandCoastWarp,
            options.IslandCoastWarpScale,
            options.IslandCoastNoise,
            options.IslandCoastNoiseScale,
            options.IslandSmallShare,
            options.IslandLargeShare,
            options.BeachThreshold,
            options.MountainThreshold,
            options.MountainRockiness,
            options.ForestRockiness,
            options.GenerationVersion,
            options.BogReach,
            options.BogGuaranteeMinTiles);
    }
}

/// <param name="Land">Per-terrain step cost for land armies, keyed by wire terrain name (see <see cref="TileResponse.Terrain"/>). <c>sea</c> is deliberately absent — impassable to land units.</param>
/// <param name="Sea">Per-terrain step cost for fleets. Only <c>sea</c> is present — every land terrain is impassable to ships.</param>
/// <param name="RiverCrossingCost">
/// Flat penalty, on top of terrain cost, for a land unit entering a river hex —
/// <see cref="HexPathfinder.RiverCrossingCost"/>. Not world-specific, but sent
/// here rather than hardcoded client-side so the two cost models cannot drift
/// apart silently (issue #159 part B).
/// </param>
public sealed record WorldMovementResponse(
    IReadOnlyDictionary<string, double> Land,
    IReadOnlyDictionary<string, double> Sea,
    double RiverCrossingCost)
{
    public static readonly WorldMovementResponse Current = new(
        HexPathfinder.LandTerrainCostByName,
        HexPathfinder.SeaTerrainCostByName,
        HexPathfinder.RiverCrossingCost);
}

/// <summary>
/// One island as <c>GET /worlds/{id}/islands</c> lists it: the labels and everything that changes while the world runs (camps, walls,
/// towers). The island's terrain data — river, bog and inland-lake tiles (<see cref="IslandTerrainResponse"/>, served in chunks) and its start
/// positions (<see cref="IslandStartPositionsResponse"/>) — is big and only changes when the world is reseeded, so it has its own
/// cached endpoints.
/// </summary>
public sealed record IslandResponse(
    Guid Id,
    int Index,
    string Name,
    int Q,
    int R,
    int TileCount,
    IReadOnlyList<GiantResponse> Giants,
    bool Wasted,
    IReadOnlyList<CampResponse> Camps,
    IReadOnlyList<UtgardWallResponse> UtgardWalls,
    IReadOnlyList<JotunTowerResponse> JotunTowers,
    IReadOnlyList<HorgrResponse> Horgrs)
{
    /// <param name="island">The island summary (no terrain columns).</param>
    /// <param name="includeCamps">Whether the island's camps and sleeping hörgr ship; false answers empty lists (the island is not one the caller has seen).</param>
    /// <param name="horgrs">
    /// The island's hörgr. They ship under the camps' fog rule, except a circle with an aurora over it (and one that has woken since):
    /// the Bifröst is visible to every player of the world, fog or not (<c>runes.md</c>, "The loop" steps 1 and 2).
    /// </param>
    public static IslandResponse From(IslandSummary island, bool includeCamps = true, IReadOnlyList<HorgrEntity>? horgrs = null)
    {
        ArgumentNullException.ThrowIfNull(island);

        return new IslandResponse(
            island.Id,
            island.Index,
            island.Name,
            island.CentreQ,
            island.CentreR,
            island.TileCount,
            [.. island.Giants.Select(GiantResponse.From)],
            island.IsWasted,
            [.. (includeCamps ? island.Camps : []).Select(CampResponse.From)],
            [.. island.UtgardWalls.Select(UtgardWallResponse.From)],
            [.. island.JotunTowers.Select(JotunTowerResponse.From)],
            [.. (horgrs ?? []).Where(h => includeCamps || h.AuroraAt is not null).Select(HorgrResponse.From)]);
    }
}

/// <summary>
/// A hörgr (stone circle) of the midgame — <c>docs/design/runes.md</c>, "Hörgr" and "The loop". Where it stands, whether it sleeps,
/// and when its aurora appeared and its circle wakes. The rune it holds ships only once the circle is awake.
/// </summary>
/// <param name="State">The state's wire name: <c>sleeping</c>, <c>awake</c> or <c>empty</c>.</param>
/// <param name="AuroraAt">The game instant the aurora over the circle appeared; null while none stands over it.</param>
/// <param name="WakesAt">The game instant the circle wakes (or woke); null while no aurora stands over it.</param>
/// <param name="Rune">The rune's wire name while the circle is awake; null otherwise.</param>
public sealed record HorgrResponse(
    int Q, int R, string State, DateTimeOffset? AuroraAt, DateTimeOffset? WakesAt, string? Rune)
{
    public static HorgrResponse From(HorgrEntity horgr)
    {
        ArgumentNullException.ThrowIfNull(horgr);
        return new HorgrResponse(
            horgr.Q, horgr.R, HorgrStates.WireName(horgr.State), horgr.AuroraAt, horgr.WakesAt,
            horgr.State == HorgrState.Awake ? RuneFacts.WireName(horgr.Rune) : null);
    }
}

/// <summary>The river, bog and inland-lake tiles of one island — the same tile shapes the island list used to carry.</summary>
/// <param name="InlandLakeTiles">Enclosed water the bog did not fill (<see cref="Bjarnoy.Domain.World.Terrain.InlandLake"/>).</param>
public sealed record IslandTerrainResponse(
    Guid Id,
    IReadOnlyList<RiverTileResponse> RiverTiles,
    IReadOnlyList<BogTileResponse> BogTiles,
    IReadOnlyList<TileCoordinate> InlandLakeTiles)
{
    public static IslandTerrainResponse From(
        Guid id, IEnumerable<RiverTileRecord> riverTiles, IEnumerable<BogTileRecord> bogTiles, IEnumerable<HexPoint> inlandLakeTiles) => new(
        id,
        [.. riverTiles.Select(RiverTileResponse.From)],
        [.. bogTiles.Select(BogTileResponse.From)],
        [.. inlandLakeTiles.Select(p => new TileCoordinate(p.Q, p.R))]);
}

/// <summary>One chunk of <c>GET /worlds/{id}/terrain-chunks/{chunk}</c>: the terrain of a fixed range of islands (by <see cref="IslandResponse.Index"/> order).</summary>
public sealed record TerrainChunkResponse(int Chunk, IReadOnlyList<IslandTerrainResponse> Islands);

/// <param name="Index">The chunk's number, as used in <c>/terrain-chunks/{chunk}</c>.</param>
/// <param name="ETag">The chunk's strong entity tag; changes exactly when its content does.</param>
public sealed record TerrainChunkInfo(int Index, string ETag);

/// <summary>What <c>GET /worlds/{id}/terrain-chunks</c> answers: how many chunks the world's terrain is cut into.</summary>
/// <param name="ChunkSize">Islands per chunk (the last one may hold fewer).</param>
public sealed record TerrainChunkManifestResponse(int ChunkSize, int ChunkCount, IReadOnlyList<TerrainChunkInfo> Chunks);

/// <summary>The founding plots of one island, best first (<see cref="IslandEntity.StartPositions"/>).</summary>
public sealed record IslandStartPositionsResponse(Guid Id, IReadOnlyList<TileCoordinate> StartPositions);

/// <summary>
/// One hex of an Utgard wall ring — see <see cref="Bjarnoy.Domain.World.UtgardWall"/> and <c>docs/design/endgame.md</c>.
/// Ships with the wasted island, so it stays hidden until the endboss triggers like the island itself.
/// </summary>
/// <param name="Ring"><c>inner</c> or <c>outer</c>.</param>
/// <param name="Piece">
/// The wall piece: <c>straight180</c>, <c>bend60</c>, <c>bend120</c>, <c>gate180</c>, <c>end</c> or <c>end_coast</c> (a sea hex);
/// the atlas family is <c>utgardwall_&lt;piece&gt;</c>.
/// </param>
/// <param name="Orientation">The art file's camera wire name.</param>
/// <param name="Level">2 full, 1 damaged, 0 breached rubble.</param>
public sealed record UtgardWallResponse(int Q, int R, string Ring, string Piece, string Orientation, bool IsGate, int Level)
{
    public static UtgardWallResponse From(UtgardWallRecord wall) => FromDomain(new UtgardWall(
        new HexCoord(wall.Q, wall.R), (UtgardRing)wall.Ring, (PalisadePiece)wall.Piece, (TileOrientation)wall.Dir, wall.IsGate, wall.Level));

    public static UtgardWallResponse FromDomain(UtgardWall wall) => new(
        wall.Coord.Q,
        wall.Coord.R,
        wall.Ring == UtgardRing.Inner ? "inner" : "outer",
        PalisadeRules.FamilyOf(wall.Piece)["palisade_".Length..],
        wall.Dir.ToWireName(),
        wall.IsGate,
        wall.Level);
}

/// <summary>A Jötun watchtower — see <see cref="Bjarnoy.Domain.World.JotunTower"/>. Hidden with its wasted island until the endboss triggers.</summary>
/// <param name="Orientation">The tile's own orientation wire name.</param>
public sealed record JotunTowerResponse(int Q, int R, string Orientation)
{
    public static JotunTowerResponse From(JotunTowerRecord tower) => new(tower.Q, tower.R, ((TileOrientation)tower.Orientation).ToWireName());

    public static JotunTowerResponse FromDomain(JotunTower tower) => new(tower.Coord.Q, tower.Coord.R, tower.Orientation.ToWireName());
}

/// <summary>
/// One hex of an island's bogland — see <see cref="Bjarnoy.Domain.World.BogTile"/> and <c>docs/design/bog.md</c>. A
/// <c>lake</c> hex reads as terrain <c>lake</c>, every other kind as terrain <c>bog</c>.
/// </summary>
/// <param name="Kind">
/// <c>bog</c>, <c>lake</c>, <c>inlet</c>, <c>shore</c>, <c>half</c> (a shore with one, two or three water edges),
/// <c>mouth</c> (an inlet with a creek on the opposite edge), <c>creek</c> or <c>creekspring</c>.
/// </param>
/// <param name="InDirections">The direction a creek, mouth or spring's water comes from; empty otherwise.</param>
/// <param name="OutDirection">The direction it flows out toward, or <see langword="null"/>.</param>
/// <param name="WaterEdges">The directions of the lake neighbours of a shore or mouth, in ascending cyclic order.</param>
public sealed record BogTileResponse(
    int Q,
    int R,
    string Kind,
    IReadOnlyList<string> InDirections,
    string? OutDirection,
    IReadOnlyList<string> WaterEdges)
{
    // Indexed by BogTileKind's own int values.
    private static readonly string[] KindNames = ["bog", "lake", "inlet", "shore", "half", "mouth", "creek", "creekspring"];

    public static BogTileResponse FromDomain(BogTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        KindNames[(int)tile.Kind],
        [.. tile.InDirections.Select(d => d.ToWireName())],
        tile.OutDirection?.ToWireName(),
        [.. tile.WaterEdges.Select(d => d.ToWireName())]);

    public static BogTileResponse From(BogTileRecord tile) => new(
        tile.Q,
        tile.R,
        KindNames[tile.Kind],
        [.. tile.InDirections.Select(d => ((TileOrientation)d).ToWireName())],
        tile.OutDirection is { } outDirection ? ((TileOrientation)outDirection).ToWireName() : null,
        [.. tile.WaterEdges.Select(d => ((TileOrientation)d).ToWireName())]);
}

/// <summary>
/// A wildlife camp — see <see cref="Bjarnoy.Domain.World.Camp"/> and <c>docs/design/wildlife-camps.md</c>.
/// Spawn and render only for now; every camp is guarded.
/// </summary>
/// <param name="Family">The tile-art family, e.g. <c>"wolfden"</c>.</param>
/// <param name="Q">Hex column.</param>
/// <param name="R">Hex row.</param>
/// <param name="Level">Rolled at spawn, 1 to 5; sets <paramref name="GuardRange"/>.</param>
/// <param name="Orientation">The tile's own orientation wire name (a bearrapids camp follows its river).</param>
/// <param name="Strong">Whether the camp will block towers once camp gameplay lands.</param>
/// <param name="GuardRange">How many hex steps around the camp it guards.</param>
public sealed record CampResponse(string Family, int Q, int R, int Level, string Orientation, bool Strong, int GuardRange)
{
    public static CampResponse From(CampRecord camp) => FromDomain(new Camp(
        new HexCoord(camp.Q, camp.R), camp.Family, camp.Level, (TileOrientation)camp.Orientation));

    public static CampResponse FromDomain(Camp camp) => new(
        camp.Family,
        camp.Coord.Q,
        camp.Coord.R,
        camp.Level,
        camp.Orientation.ToWireName(),
        camp.Strong,
        camp.GuardRange);
}

/// <summary>A 7-hex giant feature — see <see cref="Bjarnoy.Domain.World.Giant"/> and the territory rule.</summary>
/// <param name="Family">The tile-art family it renders as, e.g. <c>"giantmountain"</c>.</param>
/// <param name="Q">Anchor hex column.</param>
/// <param name="R">Anchor hex row.</param>
/// <param name="Orientation">
/// The anchor tile's own orientation, as the wire name <see cref="TileOrientationExtensions.ToWireName"/>
/// produces elsewhere (e.g. <c>"E"</c>, <c>"NE"</c>) — the footprint's other 6 hexes render as plain terrain.
/// </param>
public sealed record GiantResponse(string Family, int Q, int R, string Orientation)
{
    public static GiantResponse From(GiantRecord giant) => new(
        giant.Family,
        giant.Q,
        giant.R,
        ((TileOrientation)giant.Orientation).ToWireName());

    public static GiantResponse FromDomain(Giant giant) => new(
        giant.Family,
        giant.Anchor.Q,
        giant.Anchor.R,
        giant.Orientation.ToWireName());
}

public sealed record TileCoordinate(int Q, int R);

/// <summary>
/// The plot a landing-page visitor is offered right now — see
/// <c>PlotReservationService</c>. Never carries an owner id, IP, or anyone
/// else's reservation: only the requesting visitor's own pinned plot and
/// advisory alternatives.
/// </summary>
/// <param name="Reserved">
/// Whether this plot is exclusively held for the requester right now (it
/// may not be, e.g. an abuse cap was hit or the world isn't joinable) — a
/// visitor can always still attempt to found on <see cref="Plot"/> either
/// way, and <c>FoundAsync</c>'s own checks are the real authority.
/// </param>
/// <param name="IslandSettlements">
/// The settlements already standing on <see cref="IslandId"/> — who this
/// visitor's would-be neighbours are. Replaces the pre-founding, world-wide
/// settlement list <c>GET /worlds/{worldId}/settlements</c> used to hand
/// every anonymous caller before that endpoint became fog-gated: a visitor
/// choosing a plot still needs to see the island they're actually looking
/// at, just not every settlement in the world.
/// </param>
public sealed record PlotSuggestionResponse(
    Guid IslandId,
    TileCoordinate Plot,
    IReadOnlyList<TileCoordinate> Alternatives,
    bool Reserved,
    DateTimeOffset? ReservedUntil,
    IReadOnlyList<SettlementSummary> IslandSettlements);

/// <param name="Shape">One of <c>spring</c>, <c>straight</c>, <c>bend</c>, <c>confluence</c>, <c>mouth</c>, <c>bend60</c>.</param>
/// <param name="InDirections">
/// The orientations (<c>E</c>/<c>NE</c>/<c>NW</c>/<c>W</c>/<c>SW</c>/<c>SE</c>) this tile's river
/// flows in from — empty for a spring, two entries for a confluence, one otherwise.
/// </param>
/// <param name="OutDirection">
/// The orientation this tile's river flows out toward, or <see langword="null"/> for a mouth (or
/// a confluence that's also a river's mouth).
/// </param>
/// <param name="Width">
/// <c>river</c>, <c>stream</c> (stream width on every edge) or <c>widen</c> (stream in, river out).
/// </param>
public sealed record RiverTileResponse(
    int Q,
    int R,
    string Shape,
    IReadOnlyList<string> InDirections,
    string? OutDirection,
    string Width = "river")
{
    // Indexed by RiverWidth's int values: what river width the hex is drawn at.
    private static readonly string[] WidthNames = ["river", "stream", "widen", "riverstream"];

    // Indexed by RiverTileShape's own int values — bend60 sits last (not next
    // to bend) because RiverTileShape.Bend60's doc comment explains why it
    // was appended rather than inserted.
    private static readonly string[] ShapeNames = ["spring", "straight", "bend", "confluence", "mouth", "bend60"];

    /// <summary>
    /// The domain's own <see cref="RiverTile"/>, for a map that was generated
    /// but never stored (the admin seed preview, issue #133) and so has no
    /// <see cref="RiverTileRecord"/> row to read from.
    /// </summary>
    public static RiverTileResponse FromDomain(RiverTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        ShapeNames[(int)tile.Shape],
        [.. tile.InDirections.Select(d => d.ToWireName())],
        tile.OutDirection?.ToWireName(),
        WidthNames[(int)tile.Width]);

    public static RiverTileResponse From(RiverTileRecord tile) => new(
        tile.Q,
        tile.R,
        ShapeNames[tile.Shape],
        [.. tile.InDirections.Select(d => ((TileOrientation)d).ToWireName())],
        tile.OutDirection is { } outDirection ? ((TileOrientation)outDirection).ToWireName() : null,
        WidthNames[tile.Width]);
}

/// <param name="Terrain">
/// One of <c>sea</c>, <c>sand</c>, <c>grass</c>, <c>forest</c>, <c>mountain</c>, <c>bog</c>, <c>lake</c> —
/// the frontend's terrain names.
/// </param>
/// <param name="IsCoastalWater">Sea that borders land — the ring a coastal-water sprite belongs on.</param>
/// <param name="Orientation">One of <c>E</c>, <c>NE</c>, <c>NW</c>, <c>W</c>, <c>SW</c>, <c>SE</c> — which art-pack rotation to render.</param>
/// <param name="Variant">Which numbered variant of this terrain's tile art to use.</param>
public sealed record TileResponse(int Q, int R, string Terrain, bool IsCoastalWater, string Orientation, int Variant)
{
    public static TileResponse From(GeneratedTile tile) =>
        new(
            tile.Coord.Q,
            tile.Coord.R,
            tile.Terrain.ToWireName(),
            tile.IsCoastalWater,
            tile.Orientation.ToWireName(),
            tile.Variant);
}

/// <summary>
/// One chunk of the fog mask (map-fog-v2.md §3).
/// </summary>
/// <param name="Cu">Chunk column, <c>floor(texelU / ChunkSize)</c>.</param>
/// <param name="Cv">Chunk row, <c>floor(texelV / ChunkSize)</c>.</param>
/// <param name="Version">
/// Changes exactly when this chunk's pixels would; <c>"0"</c> for an empty
/// chunk. Lets the client skip decoding a chunk it already holds.
/// </param>
/// <param name="Png">
/// Base64 of a <c>ChunkSize</c> x <c>ChunkSize</c> RGBA8 PNG (R = unknown
/// ramp, G = out-of-sight ramp, B = noise seed — §2.2), or <c>null</c> for an
/// empty chunk: fully unknown, nothing explored and no vision source in
/// reach, so nothing is encoded or sent.
/// </param>
public sealed record FogChunkResponse(int Cu, int Cv, string Version, string? Png);

/// <summary>
/// <c>GET /worlds/{id}/fog-chunks</c>: every chunk of the requested inclusive
/// rectangle, row-major (<c>cv</c> outer, <c>cu</c> inner). JSON with
/// base64 PNGs rather than a bespoke binary framing: a chunk PNG is a few
/// hundred bytes to a few KB, the batch is a few dozen chunks, and the
/// base64 overhead is dwarfed by not needing a second parser on either side.
/// </summary>
/// <param name="ChunkSize">Texels per chunk edge; the client refuses a value it wasn't built for.</param>
public sealed record FogChunksResponse(
    int ChunkSize,
    int CuMin,
    int CuMax,
    int CvMin,
    int CvMax,
    IReadOnlyList<FogChunkResponse> Chunks)
{
    public static FogChunksResponse From(int cuMin, int cuMax, int cvMin, int cvMax, IReadOnlyList<FogChunk> chunks)
    {
        ArgumentNullException.ThrowIfNull(chunks);

        return new FogChunksResponse(
            FogChunkLayout.ChunkSize,
            cuMin,
            cuMax,
            cvMin,
            cvMax,
            [.. chunks.Select(c => new FogChunkResponse(
                c.Coord.U, c.Coord.V, c.Version, c.Png is null ? null : Convert.ToBase64String(c.Png)))]);
    }
}

/// <summary>
/// <c>GET /worlds/{id}/fog-overview</c>: the whole world's coarse fog mask (map-fog-v2.md §3, "Overview"), one
/// overview texel per <paramref name="Factor"/> x <paramref name="Factor"/> block of detailed texels.
/// </summary>
/// <param name="Factor">Detailed texels per overview texel, per axis.</param>
/// <param name="MinU">Detailed-texel u of the grid's left edge.</param>
/// <param name="MinV">Detailed-texel v of the grid's top edge.</param>
/// <param name="Width">Overview grid width in texels.</param>
/// <param name="Height">Overview grid height in texels.</param>
/// <param name="Version">Hash of every input that shapes the pixels (also the ETag).</param>
/// <param name="Png">Base64 RGBA8 PNG of <paramref name="Width"/> x <paramref name="Height"/>: R unknown, G out of sight, B 0.</param>
public sealed record FogOverviewResponse(int Factor, int MinU, int MinV, int Width, int Height, string Version, string Png);

public sealed record TileChunkResponse(
    Guid WorldId,
    int QMin,
    int QMax,
    int RMin,
    int RMax,
    IReadOnlyList<TileResponse> Tiles);

/// <summary>How many beasts of each tier stand in a camp.</summary>
public sealed record CampGarrisonResponse(int Young, int Adult, int Alpha)
{
    public static CampGarrisonResponse From(CampGarrison garrison) => new(garrison.Young, garrison.Adult, garrison.Alpha);
}

/// <summary>
/// A wildlife camp's live state at the world's game time (<c>GET /worlds/{id}/camps</c>) — see
/// <c>docs/design/wildlife-camps.md</c>, "State and API". Settled lazily from the stored snapshot; reading never writes.
/// </summary>
/// <param name="Orientation">The tile's own orientation wire name, so a client can add a camp it first learns about here.</param>
/// <param name="Level">The rolled level (sets <paramref name="GuardRange"/>).</param>
/// <param name="EffectiveLevel">Rolled level plus one per 10 clears, at most 100; what the garrison and loot scale with.</param>
/// <param name="Garrison">Beasts alive now (regrown from the snapshot).</param>
/// <param name="FullGarrison">The garrison at full strength for <paramref name="EffectiveLevel"/>.</param>
/// <param name="Empty">No beast alive now.</param>
/// <param name="CalmUntil">When the camp stops being calm; null when it is not calm now.</param>
/// <param name="Aggressive">A strong camp that is not calm and has an adult or alpha alive.</param>
/// <param name="Clears">How many times it has been cleared.</param>
/// <param name="Removed">A building stands on the hex, so the camp is off the map for as long as it stands.</param>
/// <param name="Leftover">Loot left at the camp by a carry-capped hunt.</param>
public sealed record CampStateResponse(
    int Q,
    int R,
    string Family,
    string Orientation,
    int Level,
    int EffectiveLevel,
    bool Strong,
    int GuardRange,
    CampGarrisonResponse Garrison,
    CampGarrisonResponse FullGarrison,
    bool Empty,
    DateTimeOffset? CalmUntil,
    bool Aggressive,
    int Clears,
    bool Removed,
    ResourceAmountsResponse Leftover)
{
    public static CampStateResponse From(WorldCamp worldCamp, DateTimeOffset now, RealmIndex realm)
    {
        ArgumentNullException.ThrowIfNull(worldCamp);
        ArgumentNullException.ThrowIfNull(realm);

        var camp = worldCamp.Camp;
        var state = worldCamp.State;
        var inside = realm.InsideRealm(camp.Coord);
        var effectiveLevel = state.EffectiveLevel(camp);
        var garrison = state.GarrisonAt(camp, now, inside);

        return new CampStateResponse(
            camp.Coord.Q,
            camp.Coord.R,
            camp.Family,
            camp.Orientation.ToWireName(),
            camp.Level,
            effectiveLevel,
            camp.Strong,
            camp.GuardRange,
            CampGarrisonResponse.From(garrison),
            CampGarrisonResponse.From(CampGarrison.Full(camp, effectiveLevel)),
            garrison.IsEmpty,
            state.IsCalmAt(now) ? state.CalmUntil : null,
            state.IsAggressiveAt(camp, now, inside),
            state.Clears,
            realm.HasBuilding(camp.Coord),
            ResourceAmountsResponse.From(state.Leftover));
    }
}

/// <summary>
/// One standing wall hex of another player's settlement (<c>GET /worlds/{id}/walls</c>): enough for the client to draw the
/// palisade piece, hit-test it for the siege action and tell friendly walls from hostile ones.
/// </summary>
/// <param name="Type">"palisade" or "palisadegate".</param>
/// <param name="SettlementId">The settlement the wall belongs to; null when it belongs to no one (its settlement ended with its Longhouse).</param>
/// <param name="OwnerUserId">The owning account; null for an anonymous settlement (owned by the shared abandoned user) or a wall that belongs to no one.</param>
public sealed record WallResponse(
    int Q, int R, string Type, int Level, Guid? SettlementId, Guid? OwnerUserId, bool OutsideRealm = false);

/// <summary>
/// One building of another player's settlement, standing or under construction (level 0), on a hex the caller sees, or a tower or Longhouse whose claim disc reaches ground they see (<c>GET /worlds/{id}/rival-buildings</c>).
/// </summary>
/// <param name="Type">The building's wire name.</param>
/// <param name="SettlementId">The settlement the building belongs to; null when it belongs to no one (its settlement ended with its Longhouse).</param>
/// <param name="OwnerUserId">The owning account; null for an anonymous settlement (owned by the shared abandoned user) or a building that belongs to no one.</param>
public sealed record RivalBuildingResponse(
    int Q, int R, string Type, int Level, Guid? SettlementId, Guid? OwnerUserId, bool OutsideRealm = false);

/// <summary>
/// The active build queue of one of the caller's realms (<c>GET /worlds/{id}/own-build-orders</c>), the same orders <c>GET /settlements/{id}</c> lists for it.
/// </summary>
/// <param name="SettlementId">The realm's oldest member, whose view the queue is (it merges the linked members' queues).</param>
public sealed record OwnBuildOrdersResponse(Guid SettlementId, IReadOnlyList<BuildOrderResponse> Queue);
