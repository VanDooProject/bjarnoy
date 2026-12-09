using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Movement;

/// <summary>
/// A* pathfinding for land armies and fleets over the hex grid (issue #40
/// phases 2 and 6).
/// </summary>
/// <remarks>
/// <para>
/// Stateless: every call takes its own <c>terrainAt</c> delegate and returns a
/// fresh result, so it needs no database and no map object to be unit tested —
/// a hand-built <c>Dictionary&lt;HexCoord, Terrain&gt;</c> behind a lambda is
/// enough.
/// </para>
/// <para>
/// One search loop, two terrain-cost tables (<see cref="LandTerrainCost"/>/
/// <see cref="SeaTerrainCost"/>), picked by <paramref name="isLandUnit"/> — a
/// land army finds every sea hex impassable and vice versa, so "land-only" and
/// "sea-only" fall out of the same lookup-and-reject shape rather than needing
/// two copies of the A* loop.
/// </para>
/// </remarks>
public static class HexPathfinder
{
    /// <summary>
    /// Per-hex-step cost multiplier by terrain for land units.
    /// <see cref="Terrain.Sea"/> is deliberately absent — it is impassable to
    /// land armies. Every value is &gt;= 1.0, which is what keeps
    /// <see cref="Heuristic"/> (plain hex distance) admissible: it can never
    /// overestimate the true cost of a step.
    /// </summary>
    /// <remarks>
    /// <see cref="Terrain.Mountain"/> is still listed (it is a land terrain, so an army may
    /// stand on one, and the wire contract projects this table) but a land army can no longer
    /// <em>enter</em> one: <see cref="FindPath"/> and <see cref="CumulativeHours"/> reject a
    /// mountain hex unless it carries a crossable river tile (a stream), which costs a flat
    /// <c>1.0 + <see cref="RiverCrossingCost"/></c> whatever lies under it.
    /// </remarks>
    private static readonly IReadOnlyDictionary<Terrain, double> LandTerrainCost = new Dictionary<Terrain, double>
    {
        [Terrain.Grass] = 1.0,
        [Terrain.Sand] = 1.1,
        [Terrain.Forest] = 1.3,
        [Terrain.Mountain] = 2.0,

        // Bogland: twice grass. A Lake and an InlandLake are deliberately absent (impassable to armies and ships).
        [Terrain.Bog] = 2.0,
    };

    /// <summary>
    /// Per-hex-step cost multiplier by terrain for fleets. Every land terrain
    /// is deliberately absent — it is impassable to ships; no docking/beaching
    /// mechanic exists yet (issue #40 design doc defers ferrying land troops
    /// by ship entirely). <see cref="Terrain.Sea"/> costs a flat 1.0 — the
    /// design doc calls for no varying sea terrain (no currents/storm tiles),
    /// so there is nothing to differentiate open water by.
    /// </summary>
    private static readonly IReadOnlyDictionary<Terrain, double> SeaTerrainCost = new Dictionary<Terrain, double>
    {
        [Terrain.Sea] = 1.0,
    };

    /// <summary>The terrain-cost table this phase's isLandUnit flag selects.</summary>
    private static IReadOnlyDictionary<Terrain, double> CostTable(bool isLandUnit) =>
        isLandUnit ? LandTerrainCost : SeaTerrainCost;

    /// <summary>
    /// <see cref="LandTerrainCost"/>, keyed by <see cref="TerrainExtensions.ToWireName"/>
    /// instead of the enum, so the API contract (issue #159 part B — the
    /// client-side range tint) can project the real cost table instead of a
    /// hand-copied literal the frontend would have to keep in sync by hand.
    /// </summary>
    public static IReadOnlyDictionary<string, double> LandTerrainCostByName { get; } =
        LandTerrainCost.ToDictionary(kv => kv.Key.ToWireName(), kv => kv.Value);

    /// <summary>Same as <see cref="LandTerrainCostByName"/>, for <see cref="SeaTerrainCost"/>.</summary>
    public static IReadOnlyDictionary<string, double> SeaTerrainCostByName { get; } =
        SeaTerrainCost.ToDictionary(kv => kv.Key.ToWireName(), kv => kv.Value);

