using System.Text.Json.Serialization;
using Bjarnoy.Api.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Contracts;

public sealed record AdminWorldResponse(
    Guid Id,
    string Name,
    string Status,
    int MaxPlayers,
    int PlayerCount,
    int FreeSpawnCount,
    int SpawnCount,
    double SpeedFactor,
    DateTimeOffset? StartsAt,
    bool JoinsClosed,
    bool FrozenIslesEnabled,
    string MountainStyle,
    string AssetPack,
    DateTimeOffset? AssetPackFrom,
    DateTimeOffset? AssetPackUntil,
    bool RenownFollowsSpeed,
    bool Hidden,
    DateTimeOffset? EndbossAt,
    DateTimeOffset? EndbossTriggeredAt,
    string RunState,
    DateTimeOffset RunStateSince,
    DateTimeOffset CreatedAt,
    int Seed,
    WorldGenerationSettingsResponse Generation,
    string? CreationError,
    int? RuneCopies,
    double? BifrostWakeIntervalHours,
    double? BifrostLeadTimeHours,
    DateTimeOffset? MidgameAt,
    DateTimeOffset? MidgameStartedAt)
{
    private static double? ToHours(long? ticks) => ticks is { } t ? TimeSpan.FromTicks(t).TotalHours : null;

    public static AdminWorldResponse From(WorldEntity world, int playerCount, SpawnCapacity spawns)
    {
        ArgumentNullException.ThrowIfNull(world);

        return new AdminWorldResponse(
            world.Id,
            world.Name,
            world.Status.ToString().ToLowerInvariant(),
            world.MaxPlayers,
            playerCount,
            spawns.Free,
            spawns.Total,
            world.SpeedFactor,
            world.StartsAt,
            world.JoinsClosed,
            world.FrozenIslesEnabled,
            world.MountainStyle.ToWireName(),
            world.AssetPack.ToWireName(),
            world.AssetPackFrom,
            world.AssetPackUntil,
            world.RenownFollowsSpeed,
            world.Hidden,
            world.EndbossAt,
            world.EndbossTriggeredAt,
            world.RunState.ToString().ToLowerInvariant(),
            world.RunStateSince,
            world.CreatedAt,
            world.Seed,
            WorldGenerationSettingsResponse.From(world.ToGenerationOptions()),
            world.CreationError,
            world.RuneCopies,
            ToHours(world.BifrostWakeIntervalTicks),
            ToHours(world.BifrostLeadTimeTicks),
            world.MidgameAt,
            world.MidgameStartedAt);
    }
}

/// <summary>
/// The world's current generation parameters (everything in
/// <see cref="WorldGenerationOptions"/> but the seed and radius, which the
/// admin UI already surfaces separately) — read-only here, so the reseed/
/// preview UI can pre-fill a form with what the world already has rather than
/// guessing the library defaults, which may not be what this particular world
/// was created with.
/// </summary>
public sealed record WorldGenerationSettingsResponse(
    int IslandCellSize,
    double IslandChance,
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
    int MinimumIslandTiles,
    double IslandMaxReach,
    double IslandMinGap,
    int GenerationVersion)
{
    public static WorldGenerationSettingsResponse From(WorldGenerationOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        return new WorldGenerationSettingsResponse(
            options.IslandCellSize,
            options.IslandChance,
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
            options.MinimumIslandTiles,
            options.IslandMaxReach,
            options.IslandMinGap,
            options.GenerationVersion);
    }
}

/// <summary>
/// The same knobs as <see cref="WorldGenerationSettingsResponse"/>, but every
/// field optional — a preview/reseed request only overrides the ones it
/// sends, leaving everything else at the world's current value (see
/// <see cref="AdminWorldEndpoints.TryBuildOptions"/>).
/// </summary>
public sealed record WorldGenerationSettingsOverrides(
    int? IslandCellSize = null,
    double? IslandChance = null,
    double? IslandMinWidth = null,
    double? IslandMaxWidth = null,
    int? IslandMinSegments = null,
    int? IslandMaxSegments = null,
    double? IslandMinElongation = null,
    double? IslandMaxElongation = null,
    double? IslandMinBend = null,
    double? IslandMaxBend = null,
    double? IslandCoastWarp = null,
    double? IslandCoastWarpScale = null,
    double? IslandCoastNoise = null,
    double? IslandCoastNoiseScale = null,
    double? IslandSmallShare = null,
    double? IslandLargeShare = null,
    double? BeachThreshold = null,
    double? MountainThreshold = null,
    double? MountainRockiness = null,
    double? ForestRockiness = null,
    int? MinimumIslandTiles = null,
    double? IslandMaxReach = null,
    double? IslandMinGap = null,
    int? GenerationVersion = null);

