using System.Collections.Concurrent;
using System.Diagnostics;
using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.World;

/// <summary>
/// Classifies a single hex from nothing but its coordinate and the world's
/// generation options — no neighbours, no map, no state.
/// </summary>
/// <remarks>
/// <para>
/// Islands are seeded on a coarse grid of cells in odd-q offset space (roughly
/// square, so islands read as evenly rather than axially spread). Each cell
/// independently hashes whether it holds an island, its size class (small A,
/// medium B, large C), its jittered centre and its shape: a bent spine of
/// vertices with a width each plus a few satellite islets (see
/// <see cref="IslandShape"/>). A hex only has to look at its own cell and the
/// <see cref="IslandShapeConstants.ScanSpan"/> rings around it (the 3x3 block on
/// legacy worlds, 5x5 at the default cell size), which is why classification is
/// O(1) and needs no precomputed map. An island that could cross the world radius
/// is never generated, so the world edge does not clip islands either; nor is an
/// island that would come closer than <see cref="WorldGenerationOptions.IslandMinGap"/>
/// to a neighbour that outranks it, so islands do not fuse.
/// </para>
/// <para>
/// Every number is computed with + - * / and <see cref="Math.Sqrt(double)"/>
/// only — no trigonometry, no pow — in a fixed evaluation order, so the
/// frontend mirror agrees to the last bit.
/// </para>
/// <para>
/// The legacy <c>IslandFactoryOrganic</c> instead filled a square grid with
/// noise, pushed the edges down with a falloff, flood-filled, and kept the
/// largest blob — producing exactly one island per world, which
/// <c>MapCreatorHelper</c> then had to shuffle around to stop islands
/// overlapping. Seeding per cell removes the collision loop entirely.
/// </para>
/// <para>
/// This mirrors <c>terrainAt</c> in
/// <c>src/frontend/src/lib/map/worldGenerator.ts</c> exactly, so the client can
/// render terrain it has not been sent. The server remains authoritative: it
/// owns islands, their names and start positions (see <see cref="WorldGenerator"/>),
/// none of which the client can derive.
/// </para>
/// </remarks>
public sealed class TerrainSampler
{
    private readonly WorldGenerationOptions _options;
    private readonly IReadOnlyDictionary<HexCoord, Terrain>? _overlay;
    private readonly Func<HexCoord, Terrain?>? _lazyOverlay;
    private readonly bool _wastedRevealed;

    private readonly int _scanSpan;

    public TerrainSampler(WorldGenerationOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();
        _options = options;
        _scanSpan = IslandShapeConstants.ScanSpan(options);
    }

    private TerrainSampler(
        WorldGenerationOptions options, IReadOnlyDictionary<HexCoord, Terrain>? overlay, Func<HexCoord, Terrain?>? lazyOverlay, bool wastedRevealed)
    {
        _options = options;
        _overlay = overlay;
        _lazyOverlay = lazyOverlay;
        _wastedRevealed = wastedRevealed;
        _scanSpan = IslandShapeConstants.ScanSpan(options);
    }

    /// <summary>
    /// A sampler that answers <see cref="Terrain.Bog"/>, <see cref="Terrain.Lake"/> or <see cref="Terrain.InlandLake"/> for the hexes in <paramref name="overlay"/>
    /// (an island's persisted bog, see <see cref="BogTerrain"/>) and the seed's own terrain for everything else. World generation
    /// always runs on the plain sampler; this is for the game rules that read terrain afterwards.
    /// </summary>
    public TerrainSampler WithBogOverlay(IReadOnlyDictionary<HexCoord, Terrain> overlay)
    {
        ArgumentNullException.ThrowIfNull(overlay);
        return overlay.Count == 0 && _lazyOverlay is null ? this : new TerrainSampler(_options, overlay, _lazyOverlay, _wastedRevealed);
    }

    /// <summary>
    /// Like <see cref="WithBogOverlay(IReadOnlyDictionary{HexCoord, Terrain})"/>, with one more overlay asked per hex for the
    /// hexes <paramref name="overlay"/> does not hold: <paramref name="lazyOverlay"/> answers the overlay terrain of a hex (or <see langword="null"/>
    /// for none) on demand, for an island whose bog is computed when first asked about instead of held up front.
    /// </summary>
    public TerrainSampler WithBogOverlay(IReadOnlyDictionary<HexCoord, Terrain> overlay, Func<HexCoord, Terrain?> lazyOverlay)
    {
        ArgumentNullException.ThrowIfNull(overlay);
        ArgumentNullException.ThrowIfNull(lazyOverlay);
        return new TerrainSampler(_options, overlay, lazyOverlay, _wastedRevealed);
    }

    /// <summary>
    /// The green islands' shapes whose land box holds <paramref name="coord"/>: the only islands whose land, or whose enclosed
    /// water, can be at that hex. Empty for open sea far from any island.
    /// </summary>
    public IReadOnlyList<IslandShape> GreenShapesCovering(HexCoord coord)
    {
        var (col, row) = coord.ToOddQ();
        double cs = _options.IslandCellSize;
        var near = IslandsNear((int)Math.Floor(col / cs), (int)Math.Floor(row / cs), wasted: false);
        return [.. near.Where(s => col >= s.MinCol && col <= s.MaxCol && row >= s.MinRow && row <= s.MaxRow)];
    }

    /// <summary>
    /// The rules' sampler once the world's endboss has triggered: <see cref="TerrainAt"/> then answers the wasted layer
    /// (<see cref="WastedTerrainAt"/>) for every hex the overlay and the seed's green layer leave as sea. Mirrors the frontend's
    /// <c>WorldModel.terrainOf</c>. World generation always runs on the plain sampler.
    /// </summary>
    public TerrainSampler WithWastedRevealed(bool revealed = true) =>
        revealed == _wastedRevealed ? this : new TerrainSampler(_options, _overlay, _lazyOverlay, revealed);

    public WorldGenerationOptions Options => _options;

    /// <summary>How many island cells this sampler keeps (they only grow); lets a caller check that a lookup touched none.</summary>
    public int CachedCellCount => _shapes.Count + _candidates.Count + _near.Count;

    /// <summary>
    /// How far into the nearest island a hex sits, in units of that island's local
    /// half-width plus shoreline noise: 0 on the spine, about 1 at the shoreline,
    /// <see langword="null"/> at sea.
    /// </summary>
    public double? IslandDepthAt(HexCoord coord) => DepthAt(coord, wasted: false);

    /// <summary>
    /// Extra seed offset added on top of the world seed for every wasted-island
    /// hash, so wasted islands are seeded from a noise field entirely
    /// independent of the green islands drawn from the same world seed.
    /// </summary>
    public const int WastedSeedOffset = 1_000_003;

    /// <summary>
    /// Fraction of <see cref="WorldGenerationOptions.IslandChance"/> a wasted
    /// island cell rolls against in a world on the density rules
    /// (<see cref="WorldGenerationOptions.IslandMaxReach"/> above 0). The min-gap rule drops
    /// every wasted island within the gap of a green one, so the roll is higher
    /// than the legacy factor to keep about as many wasted islands as before.
    /// </summary>
    public const double WastedIslandChanceFactor = 0.5;

    /// <summary>
    /// The wasted-island factor of a legacy world (<see cref="WorldGenerationOptions.IslandMaxReach"/> 0,
    /// which the migration gives every world created before the density rules), kept so its wasted
    /// terrain stays byte-identical. Keyed on the reach rather than the gap so that switching only the
    /// gap rule off still rolls the same candidates.
    /// </summary>
    public const double LegacyWastedIslandChanceFactor = 0.1;

    /// <summary>
    /// Same shape as <see cref="IslandDepthAt(HexCoord)"/> but seeded with
    /// <see cref="WastedSeedOffset"/> and gated by <see cref="WastedIslandChanceFactor"/>
    /// — the wasted-island equivalent of the green island grid. Returns the
    /// depth into the nearest *wasted* island cell, independent of whether the
    /// hex also happens to sit in a green island (that exclusion is applied by
    /// <see cref="WastedTerrainAt"/>, not here).
    /// </summary>
    public double? WastedDepthAt(HexCoord coord) => DepthAt(coord, wasted: true);

    private readonly record struct CellKey(int Col, int Row, bool Wasted);

    // Per-cell shapes are pure functions of (cell, seed kind, options), so caching
    // them changes no result. A null value is a cell without an island. Candidates are
    // the shapes before the world edge and the min-gap rule; the rule compares neighbours
    // by them, so whether an island exists never depends on the world radius (only on its
    // own distance to the edge).
    private readonly ConcurrentDictionary<CellKey, IslandShape?> _shapes = new();
    private readonly ConcurrentDictionary<CellKey, Candidate> _candidates = new();

    private readonly record struct Candidate(IslandShape? Shape, bool InsideWorld);