    /// <summary>
    /// Flat cost of crossing a stream, on top of the base 1.0 step: a land army entering a
    /// crossable river hex (one that is not a wide river — see <c>RiverGenerator.IsWideRiver</c>) pays
    /// <c>1.0 + RiverCrossingCost</c> whatever terrain lies under it, instead of the terrain
    /// cost plus this penalty (issue #159 part A set the penalty; the movement rules made wide
    /// rivers and mountains impassable and the stream cost flat). Twice the median generated
    /// river's length and above the median detour-preferring penalty measured across 40 worlds
    /// at default <c>WorldGenerationOptions</c> — see the issue for the full table. Troops
    /// route around a stream at roughly 63% of river tiles.
    /// </summary>
    /// <remarks>
    /// Charged additively on entry only — never on exit, and never as a
    /// separate edge-crossing charge — which is what keeps
    /// stopping/restarting a march mid-river from ever paying the penalty
    /// twice or dodging it altogether (see the issue's "why additive-on-entry"
    /// section). It also keeps every step cost &gt;= 1.0, so <see cref="Heuristic"/>
    /// stays admissible and consistent.
    /// </remarks>
    public const double RiverCrossingCost = 8.0;

    /// <summary>
    /// What a land army pays on top of the ground's own cost to enter a palisade hex that is half open (a land end of a wall that
    /// touches no mountain or wide river): passable for every army at ground + this (grass 1.0 -> 4.0, forest 1.3 -> 4.3, bog 2.0 -> 5.0;
    /// a stream under the end 9.0 -> 12.0) (<c>docs/design/economy.md</c> section 5). The surcharge alone is above every terrain cost
    /// but the stream's, so an open way round is preferred over wading through the gap.
    /// </summary>
    public const double HalfOpenEndCost = 3.0;

    /// <summary>
    /// Extra cost, on top of the base 1.0, of leaving a wide-river hex whose bridge is gone (burnt, or no longer one this army may cross)
    /// while the army stands on it: 1.0 + this = 12 per hex left, so a stranded army wades out slowly rather than being stuck
    /// (<c>docs/design/troop-movement-range.md</c> section 5, "A step is billed half and half").
    /// </summary>
    public const double BurntBridgeLeaveCost = 11.0;

    /// <summary>Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-1 bridge (the causeway): slower than any terrain, quicker than wading a stream.</summary>
    public const double CausewayCrossingCost = 5.0;

    /// <summary>Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-2 bridge (the footbridge).</summary>
    public const double FootbridgeCrossingCost = 3.0;

    /// <summary>Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-3 (king's) or level-4 (guarded) bridge: a little slower than grass, whatever ground lies under the river.</summary>
    public const double KingsBridgeCrossingCost = 0.5;

    /// <summary>The cost of entering a land terrain, or <see langword="null"/> for one a land army cannot enter (sea, lakes).</summary>
    internal static double? LandTerrainCostOf(Terrain terrain) =>
        LandTerrainCost.TryGetValue(terrain, out var cost) ? cost : null;

    /// <summary>
    /// What a land army pays to enter a hex, or <see langword="null"/> if it cannot: the single
    /// rule both <see cref="FindPath"/> and <see cref="CumulativeHours"/> price a step with, in the same precedence as the frontend's
    /// <c>stepCost</c> (hexPath.ts): sea and lakes are not in the cost table; a wide river is impassable unless <paramref name="bridgeCost"/> prices it (a bridge, or a bear rapids ford at the stream price); a stream is a flat
    /// <c>1.0 + <see cref="RiverCrossingCost"/></c> over any land terrain (mountain included); a plain mountain is impassable; a
    /// <paramref name="halfOpen"/> palisade end costs its ground (a stream's flat price included) plus <see cref="HalfOpenEndCost"/>; a <paramref name="blocked"/> hex (a palisade) is
    /// impassable unless <paramref name="friendlyGate"/> holds for it; anything else costs its terrain.
    /// </summary>
    private static double? LandStepCost(
        HexCoord hex, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool>? isRiver,
        Func<HexCoord, bool>? isWideRiver, Func<HexCoord, bool>? blocked,
        Func<HexCoord, bool>? friendlyGate = null, Func<HexCoord, bool>? halfOpen = null,
        Func<HexCoord, double?>? bridgeCost = null, bool leaving = false)
    {
        var terrain = terrainAt(hex);
        if (!LandTerrainCost.TryGetValue(terrain, out var cost))
        {
            return null;
        }

        var river = isRiver is not null && isRiver(hex);
        if (river)
        {
            if (isWideRiver is not null && isWideRiver(hex))
            {
                // A wide river is shut unless a bridge stands on it that this army may cross (the bridge's own price).
                // Leaving it is never shut: with no bridge left the army wades out at 1.0 + BurntBridgeLeaveCost.
                var bridge = bridgeCost?.Invoke(hex);
                return leaving ? bridge ?? 1.0 + BurntBridgeLeaveCost : bridge;
            }

            return 1.0 + RiverCrossingCost + (halfOpen is not null && halfOpen(hex) ? HalfOpenEndCost : 0.0);
        }

        if (terrain == Terrain.Mountain)
        {
            return null;
        }

        if (halfOpen is not null && halfOpen(hex))
        {
            return cost + HalfOpenEndCost;
        }

        if (!leaving && blocked is not null && blocked(hex) && !(friendlyGate is not null && friendlyGate(hex)))
        {
            return null;
        }

        return cost;
    }

