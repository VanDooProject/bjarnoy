using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Armies;

/// <summary>An army that sees for a viewer group: its <see cref="Movement"/> and how far it sees (<see cref="FogVisionRadii.ArmyVisionRadius"/>).</summary>
public sealed record SightObserver(Guid ArmyId, Movement.Movement Movement, int Radius);

/// <summary>
/// What a viewer group sees: the standing discs of its settlements and towers, and the live disc of each of its marching armies
/// (the hex the army stands on, <see cref="Movement.Movement.PositionAt"/>) — the same union <c>ExploredArea.SightDiscs</c> reads.
/// </summary>
public sealed record SightViewer(string Key, IReadOnlyList<SightDisc> Static, IReadOnlyList<SightObserver> Observers)
{
    /// <summary>Whether <paramref name="hex"/> is in the viewer's sight at <paramref name="at"/>: <see cref="Sight.Contains"/> over the live positions.</summary>
    public bool Sees(HexCoord hex, DateTimeOffset at)
    {
        if (Sight.Contains(Static, hex))
        {
            return true;
        }

        foreach (var observer in Observers)
        {
            if (HexCoord.Distance(observer.Movement.PositionAt(at), hex) <= observer.Radius)
            {
                return true;
            }
        }

        return false;
    }
}

/// <summary>A disc of ground the exploration events watch: a claim disc of a rival (its claim centre and radius) or a single ownerless building hex (radius 0).</summary>
public readonly record struct SightZone(HexCoord Centre, int Radius);

/// <summary>What an army's walk reveals that no event has told the viewer yet.</summary>
[Flags]
public enum ExploreReveal
{
    None = 0,

    /// <summary>The disc reaches a chunk of an island the group has not seen: its wildlife camps come into view.</summary>
    Camps = 1,

    /// <summary>The disc comes close enough to a rival's claim or an ownerless building that the settlements read may show it.</summary>
    Settlements = 2,
}

/// <summary>The next instant an army reveals something (<see cref="ArmySight.NextExplore"/>), what, and the chunks of unseen islands its disc newly reaches then.</summary>
public readonly record struct ExploreDueAt(DateTimeOffset At, ExploreReveal Reveal, IReadOnlyList<FogChunkCoord> IslandChunks);

/// <summary>
/// When a foreign army enters, crosses and leaves a viewer's sight (<c>docs/plans/push-channel-phase3.md</c>, 3a). Every predicate is the
/// read side's own: a hex is in sight when <see cref="Sight.Contains"/> says so over the discs at an instant, and an army stands where
/// <see cref="Movement.Movement.PositionAt"/> says. No rule lives here that <c>ForeignArmyService</c> does not already apply.
/// </summary>
public static class ArmySight
{
    /// <summary>One instant a movement's <see cref="Movement.Movement.PositionAt"/> changes hex.</summary>
    public readonly record struct Crossing(DateTimeOffset At, int Index);

    private const int MaxTickSearch = 64;

    /// <summary>
    /// Every instant after <paramref name="after"/> and up to <paramref name="until"/> (inclusive) at which the position of
    /// <paramref name="movement"/> becomes a different hex: the first instant <see cref="Movement.Movement.ReachedIndexAt"/> reports a
    /// higher index. Found by asking <c>ReachedIndexAt</c> itself, so the instants are exact to the tick whatever the rounding of the hours.
    /// </summary>
    public static IReadOnlyList<Crossing> EdgeCrossings(Movement.Movement movement, DateTimeOffset after, DateTimeOffset until)
    {
        ArgumentNullException.ThrowIfNull(movement);

        var crossings = new List<Crossing>();
        var previousAt = DateTimeOffset.MinValue;
        var reached = 0;
        var maxEdge = 0.0;
        for (var index = 1; index < movement.Path.Count; index++)
        {
            maxEdge = Math.Max(maxEdge, index < movement.EdgeHours.Count ? movement.EdgeHours[index] : 0);
            var at = FirstInstantAtOrBeyond(movement, index, maxEdge);
            if (at > until)
            {
                break;
            }

            var now = movement.ReachedIndexAt(at);
            if (now <= reached || at == previousAt)
            {
                continue;
            }

            // Several indices that become reachable at the same instant are one crossing (the position jumps once).
            reached = now;
            previousAt = at;
            if (at > after && movement.Path[now] != movement.Path[movement.ReachedIndexAt(at - TimeSpan.FromTicks(1))])
            {
                crossings.Add(new Crossing(at, now));
            }
        }

        return crossings;
    }

    /// <summary>
    /// The edge crossings after <paramref name="after"/> at which the army enters another fog chunk (<see cref="FogChunkLayout"/>): the
    /// instants the candidate viewers of an army are looked up again.
    /// </summary>
    public static IReadOnlyList<Crossing> ChunkCrossings(Movement.Movement movement, DateTimeOffset after, DateTimeOffset until)
    {
        ArgumentNullException.ThrowIfNull(movement);

        return [.. EdgeCrossings(movement, after, until).Where(c =>
            FogChunkLayout.ChunkOf(movement.Path[c.Index]) != FogChunkLayout.ChunkOf(movement.PositionAt(c.At - TimeSpan.FromTicks(1))))];
    }