    /// <summary>
    /// The island (if any) seeded in grid cell <paramref name="cellCol"/>/<paramref name="cellRow"/>:
    /// <see langword="null"/> when the cell rolls no island, when a large neighbour
    /// suppresses it, when it would come closer than <see cref="WorldGenerationOptions.IslandMinGap"/>
    /// to a neighbour that outranks it, or when the island could cross the world radius (an
    /// island is never clipped by the world edge — it is not generated at all).
    /// </summary>
    /// <param name="wasted">The wasted-island grid instead of the green one.</param>
    public IslandShape? IslandShapeAt(int cellCol, int cellRow, bool wasted = false)
    {
        var key = new CellKey(cellCol, cellRow, wasted);
        if (_shapes.TryGetValue(key, out var cached))
        {
            return cached;
        }

        // Two threads racing here both compute the same value; either may win.
        var candidate = CandidateAt(cellCol, cellRow, wasted);
        var shape = candidate.InsideWorld ? candidate.Shape : null;
        if (shape is not null && _options.IslandMinGap > 0.0)
        {
            // Min-gap rule: dropped when an outranking neighbour's candidate comes too close.
            // Compared against candidates (not final shapes), so the rule needs no recursion
            // and does not depend on the order cells are asked for.
            var seed = SeedFor(wasted);
            var span = IslandShapeConstants.GapSpan(_options);
            for (var dc = -span; dc <= span && shape is not null; dc++)
            {
                for (var dr = -span; dr <= span; dr++)
                {
                    if (dc == 0 && dr == 0)
                    {
                        continue;
                    }

                    var other = CandidateAt(cellCol + dc, cellRow + dr, wasted).Shape;
                    if (other is not null && Outranks(other, shape, seed) && IslandsTooClose(shape, other, _options.IslandMinGap))
                    {
                        shape = null;
                        break;
                    }
                }
            }

            // A wasted island also keeps the min gap from every kept green island: green land
            // always outranks wasted land, so the wasted one is dropped. (Kept green shapes, not
            // candidates: a green island that is not generated leaves its sea free.)
            for (var dc = -span; wasted && dc <= span && shape is not null; dc++)
            {
                for (var dr = -span; dr <= span; dr++)
                {
                    var green = IslandShapeAt(cellCol + dc, cellRow + dr, wasted: false);
                    if (green is not null && IslandsTooClose(shape, green, _options.IslandMinGap))
                    {
                        shape = null;
                        break;
                    }
                }
            }
        }

        _shapes.TryAdd(key, shape);
        return shape;
    }

    private Candidate CandidateAt(int cellCol, int cellRow, bool wasted)
    {
        var key = new CellKey(cellCol, cellRow, wasted);
        if (_candidates.TryGetValue(key, out var cached))
        {
            return cached;
        }

        var candidate = BuildCell(cellCol, cellRow, wasted);
        _candidates.TryAdd(key, candidate);
        return candidate;
    }

    private static int ClassRank(IslandSizeClass c) =>
        c == IslandSizeClass.Large ? 2 : c == IslandSizeClass.Medium ? 1 : 0;

    // Whether `a` keeps its place over `b` under the min-gap rule: the larger class, then the higher roll.
    private static bool Outranks(IslandShape a, IslandShape b, int seed)
    {
        var ra = ClassRank(a.SizeClass);
        var rb = ClassRank(b.SizeClass);
        if (ra != rb)
        {
            return ra > rb;
        }

        return ValueNoise.Hash2(a.CellCol, a.CellRow, seed + 307) > ValueNoise.Hash2(b.CellCol, b.CellRow, seed + 307);
    }

    private static double PointSegmentDistance(double px, double py, double ax, double ay, double bx, double by)
    {
        var dx = bx - ax;
        var dy = by - ay;
        var l2 = (dx * dx) + (dy * dy);
        var t = l2 > 0 ? (((px - ax) * dx) + ((py - ay) * dy)) / l2 : 0.0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        var ex = px - (ax + (t * dx));
        var ey = py - (ay + (t * dy));
        return Math.Sqrt((ex * ex) + (ey * ey));
    }