    /// <summary>
    /// What a land army pays to <em>leave</em> a hex, or <see langword="null"/> if it never could stand there (sea, lakes, a plain
    /// mountain). Same precedence as <see cref="LandStepCost"/> (the enter price) with two differences: a <paramref name="blocked"/> hex
    /// is not shut (a palisade built under the army is left at its ground or stream price) and a wide river with no crossable bridge
    /// costs <c>1.0 + <see cref="BurntBridgeLeaveCost"/></c>. For every hex the enter price accepts, both prices are equal.
    /// </summary>
    private static double? LandLeaveCost(
        HexCoord hex, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool>? isRiver,
        Func<HexCoord, bool>? isWideRiver, Func<HexCoord, bool>? blocked,
        Func<HexCoord, bool>? friendlyGate = null, Func<HexCoord, bool>? halfOpen = null,
        Func<HexCoord, double?>? bridgeCost = null) =>
        LandStepCost(hex, terrainAt, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost, leaving: true);

    /// <summary>
    /// The price of a fleet's land endpoint (a harbour or beaching hex): 1.0, except sand, which a fleet runs up onto at
    /// <see cref="FleetSandCost"/>. A river hex is no sand whatever ground lies under it (the river replaces it), so it costs 1.0.
    /// </summary>
    private static double FleetLandEndpointCost(HexCoord hex, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool>? isRiver) =>
        terrainAt(hex) == Terrain.Sand && isRiver?.Invoke(hex) != true ? FleetSandCost : 1.0;

    /// <summary>What a fleet pays for a sand hex at either end of its route (a beach to land on or push off from): twice a sea hex.</summary>
    public const double FleetSandCost = 2.0;

    /// <summary>The leave price of a fleet's hex: the sea table, with the land-endpoint fallback (<see cref="FleetLandEndpointCost"/>).</summary>
    private static double SeaLeaveCost(
        IReadOnlyDictionary<Terrain, double> costTable, HexCoord hex, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool>? isRiver) =>
        costTable.TryGetValue(terrainAt(hex), out var cost) ? cost : FleetLandEndpointCost(hex, terrainAt, isRiver);

    /// <summary>
    /// Hard cap on nodes the route searches of one order may expand in total (a single
    /// <see cref="Search"/> uses it as its default budget; an order with several legs shares it, see
    /// <c>Army.PlanDispatch</c>). A world is unbounded, so
    /// without this, "no route exists" (e.g. an island cut off by sea) would
    /// otherwise search forever outward looking for one. Combined with the
    /// bounding box in <see cref="FindPath"/>, this is a belt-and-braces
    /// bound, not the primary defence. A plausible dispatch is a few hundred
    /// hexes, but a long sea route that has to detour around land can need
    /// ~100k expansions (a 534-hex fleet route against a 345-hex straight
    /// distance took 93k), so the cap sits well above that.
    /// </summary>
    public const int MaxExpandedNodes = 250_000;

