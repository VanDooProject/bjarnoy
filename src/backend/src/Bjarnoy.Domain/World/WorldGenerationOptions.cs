namespace Bjarnoy.Domain.World;

/// <summary>
/// Everything that turns a seed into a world. Persisted alongside the world so a
/// map stays reproducible even if the defaults change in a later release.
/// </summary>
public sealed record WorldGenerationOptions
{
    /// <summary>Seed for every hash in the generator. Same seed, same world.</summary>
    public required int Seed { get; init; }

    /// <summary>
    /// Radius of the generated sea, in hexes from the origin. The number of hexes
    /// is <c>3r(r+1)+1</c>, so the default 4000 is ~48M hexes. Terrain is never
    /// enumerated hex by hex at this size: <see cref="WorldGenerator"/> walks the
    /// island cells instead. An island that could cross this radius is not
    /// generated at all (see <see cref="TerrainSampler"/>), so the world edge
    /// never cuts an island in half.
    /// </summary>
    public int Radius { get; init; } = 4000;

    /// <summary>
    /// Edge length, in offset columns/rows, of the grid cell each island is seeded
    /// in. Larger cells mean fewer, further-apart islands. A hex scans the cells
    /// around its own out to <see cref="IslandShapeConstants.ScanSpan"/> rings, so an
    /// island's land never leaves that block (see <see cref="IslandMaxReach"/>).
    /// The default 150 (from 260), with <see cref="IslandMinGap"/> and the lower
    /// <see cref="IslandLargeShare"/>, holds about twice the islands of the first
    /// radius-4000 worlds at the same island sizes (see docs/design/world-generation-rules.md).
    /// </summary>
    public int IslandCellSize { get; init; } = 150;

    /// <summary>Probability that a given cell holds an island at all.</summary>
    public double IslandChance { get; init; } = 0.8;

    /// <summary>
    /// The farthest, in hexes, an island's land may be from its centre (the warps not
    /// counted) before the island is shrunk (never cut) to fit. A hex scans as many rings
    /// of cells as that needs (<see cref="IslandShapeConstants.ScanSpan"/>), so island
    /// size no longer depends on <see cref="IslandCellSize"/>. 0 is the legacy rule of
    /// worlds created before it: the budget of one ring of cells,
    /// <c>(1.5 - Jitter/2) * IslandCellSize - warps</c> (305.2 at 260-hex cells, which the
    /// default 305 keeps).
    /// </summary>
    public double IslandMaxReach { get; init; } = 305.0;

    /// <summary>
    /// Sea, in hexes, every island keeps between its nominal coast (spine capsules at their
    /// half-widths and islets at their radii, before the shoreline noise) and the nominal
    /// coast of any neighbour that outranks it — the larger class, then the higher roll.
    /// An island too close to an outranking neighbour is not generated, which is what keeps
    /// denser cells from fusing islands into blobs. 0 switches the rule off (legacy worlds).
    /// </summary>
    public double IslandMinGap { get; init; } = 24.0;

    /// <summary>
    /// Smallest and largest half-width, in hexes, of a class-B island's body
    /// (the width at the middle of its spine, before the per-vertex jitter and
    /// the class scale). A-class islands use <see cref="IslandShapeConstants.SmallScale"/>
    /// of it, C-class <see cref="IslandShapeConstants.LargeScale"/>.
    /// </summary>
    public double IslandMinWidth { get; init; } = 21.0;

    public double IslandMaxWidth { get; init; } = 40.0;

    /// <summary>How many spine vertices (min/max) an island's spine is walked through.</summary>
    public int IslandMinSegments { get; init; } = 5;

    public int IslandMaxSegments { get; init; } = 9;

    /// <summary>
    /// Total spine length (min/max), as a multiple of the island's half-width.
    /// Large values give long crescents and bent fjord islands.
    /// </summary>
    public double IslandMinElongation { get; init; } = 5.0;

    public double IslandMaxElongation { get; init; } = 8.0;

    /// <summary>
    /// Per-step bend of the spine as the tangent of the half turn angle
    /// (min/max; the sign is random per island). 0 is straight, 0.35 is a
    /// tight C.
    /// </summary>
    public double IslandMinBend { get; init; } = 0.12;

    public double IslandMaxBend { get; init; } = 0.35;