/// <remarks>
/// Init-only properties rather than the positional parameters this used to
/// have. A record parameter's default value is reported by reflection as
/// <c>null</c> even when its type is a struct, and OpenAPI's schema exporter
/// serialises every parameter default to emit a <c>default</c> keyword — so
/// <c>Optional&lt;DateTimeOffset?&gt; StartsAt = default</c> made it try to
/// write <c>null</c> as an <c>Optional&lt;T&gt;</c> and throw, taking the whole
/// document with it ("The JSON value could not be converted to
/// Optional`1[Nullable`1[DateTimeOffset]]"). Properties have no defaults to
/// serialise, and an omitted one still lands as <c>default</c> — which is
/// exactly "not sent". See <see cref="Optional{T}"/>.
/// </remarks>
public sealed record UpdateWorldSettingsRequest
{
    /// <summary>
    /// Omit to leave unchanged. Trimmed; must be at least 3 characters and
    /// unique among worlds when sent.
    /// </summary>
    public string? Name { get; init; }

    /// <summary>Omit to leave unchanged. Must be greater than 0 when sent.</summary>
    public double? SpeedFactor { get; init; }

    /// <summary>
    /// Omit to leave unchanged; send explicit <c>null</c> to open the world immediately.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Optional<DateTimeOffset?> StartsAt { get; init; }

    /// <summary>Omit to leave unchanged.</summary>
    public bool? JoinsClosed { get; init; }

    /// <summary>Omit to leave unchanged.</summary>
    public bool? FrozenIslesEnabled { get; init; }

    /// <summary>
    /// Omit to leave unchanged; <c>singleTile</c> or <c>peak</c>. Art only: no reseed, the terrain stays as it is.
    /// </summary>
    public string? MountainStyle { get; init; }

    /// <summary>
    /// Omit to leave unchanged; <c>default</c> or <c>snow</c>. The tile art the world is drawn with between
    /// <see cref="AssetPackFrom"/> and <see cref="AssetPackUntil"/>. Look only.
    /// </summary>
    public string? AssetPack { get; init; }

    /// <summary>Omit to leave unchanged; send explicit <c>null</c> to start at once.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Optional<DateTimeOffset?> AssetPackFrom { get; init; }

    /// <summary>
    /// Omit to leave unchanged; send explicit <c>null</c> for no end. Must be after <see cref="AssetPackFrom"/> (the
    /// world's current one if this request does not also change it) when both are set.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Optional<DateTimeOffset?> AssetPackUntil { get; init; }

    /// <summary>Omit to leave unchanged. See <see cref="WorldEntity.Hidden"/>.</summary>
    public bool? Hidden { get; init; }

    /// <summary>Omit to leave unchanged. See <see cref="WorldEntity.RenownFollowsSpeed"/>.</summary>
    public bool? RenownFollowsSpeed { get; init; }

    /// <summary>
    /// Omit to leave unchanged; send explicit <c>null</c> to cancel a scheduled
    /// endboss. Must be after <see cref="StartsAt"/> (the world's current one if
    /// this request does not also change it) when sent as a value.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Optional<DateTimeOffset?> EndbossAt { get; init; }

    /// <summary>
    /// Omit to leave unchanged; send explicit <c>null</c> to cancel a scheduled midgame. A value (may be now or in the past: it
    /// then starts on the next scan) needs the rune copies, the wake interval and the lead time, sent here or already stored.
    /// Refused once the midgame has started.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public Optional<DateTimeOffset?> MidgameAt { get; init; }

    /// <summary>Omit to leave unchanged. At least <see cref="Bjarnoy.Domain.Runes.RuneWorldSettings.MinCopies"/>. Refused once the midgame has started.</summary>
    public int? RuneCopies { get; init; }

    /// <summary>Omit to leave unchanged. Hours between two circles waking; greater than 0. Refused once the midgame has started.</summary>
    public double? BifrostWakeIntervalHours { get; init; }

    /// <summary>Omit to leave unchanged. Hours the aurora shows before its circle wakes; greater than 0. Refused once the midgame has started.</summary>
    public double? BifrostLeadTimeHours { get; init; }
}

/// <summary>One island on the midgame wizard's map.</summary>
public sealed record MidgameIslandResponse(Guid Id, int Index, string Name, int Q, int R, bool Free, double FreeLandShare);

/// <summary>The midgame wizard's data for a world: its islands and what the numbers suggest.</summary>
public sealed record RuneSettingsSuggestionResponse(
    int FreeIslands,
    int ExpectedPlayers,
    int CopiesByIslands,
    int CopiesByPlayers,
    int RecommendedCopies,
    int MinCopies,
    double DefaultBifrostWakeIntervalHours,
    double DefaultBifrostLeadTimeHours,
    IReadOnlyList<MidgameIslandResponse> Islands);