    /// <summary>
    /// Finds the cheapest route from <paramref name="from"/> to
    /// <paramref name="to"/>, or <see langword="null"/> if none exists (e.g.
    /// the only route crosses sea, or the search exhausts its budget).
    /// </summary>
    /// <param name="terrainAt">
    /// Pure terrain lookup — in production, <c>TerrainSampler.TerrainAt</c>;
    /// in tests, a small hand-built grid.
    /// </param>
    /// <param name="isLandUnit">
    /// <see langword="true"/> for a land army — <see cref="Terrain.Sea"/> is
    /// impassable and every land terrain costs per <see cref="LandTerrainCost"/>.
    /// A land army's own <paramref name="from"/>/<paramref name="to"/> must
    /// themselves be land (a settlement's own hex always is, so this never
    /// actually rejects a land army's own endpoints — it exists so an
    /// arbitrary <see cref="Armies.ArmyMission.Move"/> sea destination is
    /// still rejected outright rather than searched for).
    /// <see langword="false"/> for a fleet — every land terrain is impassable
    /// and <see cref="Terrain.Sea"/> costs a flat 1.0 per <see cref="SeaTerrainCost"/>,
    /// <em>except</em> at the two endpoints: a settlement's own hex is always
    /// land, even a coastal one's, so a fleet's <paramref name="from"/>
    /// (its home harbor) and <paramref name="to"/> (an
    /// <see cref="Armies.ArmyMission.Support"/> target's centre, or the shore building an
    /// <see cref="Armies.ArmyMission.Attack"/>/<see cref="Armies.ArmyMission.Raid"/> is sent at) are exempt from the sea-only rule — the search still
    /// requires every hex in between to be real open sea, so a start with no
    /// adjacent sea at all or a target with no shoreline hex to beach on (see
    /// <see cref="World.Shoreline"/>) still fails to find a route. Training
    /// ships only checks that the settlement's claim touches the shore, so a
    /// fleet does not necessarily start from the settlement's centre: it starts
    /// from the settlement's harbour hex (<see cref="Armies.Army.FleetAnchor(HexCoord, IEnumerable{Buildings.PlacedBuilding}, Func{HexCoord, Terrain})"/>).
    /// </param>
    /// <param name="isRiver">
    /// Optional river-tile lookup (issue #159 part A) — a land unit's step
    /// onto a hex this returns <see langword="true"/> for costs a flat
    /// <c>1.0 + <see cref="RiverCrossingCost"/></c> whatever terrain lies under it,
    /// unless <paramref name="isWideRiver"/> also holds (then it is impassable).
    /// <see langword="null"/> (the default) prices no hex as a river. Ignored
    /// for a fleet: river tiles are land terrain, already impassable to ships
    /// regardless of this predicate.
    /// </param>
    /// <param name="isWideRiver">
    /// Which river hexes are wide (<c>RiverIndex.IsWide</c>) and so impassable to a land
    /// army. Only consulted for hexes <paramref name="isRiver"/> accepts. <see langword="null"/>
    /// (the default) treats every river hex as a crossable stream.
    /// </param>
    /// <param name="blocked">
    /// Optional extra impassable hexes for a land army (every palisade hex, see <see cref="PalisadeIndex"/>).
    /// <see langword="null"/> (the default) blocks nothing. Never applied to the start hex or to a fleet.
    /// </param>
    /// <param name="friendlyGate">
    /// Optional: a <paramref name="blocked"/> hex this army may pass anyway at its normal terrain cost (a gate of the army's own owner).
    /// <see langword="null"/> (the default) lets nothing through.
    /// </param>
    /// <param name="halfOpen">
    /// Optional: hexes any army may enter at <see cref="HalfOpenEndCost"/> instead of their terrain cost (a palisade's half-open land
    /// end); <paramref name="blocked"/> is not consulted for them. <see langword="null"/> (the default) means none.
    /// </param>
    /// <param name="bridgeCost">
    /// Optional: the price of entering a wide-river hex over a bridge this army may cross (<see cref="BridgeIndex.ForOwner"/>), or
    /// <see langword="null"/> for a hex it may not (no bridge, or a guarded one of strangers). Only consulted for wide-river hexes, which stay
    /// impassable without it; streams are unaffected. <see langword="null"/> (the default) opens no wide river. Every price is &gt;= 1.0.
    /// </param>
    /// <returns>
    /// The route, or <see langword="null"/> when there is none — which, for a land army, now
    /// includes a target walled in by mountains or wide rivers. The route is smoothed afterwards: stretches are replaced by the straight
    /// hex line where it is fully passable and costs no more, so it is never dearer than the plain A* route.
    /// </returns>
    public static IReadOnlyList<HexCoord>? FindPath(
        HexCoord from, HexCoord to, Func<HexCoord, Terrain> terrainAt, bool isLandUnit,
        Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null,
        Func<HexCoord, bool>? blocked = null, Func<HexCoord, bool>? friendlyGate = null,
        Func<HexCoord, bool>? halfOpen = null, Func<HexCoord, double?>? bridgeCost = null) =>
        Search(from, to, terrainAt, isLandUnit, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost).Path;