    /// <summary>
    /// Amplitude, in hexes, of the large-scale domain warp applied to the
    /// sample point before distance is measured: the fjords, bays and
    /// headlands. 0 disables it. See also <see cref="IslandShapeConstants.Warp2"/>,
    /// the fine second octave.
    /// </summary>
    public double IslandCoastWarp { get; init; } = 9.5;

    /// <summary>Wavelength, in hexes, of the coastline warp's underlying noise field.</summary>
    public double IslandCoastWarpScale { get; init; } = 42.0;

    /// <summary>
    /// Amplitude of the depth noise added to the normalised distance (in units of
    /// island half-width): the roughness of the shoreline itself. Three octaves,
    /// see <see cref="IslandShapeConstants"/>.
    /// </summary>
    public double IslandCoastNoise { get; init; } = 1.0;

    /// <summary>Wavelength, in hexes, of the coarsest depth-noise octave.</summary>
    public double IslandCoastNoiseScale { get; init; } = 49.0;

    /// <summary>Probability that an island cell holds a small (A) island rather than a B.</summary>
    public double IslandSmallShare { get; init; } = 0.3;

    /// <summary>
    /// Probability that an island cell holds a large (C) island. A large island
    /// clears the cells around it, so this is also the share of the map given
    /// to open sea around the big ones. 0.07 (from 0.12) on the denser 150-hex cells
    /// keeps C at about 15% of the islands, as it was on 260-hex cells.
    /// </summary>
    public double IslandLargeShare { get; init; } = 0.07;

    /// <summary>
    /// Fraction of an island's radius, measured from its centre, beyond which
    /// land becomes beach, as long as open sea is within <see cref="TerrainSampler.BeachSeaRadius"/>
    /// hexes. The coastal ring the settlers land on.
    /// </summary>
    public double BeachThreshold { get; init; } = 0.9;

    /// <summary>
    /// Wasted islands only: fraction of an island's radius within which terrain is allowed to rise to
    /// mountain, so ridges form inland rather than on the coast. Green islands use mountain generation
    /// version 1 (<see cref="TerrainSampler.MountainV1At"/>).
    /// </summary>
    public double MountainThreshold { get; init; } = 0.4;

    /// <summary>
    /// Which green-island mountain rule generates this world (see <see cref="MountainGenVersions"/>). Only changes
    /// through a reseed. Wasted and frozen islands ignore it.
    /// </summary>
    public int MountainGenVersion { get; init; } = MountainGenVersions.NewWorldDefault;

    /// <summary>Wasted islands only: rockiness above which an inland hex becomes mountain.</summary>
    public double MountainRockiness { get; init; } = 0.72;

    /// <summary>Wasted islands only: rockiness above which a lowland hex is forest rather than grass (green islands use the grove rule).</summary>
    public double ForestRockiness { get; init; } = 0.52;

    /// <summary>
    /// Landmasses smaller than this are noise rather than islands: they are
    /// discovered by the flood fill but not recorded or offered as start ground.
    /// </summary>
    public int MinimumIslandTiles { get; init; } = 6;

    /// <summary>
    /// A traced river shorter than this (in tiles, spring to mouth inclusive)
    /// is discarded rather than rendered. See <c>docs/design/river-generation.md</c>.
    /// </summary>
    public int MinRiverLength { get; init; } = 2;

    /// <summary>
    /// How much a river's path wanders sideways instead of taking the
    /// steepest descent to the coast at every step: 0 is a straight radial
    /// line, larger values meander more. See <c>docs/design/river-generation.md</c>.
    /// </summary>
    public double RiverMeanderWeight { get; init; } = 0.35;

    /// <summary>
    /// Land tiles an island needs per river spring: an island gets
    /// <c>round(land / RiverTilesPerSpring)</c> springs, at least 1 and at most
    /// <see cref="MaxSpringsPerIsland"/>. See <c>docs/design/river-generation.md</c>.
    /// </summary>
    public int RiverTilesPerSpring { get; init; } = 500;

    /// <summary>Most springs (and so rivers) one island gets.</summary>
    public int MaxSpringsPerIsland { get; init; } = 24;

    /// <summary>Springs are picked farthest-first; picking stops once the best is closer than this (hexes) to a chosen one.</summary>
    public int MinSpringSpacing { get; init; } = 8;