/// <param name="Action">One of <c>pause</c>, <c>maintenance</c>, <c>lock</c>, <c>resume</c>.</param>
/// <param name="GraceMinutes">
/// Only meaningful for <c>resume</c>: extra time credited back to the world's
/// clock offset on top of the freeze just ending.
/// </param>
public sealed record SetWorldRunStateRequest(string Action, int? GraceMinutes = null);

/// <summary>
/// A candidate map to look at (issue #133).
/// </summary>
/// <param name="Seed">Omit to have one drawn at random — the response says which was used.</param>
/// <param name="Radius">Omit to keep the world's current radius.</param>
/// <param name="Generation">
/// Overrides for the world's island/mountain generation parameters — any
/// field left <see langword="null"/> keeps the world's current value (see
/// <see cref="AdminWorldEndpoints.TryBuildOptions"/>). Omit entirely to
/// preview with every parameter unchanged, same as before this existed.
/// </param>
public sealed record PreviewWorldSeedRequest(
    int? Seed = null,
    int? Radius = null,
    WorldGenerationSettingsOverrides? Generation = null);

/// <summary>
/// A generated-but-not-stored map. Islands carry no id — nothing was
/// persisted, so there is nothing to have an id — which is exactly what makes
/// this different from the <see cref="IslandResponse"/> the live map reads.
/// <see cref="Generation"/> is the full set of constants (world radius included)
/// the candidate was generated with, so the client renders exactly that terrain
/// instead of the defaults. <see cref="Review"/> is the candidate's world review
/// (cut-off land, missing bogs, islands without landing spots, broken generator
/// guarantees), so the admin can tell a seed worth switching away from.
/// </summary>
public sealed record WorldSeedPreviewResponse(
    Guid WorldId,
    int Seed,
    int Radius,
    int IslandCount,
    int LandTileCount,
    IReadOnlyList<PreviewIslandResponse> Islands,
    WorldGenerationResponse Generation,
    WorldReviewResponse Review);

/// <inheritdoc cref="WorldSeedPreviewResponse"/>
public sealed record PreviewIslandResponse(
    int Index,
    string Name,
    int Q,
    int R,
    int TileCount,
    IReadOnlyList<TileCoordinate> StartPositions,
    IReadOnlyList<RiverTileResponse> RiverTiles,
    IReadOnlyList<GiantResponse> Giants,
    bool Wasted,
    IReadOnlyList<CampResponse> Camps,
    IReadOnlyList<BogTileResponse> BogTiles,
    IReadOnlyList<UtgardWallResponse> UtgardWalls,
    IReadOnlyList<JotunTowerResponse> JotunTowers)
{
    public static PreviewIslandResponse From(GeneratedIsland island)
    {
        ArgumentNullException.ThrowIfNull(island);

        return new PreviewIslandResponse(
            island.Index,
            island.Name,
            island.Centre.Q,
            island.Centre.R,
            island.TileCount,
            [.. island.StartPositions.Select(p => new TileCoordinate(p.Q, p.R))],
            [.. island.RiverTiles.Select(RiverTileResponse.FromDomain)],
            [.. island.Giants.Select(GiantResponse.FromDomain)],
            island.IsWasted,
            [.. island.Camps.Select(CampResponse.FromDomain)],
            [.. island.BogTiles.Select(BogTileResponse.FromDomain)],
            [.. island.UtgardWalls.Select(UtgardWallResponse.FromDomain)],
            [.. island.JotunTowers.Select(JotunTowerResponse.FromDomain)]);
    }
}

/// <summary>Regenerates a world's map. Destroys every settlement in it — see issue #133.</summary>
/// <param name="ConfirmWorldName">
/// The world's exact name, re-typed by the admin. A deliberate second key on a
/// one-way door: unlike the run-state actions next to it in the admin UI, this
/// one cannot be undone by clicking the opposite button.
/// </param>
/// <param name="Seed">Omit to have one drawn at random.</param>
/// <param name="Radius">Omit to keep the world's current radius.</param>
/// <param name="Generation">
/// Overrides for the world's island/mountain generation parameters — same
/// semantics as <see cref="PreviewWorldSeedRequest.Generation"/>. In practice
/// this should be whatever <see cref="PreviewWorldSeedRequest"/> was last
/// previewed with, since the whole point of the preview step is to look at
/// the map before committing to it.
/// </param>
public sealed record ReseedWorldRequest(
    string ConfirmWorldName,
    int? Seed = null,
    int? Radius = null,
    WorldGenerationSettingsOverrides? Generation = null);

/// <param name="DeletedSettlements">
/// How many settlements the reseed destroyed — the acting admin's own and
/// abandoned ones only, since any other owner would have blocked it.
/// </param>
public sealed record ReseedWorldResponse(
    AdminWorldResponse World,
    int Seed,
    int IslandCount,
    int DeletedSettlements);