    /// <summary>
    /// <see cref="FindPath"/> with the reason for a missing route: <see cref="PathSearch.LimitReached"/> is
    /// <see langword="true"/> when the search gave up at <see cref="MaxExpandedNodes"/> instead of proving that
    /// no route exists, i.e. the trip is too long to plan rather than cut off. <paramref name="maxExpandedNodes"/> is
    /// the expansion budget of this search (default <see cref="MaxExpandedNodes"/>); <see cref="PathSearch.Expanded"/>
    /// reports what it used, so a caller running several searches for one order can share one budget. The route is
    /// smoothed (<see cref="Smooth"/>).
    /// </summary>
    public static PathSearch Search(
        HexCoord from, HexCoord to, Func<HexCoord, Terrain> terrainAt, bool isLandUnit,
        Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null,
        Func<HexCoord, bool>? blocked = null, Func<HexCoord, bool>? friendlyGate = null,
        Func<HexCoord, bool>? halfOpen = null, Func<HexCoord, double?>? bridgeCost = null,
        int maxExpandedNodes = MaxExpandedNodes)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        var costTable = CostTable(isLandUnit);

        // Land keeps its original hard endpoint check (byte-for-byte, issue
        // #40 phase 6): a land army's destination/origin must themselves be
        // land, so an arbitrary sea Move destination is rejected outright. A
        // fleet skips this — see the isLandUnit remarks above for why its own
        // endpoints are deliberately exempt from the sea-only rule.
        if (isLandUnit && (!costTable.ContainsKey(terrainAt(from)) || !costTable.ContainsKey(terrainAt(to))))
        {
            return new PathSearch(null, false, 0);
        }

        if (from == to)
        {
            return new PathSearch([from], false, 0);
        }

        // A bounding box around the two endpoints, padded generously — the
        // primary guard against a pathological unreachable-goal search (see
        // MaxExpandedNodes' remarks).
        var padding = Math.Max(10, from.DistanceTo(to));
        var qMin = Math.Min(from.Q, to.Q) - padding;
        var qMax = Math.Max(from.Q, to.Q) + padding;
        var rMin = Math.Min(from.R, to.R) - padding;
        var rMax = Math.Max(from.R, to.R) + padding;

        // The one step pricing A* and Smooth share. The final hop onto the goal is always allowed for a fleet even when the goal itself
        // is land (a beaching/harbor hex, see the isLandUnit remarks above); every other hex still has to pass the ordinary cost-table
        // check. A step is billed half at the hex it leaves, half at the hex it enters; null when it is impassable.
        double? StepCost(HexCoord current, HexCoord neighbour)
        {
            double enterCost;
            double leaveCost;
            if (isLandUnit)
            {
                if (LandStepCost(neighbour, terrainAt, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost) is not { } landCost
                    || LandLeaveCost(current, terrainAt, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost) is not { } landLeave)
                {
                    return null;
                }

                enterCost = landCost;
                leaveCost = landLeave;
            }
            else
            {
                if (neighbour == to)
                {
                    enterCost = costTable.TryGetValue(terrainAt(neighbour), out var seaCost) ? seaCost : FleetLandEndpointCost(neighbour, terrainAt, isRiver);
                }
                else if (!costTable.TryGetValue(terrainAt(neighbour), out enterCost))
                {
                    return null;
                }

                leaveCost = SeaLeaveCost(costTable, current, terrainAt, isRiver);
            }

            return (leaveCost + enterCost) / 2.0;
        }

        bool InBounds(HexCoord c) => c.Q >= qMin && c.Q <= qMax && c.R >= rMin && c.R <= rMax;

        var open = new PriorityQueue<HexCoord, OpenKey>();
        var gScore = new Dictionary<HexCoord, double> { [from] = 0 };
        var cameFrom = new Dictionary<HexCoord, HexCoord>();
        var closed = new HashSet<HexCoord>();

        open.Enqueue(from, OpenKey.For(from, 0, from, to));
        var expanded = 0;
        var nearest = from.DistanceTo(to);