    /// <summary>
    /// Springs an island gets per river outlet (a mouth the drainage network of that part of the island runs to):
    /// <c>round(springs / SpringsPerOutlet)</c>, at least 1, at most <see cref="MaxOutlets"/>.
    /// </summary>
    public int SpringsPerOutlet { get; init; } = 3;

    /// <summary>Most outlets one island gets.</summary>
    public int MaxOutlets { get; init; } = 12;

    /// <summary>Outlets are picked farthest-first among bays; picking stops once the best is closer than this (hexes) to a chosen one.</summary>
    public int MinOutletSpacing { get; init; } = 12;

    /// <summary>Extra drainage cost of an interior tile next to the coast (half of it one tile further in): keeps rivers off the shore.</summary>
    public double ShoreCost { get; init; } = 6.0;

    /// <summary>Extra cost, per earlier-river neighbour of a candidate tile, in a walk's choice of out-direction: keeps a river that runs on alone from drifting along another.</summary>
    public double WalkCrowdingCost { get; init; } = 1.0;

    /// <summary>Weight of the per-tile noise in a drainage step's cost (<c>1 + DrainageNoise * noise</c>): larger meanders the network more.</summary>
    public double DrainageNoise { get; init; } = 1.5;

    /// <summary>Weight of the smooth valley noise (wavelength <see cref="ValleyScale"/>) in a drainage step's cost: coherent valleys make rivers bend and wander.</summary>
    public double ValleyNoise { get; init; } = 6.0;

    /// <summary>Wavelength in hexes of the valley noise.</summary>
    public double ValleyScale { get; init; } = 4.0;

    /// <summary>Extra drainage cost of a mountain tile: rivers go round ranges rather than across them.</summary>
    public double MountainCost { get; init; } = 2.0;

    /// <summary>Drainage cost of a 60 degree turn (a Bend tile).</summary>
    public double BendCost { get; init; } = 0.03;

    /// <summary>Drainage cost of a 120 degree turn (a Bend60 tile).</summary>
    public double SharpBendCost { get; init; } = 1.0;

    /// <summary>Extra drainage cost of stepping from a non-mountain tile onto a mountain tile (leaving a range is free): rivers rarely climb back into a second range.</summary>
    public double MountainEntryCost { get; init; } = 15.0;

    /// <summary>Drainage cost a river's step pays for not heading where its current meander stretch wants (half that when 60 degrees off): larger arcs wider; 0 turns meandering off.</summary>
    public double MeanderSteer { get; init; } = 16.0;

    /// <summary>Fewest steps of one meander stretch, which bends one way before the river swings to the other side.</summary>
    public int MeanderMinStretch { get; init; } = 8;

    /// <summary>Most steps of one meander stretch.</summary>
    public int MeanderMaxStretch { get; init; } = 16;

    /// <summary>
    /// How much longer (in drainage cost) a tributary's way via a drawable junction with an earlier river may be than
    /// running to an outlet on its own and still be taken: larger merges more eagerly.
    /// </summary>
    public double MergeSlack { get; init; } = 6.0;

    /// <summary>Drainage cost within which a tributary looks for a trunk to join (about 1.4 per hex).</summary>
    public double MergeReach { get; init; } = 20.0;

    /// <summary>Fewest hexes between a new river mouth and any other sea mouth: a river that cannot join another one runs on to a coast at least this far from every mouth.</summary>
    public int MinMouthSpacing { get; init; } = 4;

    /// <summary>Drainage cost a junction search takes off a wide-Y junction into a river-width trunk (a stream joining there needs no widening first).</summary>
    public double RiverStreamBonus { get; init; } = 3.0;

    /// <summary>
    /// Subtracted from a candidate step's score when it would turn 120° off
    /// straight-ahead (a <see cref="RiverTileShape.Bend60"/> tile) rather than
    /// continue straight or take the gentler 60°-off <see cref="RiverTileShape.Bend"/>
    /// turn — legal since the vendor art pack ships a dedicated
    /// <c>rivertile_bend60_*</c> family, but still biased to be rarer than the
    /// two gentler shapes, the way real river meanders favour a shallow turn
    /// over a sharp one. See <c>docs/design/river-generation.md</c>.
    /// </summary>
    public double SharpBendPenalty { get; init; } = 0.5;

    /// <summary>
    /// Land tiles an island needs per bog site (a lake with a river through it): <c>floor(land / BogTilesPerSite)</c>
    /// sites, at least 1 and at most <see cref="BogMaxSites"/>. See <c>docs/design/bog.md</c>.
    /// </summary>
    public int BogTilesPerSite { get; init; } = 1500;