    private static double SegmentDistance(
        double a0x, double a0y, double a1x, double a1y, double b0x, double b0y, double b1x, double b1y)
    {
        var o1 = ((a1x - a0x) * (b0y - a0y)) - ((a1y - a0y) * (b0x - a0x));
        var o2 = ((a1x - a0x) * (b1y - a0y)) - ((a1y - a0y) * (b1x - a0x));
        var o3 = ((b1x - b0x) * (a0y - b0y)) - ((b1y - b0y) * (a0x - b0x));
        var o4 = ((b1x - b0x) * (a1y - b0y)) - ((b1y - b0y) * (a1x - b0x));
        if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)))
        {
            return 0.0;
        }

        return Math.Min(
            Math.Min(PointSegmentDistance(b0x, b0y, a0x, a0y, a1x, a1y), PointSegmentDistance(b1x, b1y, a0x, a0y, a1x, a1y)),
            Math.Min(PointSegmentDistance(a0x, a0y, b0x, b0y, b1x, b1y), PointSegmentDistance(a1x, a1y, b0x, b0y, b1x, b1y)));
    }

    // An island's parts as capsules in absolute offset space, five numbers each
    // (x0, y0, x1, y1, half-width): every spine segment at the wider of its two vertex
    // widths, then every islet.
    private static List<double> IslandParts(IslandShape s)
    {
        var sx = s.SpineXArray;
        var sy = s.SpineYArray;
        var w = s.WidthArray;
        var ix = s.IsletXArray;
        var iy = s.IsletYArray;
        var ir = s.IsletRadiusArray;
        var n = sx.Length;
        var parts = new List<double>((n + ix.Length) * 5);
        if (n == 1)
        {
            parts.AddRange([s.CentreX + sx[0], s.CentreY + sy[0], s.CentreX + sx[0], s.CentreY + sy[0], w[0]]);
        }

        for (var k = 0; k < n - 1; k++)
        {
            parts.AddRange([s.CentreX + sx[k], s.CentreY + sy[k], s.CentreX + sx[k + 1], s.CentreY + sy[k + 1], Math.Max(w[k], w[k + 1])]);
        }

        for (var i = 0; i < ix.Length; i++)
        {
            parts.AddRange([s.CentreX + ix[i], s.CentreY + iy[i], s.CentreX + ix[i], s.CentreY + iy[i], ir[i]]);
        }

        return parts;
    }

    /// <summary>
    /// Whether two islands' nominal coasts (spine capsules at their half-widths, islets at their
    /// radii; before the shoreline noise) come closer than <paramref name="gap"/> hexes. Mirrors
    /// <c>islandsTooClose</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    internal static bool IslandsTooClose(IslandShape a, IslandShape b, double gap)
    {
        var cx = a.CentreX - b.CentreX;
        var cy = a.CentreY - b.CentreY;
        var far = a.Reach + b.Reach + gap;
        if ((cx * cx) + (cy * cy) > far * far)
        {
            return false;
        }

        var pa = IslandParts(a);
        var pb = IslandParts(b);
        for (var i = 0; i < pa.Count; i += 5)
        {
            for (var j = 0; j < pb.Count; j += 5)
            {
                var d = SegmentDistance(pa[i], pa[i + 1], pa[i + 2], pa[i + 3], pb[j], pb[j + 1], pb[j + 2], pb[j + 3]);
                if (d < pa[i + 4] + pb[j + 4] + gap)
                {
                    return true;
                }
            }
        }

        return false;
    }

    /// <summary>
    /// Every island of the world, in cell order (column, then row): the cells that
    /// hold an island whose whole footprint is inside the world radius.
    /// </summary>
    public IEnumerable<IslandShape> EnumerateIslandShapes(bool wasted = false)
    {
        var cellSize = _options.IslandCellSize;
        var span = (_options.Radius / cellSize) + 2;
        for (var cellCol = -span; cellCol <= span; cellCol++)
        {
            for (var cellRow = -span; cellRow <= span; cellRow++)
            {
                var shape = IslandShapeAt(cellCol, cellRow, wasted);
                if (shape is not null)
                {
                    yield return shape;
                }
            }
        }
    }

    private int SeedFor(bool wasted) => wasted ? _options.Seed + WastedSeedOffset : _options.Seed;

    private double ChanceFor(bool wasted) =>
        wasted
            ? _options.IslandChance * (_options.IslandMaxReach > 0.0 ? WastedIslandChanceFactor : LegacyWastedIslandChanceFactor)
            : _options.IslandChance;

    // Whether the cell rolls an island at all. The wasted grid additionally skips every
    // cell that is a green island cell (world seed, full chance), so a wasted island's
    // own cell grid never overlaps a green island's.
    private bool CellPresent(int cellCol, int cellRow, bool wasted)
    {
        if (ValueNoise.Hash2(cellCol, cellRow, SeedFor(wasted)) > ChanceFor(wasted))
        {
            return false;
        }

        return !wasted || ValueNoise.Hash2(cellCol, cellRow, _options.Seed) > _options.IslandChance;
    }

    private IslandSizeClass ClassOf(int cellCol, int cellRow, bool wasted)
    {
        var h = ValueNoise.Hash2(cellCol, cellRow, SeedFor(wasted) + 301);
        return h < _options.IslandSmallShare
            ? IslandSizeClass.Small
            : h > 1.0 - _options.IslandLargeShare ? IslandSizeClass.Large : IslandSizeClass.Medium;
    }

    private Candidate BuildCell(int cellCol, int cellRow, bool wasted)
    {
        if (!CellPresent(cellCol, cellRow, wasted))
        {
            return default;
        }

        var seed = SeedFor(wasted);
        var cls = ClassOf(cellCol, cellRow, wasted);

        // A large island clears its neighbours; of two neighbouring large ones the
        // higher roll wins. (Evaluated exactly like the frontend: `cls` is read as it
        // stands after earlier neighbours may already have demoted it.)
        var suppressed = false;
        for (var dc = -1; dc <= 1; dc++)
        {
            for (var dr = -1; dr <= 1; dr++)
            {
                if (dc == 0 && dr == 0)
                {
                    continue;
                }

                var nc = cellCol + dc;
                var nr = cellRow + dr;
                if (!CellPresent(nc, nr, wasted) || ClassOf(nc, nr, wasted) != IslandSizeClass.Large)
                {
                    continue;
                }

                if (cls != IslandSizeClass.Large)
                {
                    suppressed = true;
                }
                else if (ValueNoise.Hash2(nc, nr, seed + 307) > ValueNoise.Hash2(cellCol, cellRow, seed + 307))
                {
                    cls = IslandSizeClass.Medium;
                }
            }
        }

        return suppressed ? default : BuildShape(cellCol, cellRow, seed, cls);
    }

    private Candidate BuildShape(int cc, int cr, int seed, IslandSizeClass cls)
    {
        var o = _options;
        double cs = o.IslandCellSize;
        var jit = cs * IslandShapeConstants.Jitter;
        var cx = (cc * cs) + (cs / 2) + ((ValueNoise.Hash2(cc, cr, seed + 11) - 0.5) * jit);
        var cy = (cr * cs) + (cs / 2) + ((ValueNoise.Hash2(cc, cr, seed + 13) - 0.5) * jit);
        var scale = cls == IslandSizeClass.Small
            ? IslandShapeConstants.SmallScale
            : cls == IslandSizeClass.Large ? IslandShapeConstants.LargeScale : 1.0;
        var radius = scale * (o.IslandMinWidth + (ValueNoise.Hash2(cc, cr, seed + 17) * (o.IslandMaxWidth - o.IslandMinWidth)));
        var n = o.IslandMinSegments
            + (int)Math.Floor(ValueNoise.Hash2(cc, cr, seed + 19) * ((o.IslandMaxSegments - o.IslandMinSegments) + 1));

        var ax = ValueNoise.Hash2(cc, cr, seed + 23) - 0.5;
        var ay = ValueNoise.Hash2(cc, cr, seed + 47) - 0.5;
        var len = Math.Sqrt((ax * ax) + (ay * ay));
        var ux = len < 1e-9 ? 1.0 : ax / len;
        var uy = len < 1e-9 ? 0.0 : ay / len;
        var hb = ValueNoise.Hash2(cc, cr, seed + 59);
        var t0 = (hb < 0.5 ? -1.0 : 1.0)
            * (o.IslandMinBend + ((o.IslandMaxBend - o.IslandMinBend) * ((hb < 0.5 ? hb : hb - 0.5) * 2)));
        var elong = o.IslandMinElongation + ((o.IslandMaxElongation - o.IslandMinElongation) * ValueNoise.Hash2(cc, cr, seed + 61));
        var step = radius * elong / Math.Max(1, n - 1);

        var px = new double[n];
        var py = new double[n];
        double lx = 0;
        double ly = 0;
        for (var k = 1; k < n; k++)
        {
            var t = t0 * (0.5 + ValueNoise.Hash2(cc, cr, seed + 400 + k));
            var c = (1 - (t * t)) / (1 + (t * t));
            var s = (2 * t) / (1 + (t * t));
            var nx = (ux * c) - (uy * s);
            var ny = (uy * c) + (ux * s);
            ux = nx;
            uy = ny;
            lx += ux * step;
            ly += uy * step;
            px[k] = lx;
            py[k] = ly;
        }

        double mx = 0;
        double my = 0;
        for (var k = 0; k < n; k++)
        {
            mx += px[k];
            my += py[k];
        }

        mx /= n;
        my /= n;
        for (var k = 0; k < n; k++)
        {
            px[k] -= mx;
            py[k] -= my;
        }

        var w = new double[n];
        for (var k = 0; k < n; k++)
        {
            var f = n == 1 ? 0.0 : Math.Abs(((2.0 * k) / (n - 1)) - 1);
            w[k] = radius * (1 - (IslandShapeConstants.Taper * f * f))
                * (IslandShapeConstants.WidthMinScale
                    + (ValueNoise.Hash2(cc, cr, seed + 200 + k)
                        * (IslandShapeConstants.WidthMaxScale - IslandShapeConstants.WidthMinScale)));
        }

        var ni = (int)Math.Floor(ValueNoise.Hash2(cc, cr, seed + 300) * (IslandShapeConstants.IsletMax + 1));
        var ix = new double[ni];
        var iy = new double[ni];
        var ir = new double[ni];
        for (var i = 0; i < ni; i++)
        {
            var k = (int)Math.Floor(ValueNoise.Hash2(cc, cr, seed + 310 + i) * n);
            var ox = ValueNoise.Hash2(cc, cr, seed + 320 + i) - 0.5;
            var oy = ValueNoise.Hash2(cc, cr, seed + 330 + i) - 0.5;
            var ol = Math.Sqrt((ox * ox) + (oy * oy));
            if (ol == 0.0 || double.IsNaN(ol))
            {
                ol = 1.0;
            }

            ox /= ol;
            oy /= ol;
            var dist = w[k] * (IslandShapeConstants.IsletDistanceMin
                + ((IslandShapeConstants.IsletDistanceMax - IslandShapeConstants.IsletDistanceMin)
                    * ValueNoise.Hash2(cc, cr, seed + 340 + i)));
            ix[i] = px[k] + (ox * dist);
            iy[i] = py[k] + (oy * dist);
            ir[i] = w[k] * (IslandShapeConstants.IsletRadiusMin
                + ((IslandShapeConstants.IsletRadiusMax - IslandShapeConstants.IsletRadiusMin)
                    * ValueNoise.Hash2(cc, cr, seed + 350 + i)));
        }

        // Reach clamp: the farthest land can get from the centre must fit the budget (and so the cell scan).
        var nm = IslandShapeConstants.NoiseReachFactor(o.IslandCoastNoise);
        double reach = 0;
        for (var k = 0; k < n; k++)
        {
            reach = Math.Max(reach, Math.Sqrt((px[k] * px[k]) + (py[k] * py[k])) + (w[k] * nm));
        }

        for (var i = 0; i < ni; i++)
        {
            reach = Math.Max(reach, Math.Sqrt((ix[i] * ix[i]) + (iy[i] * iy[i])) + (ir[i] * nm));
        }

        var budget = IslandShapeConstants.ReachBudget(o);
        var factor = 1.0;
        if (reach > budget)
        {
            factor = budget / reach;
            for (var k = 0; k < n; k++)
            {
                px[k] *= factor;
                py[k] *= factor;
                w[k] *= factor;
            }

            for (var i = 0; i < ni; i++)
            {
                ix[i] *= factor;
                iy[i] *= factor;
                ir[i] *= factor;
            }

            reach = budget;
        }

        // World edge: the island is dropped if any of it could cross the world radius (it
        // stays a candidate, so it still keeps its neighbours at the min gap).
        var warpSum = o.IslandCoastWarp + IslandShapeConstants.Warp2;
        var col = (int)Math.Floor(cx + 0.5);
        var row = (int)Math.Floor(cy + 0.5);
        var q = col;
        var r = row - ((col - (col & 1)) / 2);
        var d = (Math.Abs(q) + Math.Abs(r) + Math.Abs(-q - r)) / 2;
        var inside = d + (1.42 * (reach + warpSum)) <= o.Radius;

        return new Candidate(
            new IslandShape(cc, cr, cx, cy, px, py, w, ix, iy, ir, reach + warpSum, cls, factor, nm, warpSum),
            inside);
    }

    /// <summary>
    /// Depth of an offset-space hex into the nearest island of the green (or
    /// wasted) grid, or <see langword="null"/> at sea. Distance to each island in
    /// reach is the minimum over its spine segments of distance / interpolated
    /// half-width (islets: distance / radius), plus three octaves of shoreline noise.
    /// </summary>
    // Two-octave domain warp, applied once per hex before any distance is measured, so
    // coastlines wobble (fjords, bays) instead of tracing arcs.
    private (double X, double Y) Warp(int col, int row, int seed)
    {
        var o = _options;
        double px = col;
        double py = row;
        px += ((ValueNoise.Sample(col, row, seed + 53, o.IslandCoastWarpScale) - 0.5) * 2 * o.IslandCoastWarp)
            + ((ValueNoise.Sample(col, row, seed + 83, IslandShapeConstants.WarpScale2) - 0.5) * 2 * IslandShapeConstants.Warp2);
        py += ((ValueNoise.Sample(col, row, seed + 71, o.IslandCoastWarpScale) - 0.5) * 2 * o.IslandCoastWarp)
            + ((ValueNoise.Sample(col, row, seed + 89, IslandShapeConstants.WarpScale2) - 0.5) * 2 * IslandShapeConstants.Warp2);
        return (px, py);
    }

    private readonly ConcurrentDictionary<CellKey, IslandShape[]> _near = new();

    /// <summary>
    /// The islands a hex in cell <paramref name="baseCol"/>/<paramref name="baseRow"/> can be land of: those of the
    /// cell's scan block (<see cref="IslandShapeConstants.ScanSpan"/> rings) whose land box overlaps the cell, in scan
    /// order (column, then row). An island whose box misses the hex cannot make it land, so measuring only these gives
    /// the same answer as the full scan, and a sea cell with none skips the warp altogether. Mirrors
    /// <c>islandsNear</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    private IslandShape[] IslandsNear(int baseCol, int baseRow, bool wasted)
    {
        var key = new CellKey(baseCol, baseRow, wasted);
        if (_near.TryGetValue(key, out var cached))
        {
            return cached;
        }

        var cs = _options.IslandCellSize;
        var minCol = baseCol * cs;
        var maxCol = minCol + cs - 1;
        var minRow = baseRow * cs;
        var maxRow = minRow + cs - 1;
        var near = new List<IslandShape>();
        for (var dc = -_scanSpan; dc <= _scanSpan; dc++)
        {
            for (var dr = -_scanSpan; dr <= _scanSpan; dr++)
            {
                var island = IslandShapeAt(baseCol + dc, baseRow + dr, wasted);
                if (island is not null && island.MaxCol >= minCol && island.MinCol <= maxCol
                    && island.MaxRow >= minRow && island.MinRow <= maxRow)
                {
                    near.Add(island);
                }
            }
        }

        var result = near.ToArray();
        _near.TryAdd(key, result);
        return result;
    }

    private double? DepthAt(HexCoord coord, bool wasted) => ClosestIsland(coord, wasted)?.Depth;

    // The winning island of a hex with its depth and the hex's coast-warped position relative to the
    // island's centre, or null at sea.
    private readonly record struct Closest(IslandShape Island, double Depth, double Qx, double Qy);

    private Closest? ClosestIsland(HexCoord coord, bool wasted)
    {
        var (col, row) = coord.ToOddQ();
        var o = _options;
        var seed = SeedFor(wasted);

        double cs = o.IslandCellSize;
        var near = IslandsNear((int)Math.Floor(col / cs), (int)Math.Floor(row / cs), wasted);
        if (near.Length == 0)
        {
            return null;
        }

        var (px, py) = Warp(col, row, seed);
        Closest? best = null;
        foreach (var island in near)
        {
            var qx = px - island.CentreX;
            var qy = py - island.CentreY;
            if ((qx * qx) + (qy * qy) > island.Reach * island.Reach)
            {
                continue;
            }

            var d = NoisyDistance(island, qx, qy, col, row, seed);
            if (d <= 1 && (best is null || d < best.Value.Depth))
            {
                best = new Closest(island, d, qx, qy);
            }
        }

        return best;
    }

    // Distance to the island plus three octaves of shoreline noise: what a hex's depth into
    // this one island is (land when <= 1). `qx`/`qy` are the warped sample point relative to
    // the island's centre.
    private double NoisyDistance(IslandShape island, double qx, double qy, int col, int row, int seed)
    {
        var o = _options;
        var d = ShapeDistance(island, qx, qy);
        var n1 = ValueNoise.Sample(col, row, seed + 97, o.IslandCoastNoiseScale) - 0.5;
        var n2 = ValueNoise.Sample(col, row, seed + 101, o.IslandCoastNoiseScale / 2.5) - 0.5;
        var n3 = ValueNoise.Sample(col, row, seed + 103, o.IslandCoastNoiseScale / 6.25) - 0.5;
        d += o.IslandCoastNoise * (n1 + (IslandShapeConstants.Octave2 * n2) + (IslandShapeConstants.Octave3 * n3));
        return d;
    }

    /// <summary>
    /// The depth <paramref name="island"/> alone gives <paramref name="coord"/> — no other cell's
    /// island considered, no reach cull — or <see langword="null"/> where it is not land. Test
    /// hook: which hexes an island claims regardless of which cells a hex scans.
    /// </summary>
    internal double? DepthOfShape(IslandShape island, HexCoord coord, bool wasted)
    {
        var (col, row) = coord.ToOddQ();
        var (px, py) = Warp(col, row, SeedFor(wasted));
        var d = NoisyDistance(island, px - island.CentreX, py - island.CentreY, col, row, SeedFor(wasted));
        return d <= 1 ? d : null;
    }

    private static double ShapeDistance(IslandShape island, double qx, double qy)
    {
        var sx = island.SpineXArray;
        var sy = island.SpineYArray;
        var w = island.WidthArray;
        var d = double.PositiveInfinity;
        if (sx.Length == 1)
        {
            d = Math.Sqrt((qx * qx) + (qy * qy)) / w[0];
        }

        for (var k = 0; k < sx.Length - 1; k++)
        {
            var x0 = sx[k];
            var y0 = sy[k];
            var dx = sx[k + 1] - x0;
            var dy = sy[k + 1] - y0;
            var l2 = (dx * dx) + (dy * dy);
            var t = l2 > 0 ? (((qx - x0) * dx) + ((qy - y0) * dy)) / l2 : 0.0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            var ex = qx - (x0 + (t * dx));
            var ey = qy - (y0 + (t * dy));
            var v = Math.Sqrt((ex * ex) + (ey * ey)) / (w[k] + ((w[k + 1] - w[k]) * t));
            if (v < d)
            {
                d = v;
            }
        }

        var ix = island.IsletXArray;
        var iy = island.IsletYArray;
        var ir = island.IsletRadiusArray;
        for (var i = 0; i < ix.Length; i++)
        {
            var ex = qx - ix[i];
            var ey = qy - iy[i];
            var v = Math.Sqrt((ex * ex) + (ey * ey)) / ir[i];
            if (v < d)
            {
                d = v;
            }
        }

        return d;
    }

    /// <summary>The terrain of a single hex.</summary>
    public Terrain TerrainAt(HexCoord coord)
    {
        if (_overlay is not null && _overlay.TryGetValue(coord, out var overlaid))
        {
            return overlaid;
        }

        if (_lazyOverlay?.Invoke(coord) is { } lazyOverlaid)
        {
            return lazyOverlaid;
        }

        var seed = SeedTerrainAt(coord);
        // SeedTerrainAt answers Sea exactly where no green island is, so the wasted layer needs no green-depth check here.
        return _wastedRevealed && seed == Terrain.Sea ? WastedLandTerrainAt(coord) : seed;
    }

    /// <summary>The terrain the seed alone gives a hex (never a bog or a lake).</summary>
    public Terrain SeedTerrainAt(HexCoord coord)
    {
        var closest = ClosestIsland(coord, wasted: false);
        if (closest is null)
        {
            return Terrain.Sea;
        }

        var (island, depth, qx, qy) = closest.Value;
        if (depth > _options.BeachThreshold && SeesSea(coord, wasted: false))
        {
            return Terrain.Sand;
        }

        if (MountainAt(coord, island, depth, qx, qy))
        {
            return Terrain.Mountain;
        }

        return GroveForestAt(coord.Q, coord.R) ? Terrain.Forest : Terrain.Grass;
    }

    /// <summary>
    /// How close (in hex steps) open sea must be for a hex past <see cref="WorldGenerationOptions.BeachThreshold"/> to be
    /// sand — mirrors the frontend's <c>BEACH_SEA_RADIUS</c>. The depth alone is not enough: the domain warp and the
    /// shoreline noise make interior "saddles" where the depth climbs close to 1 without the coast opening there, which
    /// put beach bands deep inland. 2 keeps the usual 1-2 hex wide beach of a real coast whole (1 halves it).
    /// </summary>
    public const int BeachSeaRadius = 2;

    // The hexes within BeachSeaRadius of the origin (the origin left out), nearest ring first so a real beach
    // finds its sea after a step or two.
    private static readonly HexCoord[] BeachSeaOffsets = HexCoord.Origin.WithinRadius(BeachSeaRadius)
        .Where(c => c != HexCoord.Origin)
        .OrderBy(c => HexCoord.Distance(HexCoord.Origin, c))
        .ToArray();

    // Whether the island shape leaves sea within BeachSeaRadius of the hex. Only the shape's own land test (the depth)
    // is asked, never TerrainAt, so this cannot recurse into the sand rule. A wasted hex asks the wasted shape.
    private bool SeesSea(HexCoord coord, bool wasted)
    {
        foreach (var offset in BeachSeaOffsets)
        {
            if (DepthAt(coord + offset, wasted) is null)
            {
                return true;
            }
        }

        return false;
    }

    // ---- Green-island mountains and forests ---------------------------------------------------
    // Mountains are chains along an island's spine and forests are round groves; wasted islands keep
    // the plain noise rule (WastedTerrainAt). Mirrors worldGenerator.ts bit for bit: no trigonometry
    // anywhere (JS and .NET trig are not guaranteed identical), only + - * / and Sqrt.
    //
    // Seed salts of this block: the odd numbers 601, 603, ... (a range no other noise field uses).
    // A consumer that needs several salts of its own reserves the numbers above its own: the groves'
    // jittered grid uses GroveSalt, +1 and +2; the forest noise uses ForestNoiseSalt and +1..+4.

    /// <summary>Roll of an island's spine id: <c>Hash2(cellCol, cellRow, seed + SpineIdSalt)</c>.</summary>
    public const int SpineIdSalt = 601;

    /// <summary>Sideways drift of a crest along the spine.</summary>
    public const int CrestOffsetSalt = 603;

    /// <summary>Coarse width profile of a crest (passes and massifs).</summary>
    public const int CrestProfileSalt = 605;

    /// <summary>Fine width profile of a crest.</summary>
    public const int CrestProfileFineSalt = 607;

    /// <summary>Coarse rim roughness of the mountains.</summary>
    public const int RimNoiseSalt = 609;

    /// <summary>Fine rim roughness of the mountains.</summary>
    public const int RimNoiseFineSalt = 611;

    /// <summary>Whether a spur arm is rooted in a slot (also mixed with the island id).</summary>
    public const int ArmRootSalt = 613;

    /// <summary>Where along the crest an arm is rooted.</summary>
    public const int ArmPositionSalt = 615;

    /// <summary>Which side of the crest an arm leaves on.</summary>
    public const int ArmSideSalt = 617;

    /// <summary>The angle of an arm against the crest normal.</summary>
    public const int ArmTiltSalt = 619;

    /// <summary>The length of an arm.</summary>
    public const int ArmLengthSalt = 621;

    /// <summary>Rim roughness of the groves.</summary>
    public const int GroveRimSalt = 623;

    /// <summary>Jittered grid of the groves (uses this salt, +1 and +2).</summary>
    public const int GroveSalt = 625;

    /// <summary>Value noise that clusters the groves (uses this salt and +1..+4 inside <c>WarpedNoise</c>).</summary>
    public const int ForestNoiseSalt = 629;

    /// <summary>Mountains exist only up to this depth into the island (1 is the shoreline).</summary>
    public const double MountainMaxDepth = 0.8;

    /// <summary>An island whose half-width is above this gets a second, parallel crest.</summary>
    public const double SecondCrestMinWidth = 26;

    /// <summary>Crest width stops growing with the island's half-width at this value.</summary>
    public const double CrestFullWidth = 22;

    /// <summary>Spacing (hexes) of the slots where a spur arm can be rooted along a crest.</summary>
    public const double ArmSpacing = 9;

    /// <summary>Share of arm slots that stay empty.</summary>
    public const double ArmSlotEmptyBelow = 0.25;

    /// <summary>Cell size (hexes) of the jittered grid the groves sit on.</summary>
    public const double GroveCell = 9.5;

    /// <summary>Groves exist only for grid cells whose roll is at least this.</summary>
    public const double GroveMinRoll = 0.32;

    /// <summary>Forest where the weighted grove, noise and rim terms beat this.</summary>
    public const double ForestThreshold = 0.43;

    /// <summary>Weight of the grove field in the forest blend.</summary>
    public const double GroveWeight = 0.65;

    /// <summary>Weight of the clustering noise in the forest blend.</summary>
    public const double ForestNoiseWeight = 0.35;

    /// <summary>Weight of the rim roughness in the forest blend.</summary>
    public const double GroveRimWeight = 0.12;

    /// <summary>Wavelength (hexes) of the noise that clusters the groves.</summary>
    public const double ForestNoiseCell = 9;

    /// <summary>Domain warp (hexes) of the noise that clusters the groves.</summary>
    public const double ForestNoiseWarp = 2.5;

    // cos(0.6) and sin(0.6), written out so no platform has to compute them.
    private const double Cos06 = 0.8253356149096783;
    private const double Sin06 = 0.5646424733950354;

    private static readonly double Sqrt3 = Math.Sqrt(3);

    /// <summary>Where a hex sits relative to its island's spine (the coast-warped offset space).</summary>
    /// <param name="S">Arc length along the spine (hexes).</param>
    /// <param name="D">Signed distance from the spine (hexes).</param>
    /// <param name="W">Half-width of the island there.</param>
    /// <param name="Len">Total spine length.</param>
    /// <param name="Id">A per-island roll in [0, 1).</param>
    public readonly record struct Spine(double S, double D, double W, double Len, double Id);

    /// <summary>
    /// The spine coordinates of the point (<paramref name="qx"/>, <paramref name="qy"/>) (relative to the
    /// island's centre, coast-warped) on <paramref name="island"/>: the nearest spine segment by distance /
    /// half-width. <see langword="null"/> for an island with fewer than two spine points. Islets are not
    /// part of the spine. Mirrors <c>spineAt</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    public Spine? SpineAt(IslandShape island, double qx, double qy)
    {
        var sx = island.SpineXArray;
        var sy = island.SpineYArray;
        var w = island.WidthArray;
        var n = sx.Length;
        if (n < 2)
        {
            return null;
        }

        double len = 0;
        for (var k = 0; k < n - 1; k++)
        {
            var ex = sx[k + 1] - sx[k];
            var ey = sy[k + 1] - sy[k];
            len += Math.Sqrt((ex * ex) + (ey * ey));
        }

        double acc = 0;
        var bestV = double.PositiveInfinity;
        double bs = 0;
        double bd = 0;
        double bw = 0;
        for (var k = 0; k < n - 1; k++)
        {
            var x0 = sx[k];
            var y0 = sy[k];
            var dx = sx[k + 1] - x0;
            var dy = sy[k + 1] - y0;
            var l2 = (dx * dx) + (dy * dy);
            var l = Math.Sqrt(l2);
            var t = l2 > 0 ? (((qx - x0) * dx) + ((qy - y0) * dy)) / l2 : 0.0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            var ex = qx - (x0 + (t * dx));
            var ey = qy - (y0 + (t * dy));
            var wk = w[k] + ((w[k + 1] - w[k]) * t);
            var dist = Math.Sqrt((ex * ex) + (ey * ey));
            var v = dist / wk;
            if (v < bestV)
            {
                bestV = v;
                bs = acc + (t * l);
                bd = ((((dx * ey) - (dy * ex)) >= 0) ? 1 : -1) * dist;
                bw = wk;
            }

            acc += l;
        }

        return new Spine(bs, bd, bw, len, ValueNoise.Hash2(island.CellCol, island.CellRow, _options.Seed + SpineIdSalt));
    }

    private static double Smoothstep(double a, double b, double x)
    {
        var t = Math.Min(1, Math.Max(0, (x - a) / (b - a)));
        return t * t * (3 - (2 * t));
    }

    // Value noise sampled in cartesian space (hex centres, no axial shear) with a two-axis domain warp
    // and two lattices rotated against each other, so the blobs are round and the square lattice hides.
    // Uses seed + 1 .. seed + 4.
    private static double WarpedNoise(int q, int r, int seed, double cell, double warp)
    {
        var x = 1.5 * q;
        var y = Sqrt3 * (r + (q / 2.0));
        var wx = x + ((ValueNoise.Sample(x, y, seed + 1, cell * 1.7) - 0.5) * 2 * warp);
        var wy = y + ((ValueNoise.Sample(x, y, seed + 2, cell * 1.7) - 0.5) * 2 * warp);
        var a = ValueNoise.Sample(wx, wy, seed + 3, cell);
        var b = ValueNoise.Sample((wx * Cos06) - (wy * Sin06), (wx * Sin06) + (wy * Cos06), seed + 4, cell);
        return (a + b) / 2;
    }

    // One crest of a chain at arc length sAt: sideways offset from the spine and half-width (0 at a pass).
    private (double Off, double Half) CrestAt(Spine sp, int crest, double offFrac, double passBelow, double maxHalf, double sAt)
    {
        var seed = _options.Seed;
        var y = (sp.Id * 1000) + crest;
        var off = (offFrac + ((ValueNoise.Sample(sAt, y, seed + CrestOffsetSalt, 45) - 0.5) * 0.7)) * sp.W;
        var prof = (0.7 * ValueNoise.Sample(sAt, y, seed + CrestProfileSalt, 13))
            + (0.3 * ValueNoise.Sample(sAt, y, seed + CrestProfileFineSalt, 5));
        var k = (prof - passBelow) / (1 - passBelow);
        var half = k <= 0 ? 0 : 1.3 + (maxHalf * Math.Sqrt(k));
        var endFade = Smoothstep(0, 0.1, Math.Min(sAt, sp.Len - sAt) / Math.Max(1, sp.Len));
        var scale = Math.Min(1, sp.W / CrestFullWidth);
        return (off, half * endFade * scale);
    }

    // Green islands only: wasted islands never dispatch on GenerationVersion.
    private bool MountainAt(HexCoord coord, IslandShape island, double t, double qx, double qy) => _options.GenerationVersion switch
    {
        GenerationVersions.V1 => MountainV1At(coord.Q, coord.R, t, t > MountainMaxDepth ? null : SpineAt(island, qx, qy)),
        // Version 3 changes only rivers and bogs: its terrain and mountains are version 2's.
        >= GenerationVersions.V2 => PeakPlanOf(island)!.Mountains.Contains(coord),
        var v => throw new NotSupportedException($"Generation version {v} is not implemented."),
    };

    // One peak plan per green island, built on first use. Building one reads only ClosestIsland/SpineAt (never
    // TerrainAt), so there is no recursion.
    private readonly ConcurrentDictionary<(int Col, int Row), Lazy<PeakPlan>> _peakPlans = new();

    private PeakPlan? PeakPlanOf(IslandShape island) =>
        _options.GenerationVersion < GenerationVersions.V2
            ? null
            : _peakPlans.GetOrAdd(
                (island.CellCol, island.CellRow),
                _ => new Lazy<PeakPlan>(() =>
                {
                    var start = Stopwatch.GetTimestamp();
                    var plan = PeakRule.Plan(_options.Seed, PeakIslandInput(island));
                    Profile?.AddPhase(WorldGenerationPhase.PeakPlans, start);
                    return plan;
                })).Value;

    /// <summary>Set by <see cref="WorldGenerator"/> when it was given a profile: peak plan builds are timed into it.</summary>
    internal WorldGenerationProfile? Profile { get; set; }

    /// <summary>The world seed the peak rule hashes with.</summary>
    internal int PeakSeed => _options.Seed;

    /// <summary>
    /// The peak plan (generation version 2) of green island <paramref name="island"/>; <see langword="null"/>
    /// on a version-1 world. Mirrors <c>peakPlanFor</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    public PeakPlan? PeakPlanFor(IslandShape island)
    {
        ArgumentNullException.ThrowIfNull(island);
        return PeakPlanOf(island);
    }

    /// <summary>
    /// The peak plan of the green island that owns <paramref name="coord"/>; <see langword="null"/> at sea, on wasted
    /// land and on a version-1 world. Mirrors <c>peakPlanAt</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    public PeakPlan? PeakPlanAt(HexCoord coord) =>
        _options.GenerationVersion >= GenerationVersions.V2 && ClosestIsland(coord, wasted: false) is { } c
            ? PeakPlanOf(c.Island)
            : null;

    // The hex axes as offset-space (col, row) vectors: game directions 0 (1, 0.5), 1 (1, -0.5) and 2 (0, -1) (and
    // their opposites); a step in q moves the row by half a hex on average.
    private static readonly double[] PeakAxisCol = [1, 1, 0];
    private static readonly double[] PeakAxisRow = [0.5, -0.5, -1];

    /// <summary>
    /// The hex axis (a: game directions a and a + 3) most along the spine segment nearest (<paramref name="qx"/>,
    /// <paramref name="qy"/>), the segment <see cref="SpineAt"/> picks. Mirrors <c>spineAxisAt</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    public static int SpineAxisAt(IslandShape island, double qx, double qy)
    {
        var sx = island.SpineXArray;
        var sy = island.SpineYArray;
        var w = island.WidthArray;
        var n = sx.Length;
        var bestV = double.PositiveInfinity;
        double bdx = 0;
        double bdy = 0;
        for (var k = 0; k < n - 1; k++)
        {
            var x0 = sx[k];
            var y0 = sy[k];
            var dx = sx[k + 1] - x0;
            var dy = sy[k + 1] - y0;
            var l2 = (dx * dx) + (dy * dy);
            var t = l2 > 0 ? (((qx - x0) * dx) + ((qy - y0) * dy)) / l2 : 0.0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            var ex = qx - (x0 + (t * dx));
            var ey = qy - (y0 + (t * dy));
            var wk = w[k] + ((w[k + 1] - w[k]) * t);
            var v = Math.Sqrt((ex * ex) + (ey * ey)) / wk;
            if (v < bestV)
            {
                bestV = v;
                bdx = dx;
                bdy = dy;
            }
        }

        var best = 0;
        double bestScore = -1;
        for (var a = 0; a < 3; a++)
        {
            var dot = (bdx * PeakAxisCol[a]) + (bdy * PeakAxisRow[a]);
            var score = dot * dot / ((PeakAxisCol[a] * PeakAxisCol[a]) + (PeakAxisRow[a] * PeakAxisRow[a]));
            if (score > bestScore)
            {
                bestScore = score;
                best = a;
            }
        }

        return best;
    }

    /// <summary>
    /// What the peak rule reads of green island <paramref name="island"/>: its land (every hex whose closest island it
    /// is) and the hexes where a mountain may stand, both sorted by (q, r). Mirrors <c>peakIslandInput</c> in
    /// <c>worldGenerator.ts</c>.
    /// </summary>
    public PeakIslandInput PeakIslandInput(IslandShape island)
    {
        ArgumentNullException.ThrowIfNull(island);
        var land = new List<HexCoord>();
        var eligible = new List<PeakEligibleCell>();
        double len = 0;
        for (var col = island.MinCol; col <= island.MaxCol; col++)
        {
            for (var row = island.MinRow; row <= island.MaxRow; row++)
            {
                var coord = HexCoord.FromOddQ(new OffsetCoord(col, row));
                if (ClosestIsland(coord, wasted: false) is not { } c
                    || c.Island.CellCol != island.CellCol || c.Island.CellRow != island.CellRow)
                {
                    continue;
                }

                land.Add(coord);
                if (c.Depth > MountainMaxDepth || SpineAt(island, c.Qx, c.Qy) is not { } sp)
                {
                    continue;
                }

                len = sp.Len;
                eligible.Add(new PeakEligibleCell(coord.Q, coord.R, sp.S, sp.D, sp.W, SpineAxisAt(island, c.Qx, c.Qy)));
            }
        }

        land.Sort((a, b) => a.Q != b.Q ? a.Q.CompareTo(b.Q) : a.R.CompareTo(b.R));
        eligible.Sort((a, b) => a.Q != b.Q ? a.Q.CompareTo(b.Q) : a.R.CompareTo(b.R));
        return new PeakIslandInput(island.CellCol, island.CellRow, len, land, eligible);
    }

    /// <summary>
    /// Whether green-island hex (<paramref name="q"/>, <paramref name="r"/>) at depth <paramref name="t"/> is
    /// mountain: chains along the island's spine (a second parallel chain on wide islands) with passes, a rough
    /// rim, and tapered spur arms off the massifs. Mirrors <c>mountainV1At</c> in <c>worldGenerator.ts</c>.
    /// </summary>
    public bool MountainV1At(int q, int r, double t, Spine? spine)
    {
        if (spine is not { } sp || t > MountainMaxDepth)
        {
            return false;
        }

        var seed = _options.Seed;
        var x = 1.5 * q;
        var y = Sqrt3 * (r + (q / 2.0));
        var fine = (0.8 * (ValueNoise.Sample(x, y, seed + RimNoiseSalt, 3.5) - 0.5))
            + (0.2 * (ValueNoise.Sample(x, y, seed + RimNoiseFineSalt, 2.2) - 0.5));
        var crests = new List<(int Crest, double OffFrac, double Pass, double MaxHalf)> { (0, 0, 0.36, 6.5) };
        if (sp.W > SecondCrestMinWidth)
        {
            crests.Add((1, sp.Id < 0.5 ? 0.55 : -0.55, 0.5, 4.5));
        }

        var idRoll = (int)Math.Floor(sp.Id * 1e5);
        foreach (var (crest, offFrac, pass, maxHalf) in crests)
        {
            var c = CrestAt(sp, crest, offFrac, pass, maxHalf, sp.S);
            if (Math.Abs(sp.D - c.Off) < c.Half * (1 + (0.8 * fine)))
            {
                return true;
            }

            // spur arms: rooted every ~ArmSpacing hexes along the crest at a massif, tapering away from it at an angle;
            // every arm roll is keyed on the island too, so islands don't share their arm layout
            var armRow = crest + (2 * idRoll);
            var k0 = (int)Math.Floor(sp.S / ArmSpacing);
            for (var kk = k0 - 2; kk <= k0 + 2; kk++)
            {
                if (ValueNoise.Hash2(kk, armRow, seed + ArmRootSalt) < ArmSlotEmptyBelow)
                {
                    continue;
                }

                var s0 = (kk + 0.2 + (0.6 * ValueNoise.Hash2(kk, armRow, seed + ArmPositionSalt))) * ArmSpacing;
                var root = CrestAt(sp, crest, offFrac, pass, maxHalf, s0);
                if (root.Half < 2.5)
                {
                    continue; // arms only off a massif, never off a pass
                }

                var side = ValueNoise.Hash2(kk, armRow, seed + ArmSideSalt) < 0.5 ? -1 : 1;

                // angle from the crest normal (up to about 0.8 rad) as a rational rotation: sin/cos of 2*atan(u)
                var u = (ValueNoise.Hash2(kk, armRow, seed + ArmTiltSalt) - 0.5) * 0.85;
                var sinT = (2 * u) / (1 + (u * u));
                var cosT = (1 - (u * u)) / (1 + (u * u));
                var armLen = 4 + (8 * ValueNoise.Hash2(kk, armRow, seed + ArmLengthSalt));
                var ax = s0;
                var ay = root.Off + (side * root.Half * 0.6);
                var bx = ax + (sinT * (armLen + (root.Half * 0.4)));
                var by = ay + (side * cosT * (armLen + (root.Half * 0.4)));
                var dx = bx - ax;
                var dy = by - ay;
                var l2 = (dx * dx) + (dy * dy);
                var v = (((sp.S - ax) * dx) + ((sp.D - ay) * dy)) / l2;
                v = v < 0 ? 0 : v > 1 ? 1 : v;
                var ex = sp.S - (ax + (v * dx));
                var ey = sp.D - (ay + (v * dy));
                var dist = Math.Sqrt((ex * ex) + (ey * ey));
                var w = (0.55 * root.Half * (1 - v)) + (0.7 * v);
                if (dist < w * (1 + (0.8 * fine)))
                {
                    return true;
                }
            }
        }

        return false;
    }

    /// <summary>
    /// Whether a green-island hex that is not mountain is forest: round groves on a jittered grid, blended
    /// with a warped noise so woods cluster, with a rough rim. Mirrors <c>groveForestAt</c> in
    /// <c>worldGenerator.ts</c>.
    /// </summary>
    public bool GroveForestAt(int q, int r)
    {
        var seed = _options.Seed;
        var x = 1.5 * q;
        var y = Sqrt3 * (r + (q / 2.0));
        var fine = ValueNoise.Sample(x, y, seed + GroveRimSalt, 3) - 0.5;
        var cx = (int)Math.Floor(x / GroveCell);
        var cy = (int)Math.Floor(y / GroveCell);
        double g = 0;
        for (var i = -2; i <= 2; i++)
        {
            for (var j = -2; j <= 2; j++)
            {
                var gx = cx + i;
                var gy = cy + j;
                var h = ValueNoise.Hash2(gx, gy, seed + GroveSalt + 2);
                if (h < GroveMinRoll)
                {
                    continue;
                }

                var fx = (gx + 0.1 + (0.8 * ValueNoise.Hash2(gx, gy, seed + GroveSalt))) * GroveCell;
                var fy = (gy + 0.1 + (0.8 * ValueNoise.Hash2(gx, gy, seed + GroveSalt + 1))) * GroveCell;
                var ex = x - fx;
                var ey = y - fy;
                var rad = 1.8 + (5.2 * h * h);
                g = Math.Max(g, 1 - (Math.Sqrt((ex * ex) + (ey * ey)) / (rad * 1.6)));
            }
        }

        var n = WarpedNoise(q, r, seed + ForestNoiseSalt, ForestNoiseCell, ForestNoiseWarp);
        return (GroveWeight * g) + (ForestNoiseWeight * n) + (GroveRimWeight * fine) > ForestThreshold;
    }

    /// <summary>
    /// The terrain of a single hex if it belongs to a wasted island — sea
    /// (i.e. hidden) everywhere else, including on every green island. See
    /// <see cref="WastedDepthAt"/> and the class remarks. Unlike
    /// <see cref="TerrainAt"/>, this is not what plain game logic queries:
    /// wasted land stays sea to <see cref="TerrainAt"/> until the world's
    /// endboss is triggered. A sampler made with
    /// <see cref="WithWastedRevealed"/> then answers this layer from
    /// <see cref="TerrainAt"/> itself.
    /// </summary>
    // Wasted islands never dispatch on GenerationVersion: they always use their own noise rule.
    public Terrain WastedTerrainAt(HexCoord coord)
    {
        // Never on a green island: this guarantees wasted land can never fuse
        // with (or hide inside) a green island's own footprint.
        if (IslandDepthAt(coord) is not null)
        {
            return Terrain.Sea;
        }

        return WastedLandTerrainAt(coord);
    }

    /// <summary><see cref="WastedTerrainAt"/> for a hex already known to be outside every green island.</summary>
    private Terrain WastedLandTerrainAt(HexCoord coord)
    {
        var depth = WastedDepthAt(coord);
        if (depth is null || depth > 1.0)
        {
            return Terrain.Sea;
        }

        // Nor may it touch green land through any of its six neighbours —
        // this is what stops a wasted island from growing a land bridge onto
        // a green island's coast.
        // Seed terrain, not TerrainAt: it mirrors the frontend's pure-seed isLand and what world generation saw (the plain
        // sampler, where both agree); TerrainAt would also recurse on a revealed sampler.
        foreach (var neighbour in coord.Neighbours())
        {
            if (SeedTerrainAt(neighbour).IsLand())
            {
                return Terrain.Sea;
            }
        }

        if (depth > _options.BeachThreshold && SeesSea(coord, wasted: true))
        {
            return Terrain.Sand;
        }

        var rockiness = ValueNoise.Sample(coord.Q, coord.R, _options.Seed + 2, 2.5);

        if (depth < _options.MountainThreshold && rockiness > _options.MountainRockiness)
        {
            return Terrain.Mountain;
        }

        return rockiness > _options.ForestRockiness ? Terrain.Forest : Terrain.Grass;
    }

    public bool IsLand(HexCoord coord) => TerrainAt(coord).IsLand();

    /// <summary>
    /// A land hex bordering at least one sea neighbour — see
    /// <see cref="Shoreline.IsShoreline"/>, which this just applies against
    /// this sampler's own <see cref="TerrainAt"/>.
    /// </summary>
    public bool IsShoreline(HexCoord coord) => Shoreline.IsShoreline(coord, TerrainAt);

    /// <summary>A sea hex with at least one land neighbour — the coastal-water ring around every island.</summary>
    public bool IsCoastalWater(HexCoord coord) => TerrainAt(coord) == Terrain.Sea && BordersLand(coord);

    /// <summary>An inland-lake hex with at least one land neighbour: the only inland-lake hex a Fishing Hut may stand on.</summary>
    public bool IsInlandLakeShore(HexCoord coord) => TerrainAt(coord) == Terrain.InlandLake && BordersLand(coord);

    private bool BordersLand(HexCoord coord)
    {
        foreach (var neighbour in coord.Neighbours())
        {
            if (IsLand(neighbour))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Which of the six art-pack rotations a hex renders with. Coastal water
    /// faces the land it borders; everything else gets a cosmetic, seed-stable
    /// rotation so the map doesn't read as one repeated tile stamped everywhere.
    /// </summary>
    /// <param name="overrideOrientation">
    /// Forces the result regardless of terrain — the hook a river (which needs
    /// its own rotation to keep its flow direction visually continuous between
    /// tiles) overrides through, once rivers are generated.
    /// </param>
    public TileOrientation OrientationAt(HexCoord coord, TileOrientation? overrideOrientation = null)
    {
        if (overrideOrientation is { } forced)
        {
            return forced;
        }

        return IsCoastalWater(coord) || IsInlandLakeShore(coord) ? CoastalOrientation(coord) : DefaultOrientation(coord);
    }

    /// <summary>
    /// The orientation a fishing hut on <paramref name="coord"/> should
    /// render with — the <see cref="OrientationAt"/> override hook, fed a
    /// building-specific answer instead of a river's.
    /// </summary>
    /// <remarks>
    /// <see cref="CoastalOrientation"/> alone isn't good enough here: it
    /// averages every land neighbour a coastal-water hex has, which is fine
    /// for plain water with no owner, but a fishing hut belongs to one
    /// settlement and its art has a dock, a single fixed connection to land —
    /// it must face the hex's land neighbour actually closest to that
    /// settlement's own centre (its own shore), not a blend that could point
    /// at someone else's coastline or a gap between two.
    /// </remarks>
    public TileOrientation FishingHutOrientation(HexCoord coord, HexCoord settlementCentre)
    {
        var neighbours = coord.Neighbours();
        var bestIndex = 0;
        var bestDistance = int.MaxValue;

        for (var i = 0; i < neighbours.Length; i++)
        {
            if (!IsLand(neighbours[i]))
            {
                continue;
            }

            var distance = neighbours[i].DistanceTo(settlementCentre);
            if (distance < bestDistance)
            {
                bestDistance = distance;
                bestIndex = i;
            }
        }

        return (TileOrientation)bestIndex;
    }

    /// <summary>
    /// The direction a coastal-water hex's land neighbours sit in, as a compass
    /// point on the hex's own six-direction wheel: each land neighbour
    /// contributes a unit vector at its direction's angle (60° apart, matching
    /// <see cref="HexCoord.Directions"/>'s order), and the summed vector is
    /// snapped to the nearest of those six directions.
    /// </summary>
    private TileOrientation CoastalOrientation(HexCoord coord)
    {
        var neighbours = coord.Neighbours();
        var sumX = 0.0;
        var sumY = 0.0;
        var firstLandIndex = -1;

        for (var i = 0; i < neighbours.Length; i++)
        {
            if (!IsLand(neighbours[i]))
            {
                continue;
            }

            if (firstLandIndex < 0)
            {
                firstLandIndex = i;
            }

            var angle = i * (Math.PI / 3.0);
            sumX += Math.Cos(angle);
            sumY += Math.Sin(angle);
        }

        // Opposite land neighbours (e.g. a one-hex-wide strait) can cancel the
        // vector to (near) zero — a small epsilon rather than an exact `==
        // 0.0` check, because two land neighbours 180 degrees apart don't
        // reliably sum their sin/cos terms to bit-exact zero (this is where
        // the .NET and JS Math libraries' cos/sin/atan2 diverge at the ULP
        // level, and atan2 near the origin is extremely sensitive to that —
        // the frontend mirror uses the same epsilon so both land on the same
        // orientation for these hexes). Falling back to the first land
        // direction found keeps the pick deterministic instead of an
        // arbitrary default.
        const double zeroEpsilon = 1e-9;
        if (Math.Abs(sumX) < zeroEpsilon && Math.Abs(sumY) < zeroEpsilon)
        {
            return (TileOrientation)firstLandIndex;
        }

        var resultAngle = Math.Atan2(sumY, sumX);
        if (resultAngle < 0)
        {
            resultAngle += 2.0 * Math.PI;
        }

        // AwayFromZero, not the .NET default (ToEven/banker's rounding): the
        // frontend mirror (worldGenerator.ts) uses JS's Math.round, which
        // always rounds an exact .5 up rather than to the nearest even
        // integer. resultAngle/(pi/3) is always >= 0 here, so "away from
        // zero" and "round half up" agree — this only changes the handful of
        // hexes whose land-neighbour vector lands exactly on a 30° boundary,
        // but without it those hexes silently pick a different orientation
        // than the client renders, breaking the frontend/backend parity this
        // whole function exists for.
        var index = (int)Math.Round(resultAngle / (Math.PI / 3.0), MidpointRounding.AwayFromZero) % 6;
        return (TileOrientation)index;
    }

    /// <summary>Seed-stable cosmetic rotation for tiles that don't face anything in particular.</summary>
    private TileOrientation DefaultOrientation(HexCoord coord)
    {
        var hash = ValueNoise.Hash2(coord.Q, coord.R, _options.Seed + 29);
        var index = (int)(hash * 6.0);
        if (index > 5)
        {
            index = 5;
        }

        return (TileOrientation)index;
    }

    /// <summary>
    /// Per-terrain variant count the tile art pack actually has, everything else
    /// falling back to 1. Grass has a plain top image plus <c>variant000</c>-
    /// <c>variant002</c> (4); forest has a plain image plus <c>variant000</c>-
    /// <c>variant002</c> (4, weighted: see <see cref="ForestVariantWeights"/>); mountain has four distinct shapes — Cone, Table,
    /// Saddleback, Corrie (<see cref="MountainShape"/>) — each its own
    /// composited (not base/top split) render, so <see cref="VariantAt"/>'s
    /// index doubles as that enum's numeric value; see <see cref="MountainShapeAt"/>. Sand has a plain image plus
    /// <c>variant000</c>-<c>variant007</c> (9, weighted: see <see cref="SandVariantWeights"/>).
    /// </summary>
    private static readonly IReadOnlyDictionary<Terrain, int> VariantCounts = new Dictionary<Terrain, int>
    {
        [Terrain.Grass] = 4,
        [Terrain.Forest] = 4,
        [Terrain.Mountain] = 4,
        [Terrain.Sand] = 9,

        // Bog: the plain moss plus variant001-008 (open mire x3, ore seep, fen, peat cuttings, birch copse, seep chain).
        // The client draws variant006 (peat cuttings) as plain moss (textures.ts RETIRED_BOG_VARIANTS); its slot stays so
        // the other looks keep theirs.
        [Terrain.Bog] = 9,

        // Lake: the plain water plus variant001-003 (islet, moss mat, reed island). variant004 (fish weir), 005 (ore boat)
        // and 006 (fishing boat) are placed by the buildings that use them, never rolled here.
        [Terrain.Lake] = 4,
    };

    /// <summary>
    /// Top-variant weights for a living forest: plain (open clearing), variant000 (full forest), variant001 (fairy-ring
    /// glade), variant002 (forest tarn) — mirrors the frontend's <c>FOREST_VARIANT_WEIGHTS</c>.
    /// </summary>
    public static readonly double[] ForestVariantWeights = { 0.04, 0.84, 0.06, 0.06 };

    /// <summary>
    /// Top-variant weights for a living sand tile: index 0 is the plain sand, index N is <c>variant(N-1)</c> — 1 dunes,
    /// 2 driftwood, 3 boulders, 4 wreck, 5 whale bones, 6 upturned boat and cairn, 7 sand castle, 8 driftwood pile —
    /// mirrors the frontend's <c>SAND_VARIANT_WEIGHTS</c>.
    /// </summary>
    public static readonly double[] SandVariantWeights = { 0.62, 0.12, 0.08, 0.08, 0.01, 0.01, 0.02, 0.01, 0.05 };

    /// <summary>
    /// Weights of the living mountain's four shapes, by <see cref="MountainShape"/> index: Cone, Table, Saddleback, Corrie. The
    /// flat-topped Table is a rare accent; the other three share the rest — mirrors the frontend's <c>MOUNTAIN_SHAPE_WEIGHTS</c>.
    /// </summary>
    public static readonly double[] MountainShapeWeights = { 0.37, 0.03, 0.3, 0.3 };

    /// <summary>Wavelength (hexes) of the taiga/birch biome noise — mirrors <c>FOREST_BIOME_SCALE</c>.</summary>
    public const double ForestBiomeScale = 14;

    /// <summary>Seed offset of the biome noise — mirrors <c>FOREST_BIOME_SALT</c>.</summary>
    public const int ForestBiomeSalt = 137;

    /// <summary>Seed offset of the per-hex mixed-wood roll — mirrors <c>FOREST_MIXED_SALT</c>.</summary>
    public const int ForestMixedSalt = 139;

    /// <summary>Chance of mixed wood away from a biome boundary — mirrors <c>FOREST_MIXED_BASE_CHANCE</c>.</summary>
    public const double ForestMixedBaseChance = 0.2;

    /// <summary>Extra mixed-wood chance exactly on the boundary — mirrors <c>FOREST_MIXED_BOUNDARY_BONUS</c>.</summary>
    public const double ForestMixedBoundaryBonus = 0.4;

    /// <summary>Half-width of the noise band around 0.5 with a raised mixed-wood chance — mirrors <c>FOREST_MIXED_BAND</c>.</summary>
    public const double ForestMixedBand = 0.06;

    /// <summary>
    /// Which wood a living forest hex is: large taiga or birch regions (coarse value noise thresholded at 0.5) with
    /// mixed wood sprinkled into both, denser on the boundary. Only meaningful for a Forest hex that is not wasted
    /// (wasted forests stay dead forest); mirrors the frontend's <c>forestKindAt</c>.
    /// </summary>
    public ForestKind ForestKindAt(HexCoord coord)
    {
        var n = ValueNoise.Sample(coord.Q, coord.R, _options.Seed + ForestBiomeSalt, ForestBiomeScale);
        var p = ForestMixedBaseChance + ForestMixedBoundaryBonus * Math.Max(0, 1 - Math.Abs(n - 0.5) / ForestMixedBand);
        if (ValueNoise.Hash2(coord.Q, coord.R, _options.Seed + ForestMixedSalt) < p)
        {
            return ForestKind.Mixed;
        }

        return n >= 0.5 ? ForestKind.Taiga : ForestKind.Birch;
    }

    /// <summary>
    /// Which of the four mountain shapes (<see cref="MountainShape"/>) a hex
    /// renders with — <see cref="VariantAt"/>'s own index for
    /// <see cref="Terrain.Mountain"/>, just typed. Meaningless for a hex that
    /// isn't a mountain, same as <see cref="VariantAt"/> itself.
    /// </summary>
    public MountainShape MountainShapeAt(HexCoord coord) => (MountainShape)VariantAt(coord);

    /// <summary>
    /// Which spring-capable mountain shape (<see cref="MountainShape.Saddleback"/>
    /// or <see cref="MountainShape.Corrie"/>) a hex should render as once it's
    /// known to carry a river's <see cref="RiverTileShape.Spring"/> tile —
    /// only those two shapes shipped a <c>_spring</c> art cut (see
    /// <see cref="MountainShapeExtensions.IsSpringCapable"/>), so a spring
    /// always renders as one of them regardless of what <see cref="MountainShapeAt"/>
    /// would otherwise have picked for the same coordinate. Pure and
    /// independent of whether the coordinate actually ends up being a spring
    /// — the caller (river rendering) is what knows that, the same way
    /// <see cref="FishingHutOrientation"/> is a pure answer fed to an
    /// external override hook rather than state stored anywhere.
    /// </summary>
    public MountainShape SpringMountainShapeAt(HexCoord coord)
    {
        var hash = ValueNoise.Hash2(coord.Q, coord.R, _options.Seed + 37);
        return hash < 0.5 ? MountainShape.Saddleback : MountainShape.Corrie;
    }

    /// <summary>
    /// Which crop <paramref name="islandCentre"/>'s island grows — every Grass
    /// hex on that island shares this one answer (see <see cref="SoilType"/>),
    /// so the caller hashes by the island's centre once rather than per hex.
    /// Same pattern as <see cref="SpringMountainShapeAt"/>, a different salt.
    /// </summary>
    public SoilType SoilAt(HexCoord islandCentre)
    {
        var hash = ValueNoise.Hash2(islandCentre.Q, islandCentre.R, _options.Seed + 41);
        return hash < 0.5 ? SoilType.Wheat : SoilType.Pumpkin;
    }

    /// <summary>
    /// Seed-stable variant index for a hex, in <c>[0, N)</c> where <c>N</c> is
    /// however many variants <see cref="VariantCounts"/> knows the art pack has
    /// for that terrain (1 — i.e. always variant 0 — for anything not listed).
    /// Capping the range this way *is* the fallback: a terrain with fewer
    /// variants than the pack's richest one never gets asked for a variant it
    /// doesn't have.
    /// </summary>
    public int VariantAt(HexCoord coord)
    {
        var terrain = TerrainAt(coord);
        var count = VariantCounts.TryGetValue(terrain, out var known) ? known : 1;
        if (count <= 1)
        {
            return 0;
        }

        var hash = ValueNoise.Hash2(coord.Q, coord.R, _options.Seed + 31);
        if (terrain == Terrain.Forest)
        {
            return WeightedIndex(hash, ForestVariantWeights);
        }

        if (terrain == Terrain.Sand)
        {
            return WeightedIndex(hash, SandVariantWeights);
        }

        if (terrain == Terrain.Mountain)
        {
            // Version 2: the shape comes from the cell's role in its island's peak plan.
            if (PeakPlanAt(coord)?.ShapeAt(coord) is { } peakShape)
            {
                return (int)peakShape;
            }

            return WeightedIndex(hash, MountainShapeWeights);
        }

        var index = (int)(hash * count);
        return index >= count ? count - 1 : index;
    }

    /// <summary>
    /// Salt for <see cref="RiverVariantAt"/> — the next unused prime
    /// continuing the per-hex-property sequence this class already uses
    /// (<see cref="DefaultOrientation"/> +29, <see cref="VariantAt"/> +31,
    /// <see cref="SpringMountainShapeAt"/> +37, <see cref="SoilAt"/> +41):
    /// far enough past that cluster, and past <c>RiverGenerator</c>'s own
    /// per-island noise salts, that <see cref="ValueNoise.Hash2"/>'s weak
    /// seed-mixing (see <c>WASTED_VARIANT_SALT</c>'s doc comment on the
    /// frontend, <c>worldGenerator.ts</c>) can't correlate this pick with a
    /// neighbouring one.
    /// </summary>
    private const int RiverVariantSalt = 67;

    private static readonly double[] River180Weights = { 0.4, 0.4, 0.2 };
    private static readonly double[] River120Weights = { 0.4, 0.4, 0.2 };
    private static readonly double[] River60Weights = { 0.85, 0.15 };

    /// <summary>
    /// Picks an index from <paramref name="weights"/> (assumed to sum to
    /// ~1) using a <c>[0, 1)</c> roll <paramref name="hash"/> — mirrors the
    /// frontend's <c>weightedIndex</c> exactly.
    /// </summary>
    private static int WeightedIndex(double hash, double[] weights)
    {
        double acc = 0;
        for (var i = 0; i < weights.Length; i++)
        {
            acc += weights[i];
            if (hash < acc)
            {
                return i;
            }
        }

        return weights.Length - 1;
    }

    /// <summary>
    /// Which river-art variant a <see cref="RiverTileShape.Straight"/>/
    /// <see cref="RiverTileShape.Bend"/>/<see cref="RiverTileShape.Bend60"/>
    /// hex renders with — <see cref="RiverVariant.Plain"/> for every other
    /// shape, since Spring/Confluence/Mouth have no variant art. Mirrors the
    /// frontend's <c>riverVariantAt</c> exactly (same salt, same weights):
    /// Straight and Bend each roll plain/meander/island at 40/40/20, Bend60
    /// rolls plain/loop at 85/15.
    /// </summary>
    public RiverVariant RiverVariantAt(HexCoord coord, RiverTileShape shape)
    {
        if (shape != RiverTileShape.Straight && shape != RiverTileShape.Bend && shape != RiverTileShape.Bend60)
        {
            return RiverVariant.Plain;
        }

        var hash = ValueNoise.Hash2(coord.Q, coord.R, _options.Seed + RiverVariantSalt);
        if (shape == RiverTileShape.Bend60)
        {
            return WeightedIndex(hash, River60Weights) == 0 ? RiverVariant.Plain : RiverVariant.Loop;
        }

        var weights = shape == RiverTileShape.Straight ? River180Weights : River120Weights;
        return WeightedIndex(hash, weights) switch
        {
            0 => RiverVariant.Plain,
            1 => RiverVariant.Meander,
            _ => RiverVariant.Island,
        };
    }
}