        while (open.TryDequeue(out var current, out _))
        {
            if (!closed.Add(current))
            {
                continue;
            }

            if (current == to)
            {
                return new PathSearch(Smooth(Reconstruct(cameFrom, current), StepCost), false, expanded);
            }

            nearest = Math.Min(nearest, current.DistanceTo(to));
            if (++expanded > maxExpandedNodes)
            {
                return new PathSearch(null, true, maxExpandedNodes, ProgressOf(from, to, nearest));
            }

            foreach (var neighbour in current.Neighbours())
            {
                if (!InBounds(neighbour) || closed.Contains(neighbour))
                {
                    continue;
                }

                if (StepCost(current, neighbour) is not { } stepCost)
                {
                    continue;
                }

                var tentativeG = gScore[current] + stepCost;
                if (gScore.TryGetValue(neighbour, out var existingG) && tentativeG >= existingG)
                {
                    continue;
                }

                gScore[neighbour] = tentativeG;
                cameFrom[neighbour] = current;
                open.Enqueue(neighbour, OpenKey.For(neighbour, tentativeG, from, to));
            }
        }

        return new PathSearch(null, false, expanded);
    }

    /// <summary>How far a search that gave up got: the share of the straight-line distance from <paramref name="from"/> to <paramref name="to"/> its nearest expanded hex covered, in [0, 1].</summary>
    private static double ProgressOf(HexCoord from, HexCoord to, int nearestDistance)
    {
        var total = from.DistanceTo(to);
        return total <= 0 ? 0 : Math.Clamp(1.0 - ((double)nearestDistance / total), 0, 1);
    }

    /// <summary>
    /// Plain hex distance. Admissible because every real step costs at least
    /// 1.0 (grass or sea, the cheapest terrain either table has) — see
    /// <see cref="LandTerrainCost"/>/<see cref="SeaTerrainCost"/> — so
    /// distance never overestimates the cheapest possible route.
    /// </summary>
    private static double Heuristic(HexCoord a, HexCoord b) => a.DistanceTo(b);

    /// <summary>
    /// Open-set order, ascending: f = g + h, then h (of two equal-f hexes the one further along
    /// the route goes first, which stops a uniform-cost sea from expanding every tied hex side by
    /// side), then the hex's distance from the straight start-to-goal line (axial cross product,
    /// so open-water routes follow that line), then q and r so the order never depends on heap
    /// internals. The TS twin (<c>findPath</c> in hexPath.ts) uses the same order.
    /// </summary>
    private readonly record struct OpenKey(double F, double H, long LineDeviation, int Q, int R) : IComparable<OpenKey>
    {
        public static OpenKey For(HexCoord n, double g, HexCoord from, HexCoord to)
        {
            double h = Heuristic(n, to);
            long deviation = Math.Abs(
                ((long)(n.Q - from.Q) * (to.R - from.R)) - ((long)(n.R - from.R) * (to.Q - from.Q)));
            return new OpenKey(g + h, h, deviation, n.Q, n.R);
        }

        public int CompareTo(OpenKey other)
        {
            int c = F.CompareTo(other.F);
            if (c != 0) return c;
            c = H.CompareTo(other.H);
            if (c != 0) return c;
            c = LineDeviation.CompareTo(other.LineDeviation);
            if (c != 0) return c;
            c = Q.CompareTo(other.Q);
            return c != 0 ? c : R.CompareTo(other.R);
        }
    }

    /// <summary>
    /// Straightens an A* route (twin of <c>smooth</c> in hexPath.ts): from each hex it takes the furthest later hex whose straight hex
    /// line (<see cref="HexCoord.Line"/>) is fully passable and costs no more (by <paramref name="step"/>, 1e-9 slack) than the stretch
    /// of the route it replaces, and walks that line instead. The result is still hex by hex, never dearer than <paramref name="path"/>,
    /// and on open sea one straight line instead of two legs with a corner. Stops at the first later hex that fails.
    /// </summary>
    private static IReadOnlyList<HexCoord> Smooth(IReadOnlyList<HexCoord> path, Func<HexCoord, HexCoord, double?> step)
    {
        var n = path.Count;
        if (n < 3)
        {
            return path;
        }

        var prefix = new double[n];
        for (var k = 1; k < n; k++)
        {
            prefix[k] = prefix[k - 1] + (step(path[k - 1], path[k]) ?? 0);
        }

        var result = new List<HexCoord> { path[0] };
        var i = 0;
        while (i < n - 1)
        {
            var best = i + 1;
            List<HexCoord>? bestLine = null;
            for (var j = i + 2; j < n; j++)
            {
                var line = HexCoord.Line(path[i], path[j]);
                double c = 0;
                var ok = true;
                for (var k = 1; k < line.Count; k++)
                {
                    if (step(line[k - 1], line[k]) is not { } s)
                    {
                        ok = false;
                        break;
                    }

                    c += s;
                }

                if (ok && c <= prefix[j] - prefix[i] + 1e-9)
                {
                    best = j;
                    bestLine = line;
                }
                else
                {
                    break;
                }
            }

            if (bestLine is null)
            {
                result.Add(path[i + 1]);
            }
            else
            {
                for (var k = 1; k < bestLine.Count; k++)
                {
                    result.Add(bestLine[k]);
                }
            }

            i = best;
        }

        return result;
    }

    private static IReadOnlyList<HexCoord> Reconstruct(Dictionary<HexCoord, HexCoord> cameFrom, HexCoord current)
    {
        var path = new List<HexCoord> { current };
        while (cameFrom.TryGetValue(current, out var previous))
        {
            current = previous;
            path.Add(current);
        }

        path.Reverse();
        return path;
    }

    /// <summary>
    /// Cumulative game-hours to reach each hex of <paramref name="path"/> from
    /// <c>path[0]</c> (always 0), travelling at <paramref name="hexesPerHour"/>
    /// (an army's <see cref="Armies.Army.TotalSpeed"/>) scaled by
    /// <paramref name="speedFactor"/> (the world's speed multiplier).
    /// </summary>
    /// <param name="isLandUnit">
    /// Which terrain-cost table to charge each step against — must match
    /// whatever <see cref="FindPath"/> call produced <paramref name="path"/>.
    /// Defaults to <see langword="true"/> (land), matching this method's
    /// signature before fleets existed (issue #40 phase 6).
    /// </param>
    /// <param name="speedFactor">
    /// The world's speed multiplier — mirrors how build/training durations
    /// are scaled in <see cref="Buildings.Settlement.PlanBuild"/>. Defaults to
    /// <c>1.0</c> (no scaling) for callers that have no world in hand.
    /// </param>
    /// <remarks>
    /// Reuses the exact per-terrain cost table (<see cref="LandTerrainCost"/>
    /// or <see cref="SeaTerrainCost"/>) <see cref="FindPath"/> costs its edges
    /// with, so a route that prefers cheaper terrain over shorter raw distance
    /// reports the travel time that terrain actually costs, not a plain
    /// distance/speed estimate.
    /// </remarks>
    /// <param name="isRiver">
    /// Same river-tile lookup <see cref="FindPath"/> takes — must match
    /// whatever call produced <paramref name="path"/>, or the reported hours
    /// silently disagree with the route that was actually chosen (see
    /// <see cref="RiverCrossingCost"/>'s remarks on why both sides have to
    /// agree). <see langword="null"/> (the default) charges no river cost.
    /// </param>
    /// <param name="isWideRiver">
    /// Same wide-river lookup <see cref="FindPath"/> takes. A path hex it rejects (a wide river
    /// or a mountain with no stream, which only a path stored before the movement rules can
    /// contain) is charged <see cref="double.PositiveInfinity"/>, like any other impassable hex.
    /// </param>
    /// <param name="blocked">Same palisade lookups <see cref="FindPath"/> takes (<paramref name="blocked"/>, <paramref name="friendlyGate"/>, <paramref name="halfOpen"/>): a half-open end is charged <see cref="HalfOpenEndCost"/>, so the hours match the route that was chosen.</param>
    /// <param name="friendlyGate">See <paramref name="blocked"/>.</param>
    /// <param name="halfOpen">See <paramref name="blocked"/>.</param>
    /// <param name="bridgeCost">See <see cref="FindPath"/>'s: a bridged wide-river hex is charged the bridge's price.</param>
    public static IReadOnlyList<double> CumulativeHours(
        IReadOnlyList<HexCoord> path, Func<HexCoord, Terrain> terrainAt, double hexesPerHour, bool isLandUnit = true,
        double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null,
        Func<HexCoord, bool>? blocked = null, Func<HexCoord, bool>? friendlyGate = null, Func<HexCoord, bool>? halfOpen = null,
        Func<HexCoord, double?>? bridgeCost = null) =>
        Schedule(path, terrainAt, hexesPerHour, isLandUnit, speedFactor, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost).Hours;

    /// <summary>
    /// Game-hours at which the army crosses the edge into each hex of <paramref name="path"/>: the same length as the path,
    /// <c>[0]</c> is 0 and <c>[i]</c> is <c>CumulativeHours[i-1]</c> plus half of the leave price of <c>path[i-1]</c>, so the marker
    /// moves at the speed of the hex under it and the army counts as standing on <c>path[i]</c> from this moment. Same parameters as
    /// <see cref="CumulativeHours"/>.
    /// </summary>
    public static IReadOnlyList<double> EdgeHours(
        IReadOnlyList<HexCoord> path, Func<HexCoord, Terrain> terrainAt, double hexesPerHour, bool isLandUnit = true,
        double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null,
        Func<HexCoord, bool>? blocked = null, Func<HexCoord, bool>? friendlyGate = null, Func<HexCoord, bool>? halfOpen = null,
        Func<HexCoord, double?>? bridgeCost = null) =>
        Schedule(path, terrainAt, hexesPerHour, isLandUnit, speedFactor, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost).Edges;

    /// <summary>
    /// The one pricing of a path both <see cref="CumulativeHours"/> and <see cref="EdgeHours"/> read: each step costs
    /// (leave price of the hex left + enter price of the hex entered) / 2, and the edge is crossed after half the leave price.
    /// </summary>
    private static (IReadOnlyList<double> Hours, IReadOnlyList<double> Edges) Schedule(
        IReadOnlyList<HexCoord> path, Func<HexCoord, Terrain> terrainAt, double hexesPerHour, bool isLandUnit,
        double speedFactor, Func<HexCoord, bool>? isRiver, Func<HexCoord, bool>? isWideRiver,
        Func<HexCoord, bool>? blocked, Func<HexCoord, bool>? friendlyGate, Func<HexCoord, bool>? halfOpen,
        Func<HexCoord, double?>? bridgeCost)
    {
        ArgumentNullException.ThrowIfNull(path);
        ArgumentNullException.ThrowIfNull(terrainAt);
        if (path.Count == 0)
        {
            throw new ArgumentException("A path must have at least one hex.", nameof(path));
        }

        if (hexesPerHour <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(hexesPerHour), hexesPerHour, "Speed must be positive.");
        }

        if (speedFactor <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(speedFactor), speedFactor, "Speed factor must be positive.");
        }

        var costTable = CostTable(isLandUnit);
        var effectiveHexesPerHour = hexesPerHour * speedFactor;
        var hours = new double[path.Count];
        var edges = new double[path.Count];
        for (var i = 1; i < path.Count; i++)
        {
            // Mirrors FindPath's own beaching/harbor exemption: a fleet's land endpoint (its home
            // settlement's centre, an Attack/Support target's centre) charges the flat 1.0 fallback on
            // both the leave and the enter side (2.0 on sand, see FleetSandCost), rather than the double.PositiveInfinity every other
            // impassable hex gets.
            double enterCost;
            double leaveCost;
            if (isLandUnit)
            {
                enterCost = LandStepCost(path[i], terrainAt, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost) ?? double.PositiveInfinity;
                leaveCost = LandLeaveCost(path[i - 1], terrainAt, isRiver, isWideRiver, blocked, friendlyGate, halfOpen, bridgeCost) ?? double.PositiveInfinity;
            }
            else
            {
                enterCost = costTable.TryGetValue(terrainAt(path[i]), out var cost)
                    ? cost
                    : i == path.Count - 1 ? FleetLandEndpointCost(path[i], terrainAt, isRiver) : double.PositiveInfinity;
                leaveCost = costTable.TryGetValue(terrainAt(path[i - 1]), out var leave)
                    ? leave
                    : i == 1 ? FleetLandEndpointCost(path[i - 1], terrainAt, isRiver) : double.PositiveInfinity;
            }

            edges[i] = hours[i - 1] + (leaveCost / 2.0 / effectiveHexesPerHour);
            hours[i] = hours[i - 1] + ((leaveCost + enterCost) / 2.0 / effectiveHexesPerHour);
        }

        return (hours, edges);
    }
}

/// <summary>The outcome of <see cref="HexPathfinder.Search"/>: the route, or why there is none.</summary>
/// <param name="Path">The route, or <see langword="null"/> when none was found.</param>
/// <param name="LimitReached">
/// <see langword="true"/> when the search stopped because its expansion budget ran out, so a route may exist but is too long to plan.
/// </param>
/// <param name="Expanded">How many nodes the search expanded (the budget itself when <paramref name="LimitReached"/>).</param>
/// <param name="Progress">
/// When <paramref name="LimitReached"/>: the best share of the straight-line distance from start to goal that any expanded hex covered
/// (<c>1 - nearest distance to the goal / start-to-goal distance</c>, between 0 and 1); 0 otherwise.
/// </param>
public readonly record struct PathSearch(IReadOnlyList<HexCoord>? Path, bool LimitReached, int Expanded, double Progress = 0);