    /// <summary>Most bog sites (lakes with a through river) one island gets. Enclosed sea pockets come on top.</summary>
    public int BogMaxSites { get; init; } = 16;

    /// <summary>Radius of a site's disc: only grass and forest, none of it near the coast. Islands of <see cref="BogLargeIslandTiles"/> or more get 2 more.</summary>
    public int BogSiteRadius { get; init; } = 7;

    /// <summary>Land tiles from which an island counts as large for bog sites (wider disc, bigger lakes).</summary>
    public int BogLargeIslandTiles { get; init; } = 15000;

    /// <summary>A lake is grown to <c>3 + floor(hash * (BogLakeMax - 3))</c> tiles before the notch fill; a lake that ends above this + 6 is rejected. Large islands use <see cref="BogLakeMaxLarge"/>.</summary>
    public int BogLakeMax { get; init; } = 12;

    public int BogLakeMaxLarge { get; init; } = 18;

    /// <summary>A river's tile must be at least this many tiles from its spring, and at least <see cref="BogMinFromMouth"/> from its mouth, to anchor a site.</summary>
    public int BogMinFromSpring { get; init; } = 4;

    public int BogMinFromMouth { get; init; } = 6;

    /// <summary>Chance (per site) that a second river is sunk into the lake, on top of the through river. The owner wants sinks and spawns together under 20%.</summary>
    public double BogSinkChance { get; init; } = 0.15;

    /// <summary>Chance (per site) that the bog spawns a river (a creek spring inside the bog whose creek leaves it as a normal river).</summary>
    public double BogSpawnChance { get; init; } = 0.05;

    /// <summary>An enclosed sea pocket (sea not connected to the open sea) of at least this many tiles becomes a bog lake.</summary>
    public int BogPocketMinTiles { get; init; } = 3;

    /// <summary>A pocket of more than this many tiles is left as sea.</summary>
    public int BogPocketMaxTiles { get; init; } = 400;

    /// <summary>Bog ring around a pocket lake, in hexes (sand, grass and forest all turn to bog there).</summary>
    public int BogPocketRadius { get; init; } = 4;

    /// <summary>A river passing within this many hexes of a pocket lake is sunk into it (the nearest one at least).</summary>
    public int BogMaxSinkReroute { get; init; } = 12;

    /// <summary>
    /// A landing spot (start position) needs a plain bog tile (moss, not a shore, creek or lake) within this many hexes: the
    /// Clay Brickworks (the start's stone) and the bog-ore works (its iron) stand on it. An island without bog gets no landing
    /// spots. 0 switches the rule off. See <c>docs/design/bog.md</c>, "Decisions".
    /// </summary>
    public int BogReach { get; init; } = 12;

    /// <summary>
    /// The bog guarantee: a green island of at least this many land tiles that has a landing-spot candidate (terrain only: grass with
    /// a forest and two grass neighbours, no water within two) but no plain bog within <see cref="BogReach"/> of one is given a bog
    /// after the normal placement: a through-river site with relaxed criteria, else a small spawn bog (a creek spring feeding the
    /// lake, the outflow traced as a river to the sea). 0 switches the guarantee off. See <c>docs/design/bog.md</c>.
    /// </summary>
    public int BogGuaranteeMinTiles { get; init; } = 150;

    /// <summary>Radius of the disc of a guaranteed bog (its lake, shores and creeks lie inside it); smaller than <see cref="BogSiteRadius"/>.</summary>
    public int BogGuaranteeRadius { get; init; } = 5;

    /// <summary>Attempt cap of the normal site pass (the guarantee's attempts are capped at 60 apart).</summary>
    public int BogSiteAttempts { get; init; } = 200;

    /// <summary>A site's anchor may lie this many hexes closer to the coast than the disc needs (<c>coast distance &gt;= radius + 1 - slack</c>).</summary>
    public int BogCoastSlack { get; init; } = 3;

    /// <summary>A bog's moss reaches this many hexes beyond the site's disc radius.</summary>
    public int BogRegionReachExtra { get; init; } = 2;

    public static WorldGenerationOptions ForSeed(int seed) => new() { Seed = seed };