    /// <summary>
    /// The keys of the viewers that see <paramref name="target"/> at <paramref name="at"/> (it stands where <c>PositionAt(at)</c> says).
    /// The target owner's own group is no foreign viewer: it is left out of <paramref name="candidates"/> and, when its other members
    /// see the army (they always do: it is theirs), added back by <paramref name="ownerGroupSees"/>.
    /// </summary>
    public static IReadOnlySet<string> ViewersAt(
        Movement.Movement target, DateTimeOffset at, IEnumerable<SightViewer> candidates, string ownerGroup, bool ownerGroupSees)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(candidates);
        ArgumentNullException.ThrowIfNull(ownerGroup);

        var position = target.PositionAt(at);
        var viewers = new HashSet<string>(StringComparer.Ordinal);
        if (ownerGroupSees)
        {
            viewers.Add(ownerGroup);
        }

        foreach (var candidate in candidates)
        {
            if (candidate.Key != ownerGroup && candidate.Sees(position, at))
            {
                viewers.Add(candidate.Key);
            }
        }

        return viewers;
    }

    /// <summary>The viewers a change at <paramref name="at"/> concerns, and whether it is the target itself that moved on.</summary>
    /// <param name="Audience">
    /// Who is told: when the target crossed an edge every viewer that saw it before or sees it now (a refresh, an entry or an exit);
    /// otherwise only the viewers whose sight of it changed (an observer came into range or left).
    /// </param>
    public readonly record struct Change(IReadOnlySet<string> Audience, bool TargetMoved);

    /// <summary>What happens to the viewers of <paramref name="target"/> at the instant <paramref name="at"/>, compared with one tick before.</summary>
    public static Change ChangeAt(
        Movement.Movement target, DateTimeOffset at, IReadOnlyCollection<SightViewer> candidates, string ownerGroup, bool ownerGroupSees) =>
        ChangeBetween(target, at - TimeSpan.FromTicks(1), at, candidates, ownerGroup, ownerGroupSees);

    /// <summary>
    /// What happened to the viewers of <paramref name="target"/> between <paramref name="before"/> and <paramref name="at"/>: what
    /// <see cref="ChangeAt"/> says when a scheduler settles an instant late and the sight moved on in between.
    /// </summary>
    public static Change ChangeBetween(
        Movement.Movement target, DateTimeOffset before, DateTimeOffset at, IReadOnlyCollection<SightViewer> candidates, string ownerGroup, bool ownerGroupSees)
    {
        var viewersBefore = ViewersAt(target, before, candidates, ownerGroup, ownerGroupSees);
        var viewersNow = ViewersAt(target, at, candidates, ownerGroup, ownerGroupSees);
        var moved = target.PositionAt(before) != target.PositionAt(at);
        HashSet<string> audience = [.. viewersBefore];
        if (moved)
        {
            audience.UnionWith(viewersNow);
        }
        else
        {
            audience.SymmetricExceptWith(viewersNow);
        }

        return new Change(audience, moved);
    }

    /// <summary>The next instant <see cref="Next"/> found, and whether somebody is told then (a horizon item publishes nothing and looks again).</summary>
    public readonly record struct SightDueAt(DateTimeOffset At, bool Publishes);

    /// <summary>
    /// The earliest instant after <paramref name="after"/> at which <paramref name="candidates"/> have to be told about
    /// <paramref name="target"/> (<see cref="ChangeAt"/> has an audience): an edge crossing of the target while somebody saw it before or
    /// sees it now, or a step of an observer that lets a viewer in or out. When there is none before <paramref name="horizon"/> the
    /// horizon itself comes back (<see cref="SightDueAt.Publishes"/> false: the candidates of the next stretch are looked up then);
    /// <see langword="null"/> when the horizon is not finite and nothing is ahead.
    /// </summary>
    public static SightDueAt? Next(
        Movement.Movement target,
        string ownerGroup,
        bool ownerGroupSees,
        DateTimeOffset after,
        DateTimeOffset horizon,
        IReadOnlyCollection<SightViewer> candidates)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(candidates);

        // Every instant the position of the target or of one of the candidates' armies changes; between them nothing changes.
        var instants = new SortedSet<DateTimeOffset>();
        foreach (var crossing in EdgeCrossings(target, after, horizon))
        {
            instants.Add(crossing.At);
        }

        foreach (var observer in candidates.SelectMany(c => c.Observers))
        {
            foreach (var crossing in EdgeCrossings(observer.Movement, after, horizon))
            {
                instants.Add(crossing.At);
            }
        }

        foreach (var at in instants)
        {
            if (at >= horizon)
            {
                break;
            }

            if (ChangeAt(target, at, candidates, ownerGroup, ownerGroupSees).Audience.Count > 0)
            {
                return new SightDueAt(at, true);
            }
        }

        return horizon == DateTimeOffset.MaxValue ? null : new SightDueAt(horizon, false);
    }

    /// <summary>
    /// The next edge crossing after <paramref name="after"/> at which the army's disc (<paramref name="radius"/> around the hex it stands
    /// on) newly reaches a chunk of <paramref name="islandChunks"/> (the chunks of the islands the group has not seen yet: its camps come
    /// into view) or comes within reach of a <paramref name="zones"/> entry (a rival claim or an ownerless building: the settlements read may
    /// show more). "Newly" is measured along the leg: what the hexes before the crossing already reached is not reported again. The
    /// zone test is the conservative straight-line one (<see cref="FogVisionRadii.ArmyMistOpaqueMargin"/> beyond the disc), a superset of
    /// what <c>ExploredAreaService.VisibleAmongAsync</c> says, so an event may be early but never missing.
    /// </summary>
    public static ExploreDueAt? NextExplore(
        Movement.Movement movement,
        int radius,
        DateTimeOffset after,
        IReadOnlySet<FogChunkCoord> islandChunks,
        IReadOnlyList<SightZone> zones)
    {
        ArgumentNullException.ThrowIfNull(movement);
        ArgumentNullException.ThrowIfNull(islandChunks);
        ArgumentNullException.ThrowIfNull(zones);

        if (islandChunks.Count == 0 && zones.Count == 0)
        {
            return null;
        }

        var touchedChunks = new HashSet<FogChunkCoord>();
        var nearZones = new HashSet<int>();
        var revealAt = new Dictionary<int, (ExploreReveal Reveal, List<FogChunkCoord> Chunks)>();
        var maxIndex = movement.Path.Count - 1;
        for (var index = 0; index <= maxIndex; index++)
        {
            var reveal = ExploreReveal.None;
            var reached = new List<FogChunkCoord>();
            var hex = movement.Path[index];
            if (islandChunks.Count > 0)
            {
                foreach (var chunk in FogChunkLayout.ChunksOf(hex.WithinRadius(radius)))
                {
                    if (touchedChunks.Add(chunk) && islandChunks.Contains(chunk))
                    {
                        reveal |= ExploreReveal.Camps;
                        reached.Add(chunk);
                    }
                }
            }

            for (var z = 0; z < zones.Count; z++)
            {
                if (!nearZones.Contains(z) && IsNear(hex, radius, zones[z]))
                {
                    nearZones.Add(z);
                    reveal |= ExploreReveal.Settlements;
                }
            }

            if (index > 0 && reveal != ExploreReveal.None)
            {
                revealAt[index] = (reveal, reached);
            }
        }

        foreach (var crossing in EdgeCrossings(movement, after, DateTimeOffset.MaxValue))
        {
            // A crossing may stand for several indices at once: everything up to the reached one counts.
            var reveal = ExploreReveal.None;
            var chunks = new List<FogChunkCoord>();
            var from = movement.ReachedIndexAt(crossing.At - TimeSpan.FromTicks(1)) + 1;
            for (var i = from; i <= crossing.Index; i++)
            {
                if (revealAt.TryGetValue(i, out var found))
                {
                    reveal |= found.Reveal;
                    chunks.AddRange(found.Chunks);
                }
            }

            if (reveal != ExploreReveal.None)
            {
                return new ExploreDueAt(crossing.At, reveal, chunks);
            }
        }

        return null;
    }

    private static bool IsNear(HexCoord hex, int radius, SightZone zone) =>
        HexCoord.EuclideanDistance(hex, zone.Centre)
        <= zone.Radius + radius + FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon;

    /// <summary>The first instant at which <see cref="Movement.Movement.ReachedIndexAt"/> is at least <paramref name="index"/>.</summary>
    private static DateTimeOffset FirstInstantAtOrBeyond(Movement.Movement movement, int index, double maxEdge)
    {
        var hours = Math.Min(maxEdge, movement.CumulativeHours[^1]);
        var at = movement.DepartedAt + TimeSpan.FromHours(hours);
        if (at <= movement.DepartedAt)
        {
            at = movement.DepartedAt + TimeSpan.FromTicks(1);
        }

        // The hours are rounded to ticks: settle on the exact instant the read side's own comparison flips.
        for (var i = 0; i < MaxTickSearch && movement.ReachedIndexAt(at) < index && index < movement.Path.Count && at < DateTimeOffset.MaxValue.AddTicks(-1); i++)
        {
            at += TimeSpan.FromTicks(1);
        }

        for (var i = 0; i < MaxTickSearch && at > movement.DepartedAt + TimeSpan.FromTicks(1) && movement.ReachedIndexAt(at - TimeSpan.FromTicks(1)) >= index; i++)
        {
            at -= TimeSpan.FromTicks(1);
        }

        return at;
    }
}