    /// <summary>
    /// A scaled-down archipelago — islands of roughly 5-40 hexes across on a 66-hex
    /// cell grid — for tests, previews and small dev worlds. Same algorithm and
    /// shape as the production-scale default, just smaller, so a world of radius
    /// 120-200 already holds a handful of islands with mountains and rivers. Islands this small hold no bog,
    /// so the landing spots' bog-in-reach rule (<see cref="BogReach"/>) is off: they would have none.
    /// </summary>
    public static WorldGenerationOptions Compact(int seed, int radius = 150) => new()
    {
        Seed = seed,
        Radius = radius,
        IslandCellSize = 66,
        IslandMaxReach = 103.0,
        IslandMinGap = 8.0,
        IslandMinWidth = 8.0,
        IslandMaxWidth = 14.0,
        IslandMinSegments = 3,
        IslandMaxSegments = 5,
        IslandMinElongation = 2.0,
        IslandMaxElongation = 4.0,
        IslandCoastWarp = 3.0,
        IslandCoastWarpScale = 14.0,
        IslandCoastNoise = 0.6,
        IslandCoastNoiseScale = 16.0,
        BogReach = 0,
        BogGuaranteeMinTiles = 0,
    };

    /// <summary>
    /// Validates the options as a set. Called before generation so a bad world
    /// fails at creation rather than halfway through a map.
    /// </summary>
    public void Validate()
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(MountainGenVersion, MountainGenVersions.V1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(MountainGenVersion, MountainGenVersions.Latest);
        ArgumentOutOfRangeException.ThrowIfLessThan(Radius, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(Radius, MaxRadius);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandCellSize, 16);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandCellSize, 4096);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(IslandChance);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandChance, 1.0);
        ArgumentOutOfRangeException.ThrowIfNegative(MinimumIslandTiles);
        ArgumentOutOfRangeException.ThrowIfLessThan(MinRiverLength, 2);
        ArgumentOutOfRangeException.ThrowIfNegative(RiverMeanderWeight);
        ArgumentOutOfRangeException.ThrowIfLessThan(RiverTilesPerSpring, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(MaxSpringsPerIsland, 1);
        ArgumentOutOfRangeException.ThrowIfNegative(MinSpringSpacing);
        ArgumentOutOfRangeException.ThrowIfLessThan(SpringsPerOutlet, 1);
        ArgumentOutOfRangeException.ThrowIfNegative(ShoreCost);
        ArgumentOutOfRangeException.ThrowIfNegative(WalkCrowdingCost);
        ArgumentOutOfRangeException.ThrowIfLessThan(MaxOutlets, 1);
        ArgumentOutOfRangeException.ThrowIfNegative(MinOutletSpacing);
        ArgumentOutOfRangeException.ThrowIfNegative(DrainageNoise);
        ArgumentOutOfRangeException.ThrowIfNegative(ValleyNoise);
        ArgumentOutOfRangeException.ThrowIfLessThan(ValleyScale, 1.0);
        ArgumentOutOfRangeException.ThrowIfNegative(MountainCost);
        ArgumentOutOfRangeException.ThrowIfNegative(BendCost);
        ArgumentOutOfRangeException.ThrowIfNegative(SharpBendCost);
        ArgumentOutOfRangeException.ThrowIfNegative(MountainEntryCost);
        ArgumentOutOfRangeException.ThrowIfNegative(MeanderSteer);
        ArgumentOutOfRangeException.ThrowIfLessThan(MeanderMinStretch, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(MeanderMaxStretch, MeanderMinStretch);
        ArgumentOutOfRangeException.ThrowIfNegative(MergeSlack);
        ArgumentOutOfRangeException.ThrowIfNegative(MergeReach);
        ArgumentOutOfRangeException.ThrowIfNegative(MinMouthSpacing);
        ArgumentOutOfRangeException.ThrowIfNegative(RiverStreamBonus);
        ArgumentOutOfRangeException.ThrowIfNegative(SharpBendPenalty);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogTilesPerSite, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogMaxSites, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogSiteAttempts, 1);
        ArgumentOutOfRangeException.ThrowIfNegative(BogCoastSlack);
        ArgumentOutOfRangeException.ThrowIfNegative(BogRegionReachExtra);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogSiteRadius, 5);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(BogSiteRadius, 20);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogLargeIslandTiles, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogLakeMax, 4);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogLakeMaxLarge, BogLakeMax);
        ArgumentOutOfRangeException.ThrowIfNegative(BogMinFromSpring);
        ArgumentOutOfRangeException.ThrowIfNegative(BogMinFromMouth);
        ArgumentOutOfRangeException.ThrowIfNegative(BogSinkChance);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(BogSinkChance, 1.0);
        ArgumentOutOfRangeException.ThrowIfNegative(BogSpawnChance);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(BogSpawnChance, 1.0);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogPocketMinTiles, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogPocketMaxTiles, BogPocketMinTiles);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogPocketRadius, 2);
        ArgumentOutOfRangeException.ThrowIfNegative(BogMaxSinkReroute);
        ArgumentOutOfRangeException.ThrowIfNegative(BogReach);
        ArgumentOutOfRangeException.ThrowIfNegative(BogGuaranteeMinTiles);
        ArgumentOutOfRangeException.ThrowIfLessThan(BogGuaranteeRadius, 5);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(BogGuaranteeRadius, 7);

        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMinWidth, 2.0);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMaxWidth, IslandMinWidth);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMaxWidth, 200.0);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMinSegments, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMaxSegments, IslandMinSegments);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMaxSegments, 24);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandMinElongation);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMaxElongation, IslandMinElongation);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMaxElongation, 20.0);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandMinBend);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandMaxBend, IslandMinBend);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMaxBend, 1.0);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandCoastWarp);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandCoastWarp, 60.0);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandCoastWarpScale, 2.0);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandCoastWarpScale, 400.0);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandCoastNoise);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandCoastNoise, 3.0);
        ArgumentOutOfRangeException.ThrowIfLessThan(IslandCoastNoiseScale, 2.0);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandCoastNoiseScale, 400.0);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandSmallShare);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandLargeShare);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandSmallShare + IslandLargeShare, 1.0);

        if (MountainThreshold >= BeachThreshold)
        {
            throw new ArgumentException(
                $"{nameof(MountainThreshold)} ({MountainThreshold}) must be inside " +
                $"{nameof(BeachThreshold)} ({BeachThreshold}); otherwise mountains would form on the coast.",
                nameof(MountainThreshold));
        }

        // Keeps the two-octave coastline warp a diffeomorphism (max gradient
        // 1.5/scale per axis and octave, the sum staying below 1) so it can never
        // fold the sample space onto itself and detach a sliver of land from its
        // island.
        var warpGradient = 1.5 * ((IslandCoastWarp / IslandCoastWarpScale)
            + (IslandShapeConstants.Warp2 / IslandShapeConstants.WarpScale2));
        if (warpGradient >= 1.0)
        {
            throw new ArgumentException(
                $"{nameof(IslandCoastWarp)} ({IslandCoastWarp}) is too large relative to " +
                $"{nameof(IslandCoastWarpScale)} ({IslandCoastWarpScale}); with the fine warp octave it could " +
                "tear the coastline apart.",
                nameof(IslandCoastWarp));
        }

        ArgumentOutOfRangeException.ThrowIfNegative(IslandMaxReach);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMaxReach, 2000.0);
        ArgumentOutOfRangeException.ThrowIfNegative(IslandMinGap);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(IslandMinGap, 400.0);

        // The legacy reach clamp shrinks every island to (1.5 - jitter/2) cells minus the
        // warps; a cell too small for the warps alone has no room for any island.
        if (IslandShapeConstants.ReachBudget(this) <= 0.0)
        {
            throw new ArgumentException(
                $"{nameof(IslandCellSize)} ({IslandCellSize}) is too small for the coastline warp " +
                $"({nameof(IslandCoastWarp)} {IslandCoastWarp}).",
                nameof(IslandCellSize));
        }

        // Every hex scans (2 * span + 1)^2 cells: keep that bounded.
        if (IslandShapeConstants.ScanSpan(this) > MaxScanSpan)
        {
            throw new ArgumentException(
                $"{nameof(IslandCellSize)} ({IslandCellSize}) is too small for {nameof(IslandMaxReach)} " +
                $"({IslandMaxReach}): a hex would have to scan more than {MaxScanSpan} rings of cells.",
                nameof(IslandCellSize));
        }
    }

    /// <summary>The most rings of cells around its own a hex may have to scan for islands.</summary>
    public const int MaxScanSpan = 3;

    /// <summary>The largest <see cref="Radius"/> <see cref="Validate"/> accepts.</summary>
    public const int MaxRadius = 5000;
}
