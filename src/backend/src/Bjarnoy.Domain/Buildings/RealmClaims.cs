using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>A realm: all settlements of one player on one island.</summary>
public readonly record struct RealmKey(string Player, Guid IslandId);

/// <summary>One realm as <see cref="RealmClaims"/> sees it. Its age is its smallest settlement id (<see cref="Guid.CompareTo(Guid)"/>).</summary>
public sealed record ClaimRealm(RealmKey Key, IReadOnlyList<RealmSettlement> Settlements);

/// <summary>A realm reaches a hex and has done so since <paramref name="Since"/>. The rows to store between two resolves.</summary>
public readonly record struct ClaimCoverage(RealmKey Realm, HexCoord Hex, DateTimeOffset Since);

/// <summary>
/// The first-claim rule for overlapping realms (<c>docs/design/combat.md</c>, <c>docs/design/economy.md</c>): a hex belongs to the
/// realm that claimed it first for as long as that realm's claim still covers it; when it stops, the realm that has covered it
/// longest gets it; at the same moment the older settlement wins; a beach camp always holds its own hex. A tower claims only while
/// connected: a path of hexes its own realm <em>holds</em> leads from one of its longhouses to the tower.
/// </summary>
/// <remarks>
/// Pure and order-independent. The caller stores <see cref="Coverage"/> and hands it back as <c>previous</c> on the next
/// <see cref="Resolve"/>; nothing else is state.
/// </remarks>
public sealed class RealmClaims
{
    private const int MaxIterations = 64;

    private readonly Dictionary<HexCoord, (RealmKey Realm, Guid SettlementId)> _holders;
    private readonly Dictionary<RealmKey, HashSet<HexCoord>> _reach;
    private readonly Dictionary<Guid, List<(HexCoord Centre, int Radius)>> _discs;
    private readonly HashSet<(Guid SettlementId, HexCoord Tower)> _connectedTowers;
    private readonly Lazy<ILookup<Guid, HexCoord>> _heldBy;

    private RealmClaims(
        Dictionary<HexCoord, (RealmKey, Guid)> holders,
        Dictionary<RealmKey, HashSet<HexCoord>> reach,
        Dictionary<Guid, List<(HexCoord, int)>> discs,
        HashSet<(Guid, HexCoord)> connectedTowers,
        IReadOnlyCollection<ClaimCoverage> coverage)
    {
        _holders = holders;
        _reach = reach;
        _discs = discs;
        _connectedTowers = connectedTowers;
        _heldBy = new Lazy<ILookup<Guid, HexCoord>>(() => holders.ToLookup(h => h.Value.Item2, h => h.Key));
        Coverage = coverage;
    }

    /// <summary>One row per (realm, hex) the realm's connected claim covers now, held or not; store these and pass them back as <c>previous</c>.</summary>
    public IReadOnlyCollection<ClaimCoverage> Coverage { get; }

    /// <summary>The realm holding <paramref name="hex"/> and the oldest of its settlements whose active disc covers it.</summary>
    public bool TryGetHolder(HexCoord hex, out RealmKey realm, out Guid settlementId)
    {
        if (_holders.TryGetValue(hex, out var holder))
        {
            realm = holder.Realm;
            settlementId = holder.SettlementId;
            return true;
        }

        realm = default;
        settlementId = default;
        return false;
    }

    /// <summary>Every held hex with its realm and holder settlement (the ground the map draws).</summary>
    public IEnumerable<(HexCoord Hex, RealmKey Realm, Guid SettlementId)> Holders() =>
        _holders.Select(h => (h.Key, h.Value.Realm, h.Value.SettlementId));

    /// <summary>The hexes whose holder settlement is <paramref name="settlementId"/>.</summary>
    public IEnumerable<HexCoord> HeldHexesOf(Guid settlementId) => _heldBy.Value[settlementId];

    /// <summary>Whether <paramref name="realm"/> holds <paramref name="hex"/> (it is the holder).</summary>
    public bool Holds(RealmKey realm, HexCoord hex) => _holders.TryGetValue(hex, out var h) && h.Realm == realm;

    /// <summary>Whether the standing tower of <paramref name="settlementId"/> on <paramref name="tower"/> is connected.</summary>
    public bool IsTowerConnected(Guid settlementId, HexCoord tower) => _connectedTowers.Contains((settlementId, tower));

    /// <summary>The settlement's centre disc (none for a destroyed longhouse) followed by its connected towers' discs.</summary>
    public IReadOnlyList<(HexCoord Centre, int Radius)> ActiveDiscsOf(Guid settlementId) =>
        _discs.TryGetValue(settlementId, out var d) ? d : [];

    private sealed class RealmState
    {
        public required ClaimRealm Realm { get; init; }
        public required Guid Age { get; init; }
        public List<(HexCoord Centre, int Radius)> CentreDiscs { get; } = [];
        public List<HexCoord> CentreHexes { get; } = [];
        public HashSet<HexCoord> BeachCamps { get; } = [];
        public List<(Guid Id, HexCoord Coord, int Level)> Towers { get; } = [];
        public HashSet<(Guid, HexCoord)> ActiveTowers { get; set; } = [];
        public HashSet<HexCoord> Covered { get; set; } = [];
        public HashSet<HexCoord> Reach { get; set; } = [];
    }

    /// <summary>Resolves every realm of the world (or island) at once.</summary>
    public static RealmClaims Resolve(
        IReadOnlyList<ClaimRealm> realms,
        IReadOnlyCollection<ClaimCoverage> previous,
        DateTimeOffset now,
        IGiantIndex giants)
    {
        ArgumentNullException.ThrowIfNull(realms);
        ArgumentNullException.ThrowIfNull(previous);
        ArgumentNullException.ThrowIfNull(giants);

        var states = realms
            .Where(r => r.Settlements.Count > 0)
            .Select(r => new RealmState { Realm = r, Age = r.Settlements.Min(s => s.Id) })
            .OrderBy(s => s.Age)
            .ThenBy(s => s.Realm.Key.Player, StringComparer.Ordinal)
            .ThenBy(s => s.Realm.Key.IslandId)
            .ToList();

        var prevSince = new Dictionary<(RealmKey, HexCoord), DateTimeOffset>();
        foreach (var row in previous)
        {
            prevSince[(row.Realm, row.Hex)] = row.Since;
        }

        foreach (var state in states)
        {
            foreach (var s in state.Realm.Settlements)
            {
                var lhLevel = s.Buildings.FirstOrDefault(b => b.Type == BuildingType.Longhouse).Level;
                var camp = Settlement.HasBeachCampAt(s.Buildings, s.Centre);
                if (Settlement.CentreDisc(s.Centre, lhLevel, camp) is { } disc)
                {
                    state.CentreDiscs.Add(disc);
                    state.CentreHexes.Add(s.Centre);
                    if (camp)
                    {
                        state.BeachCamps.Add(s.Centre);
                    }
                }

                foreach (var b in s.Buildings)
                {
                    if (b.Type == BuildingType.Tower && b.Level >= 1)
                    {
                        state.Towers.Add((s.Id, b.Coord, b.Level));
                    }
                }
            }
        }

        DateTimeOffset SinceOf(RealmState st, HexCoord h) =>
            prevSince.TryGetValue((st.Realm.Key, h), out var t) ? t : now;

        // Rank key: beach camp on its own hex first, then covered longest, then older settlement.
        (int, DateTimeOffset, int) RankKey(RealmState st, HexCoord h, int index) =>
            (st.BeachCamps.Contains(h) ? 0 : 1, SinceOf(st, h), index);

        var firstIteration = true;
        for (var iteration = 0; iteration < MaxIterations; iteration++)
        {
            // a. covered
            foreach (var st in states)
            {
                st.Covered = CoveredHexes(DiscsOf(st), giants);
            }

            // Hex -> covering realms (indices into states, which is ordered by age).
            var coverers = new Dictionary<HexCoord, List<int>>();
            for (var i = 0; i < states.Count; i++)
            {
                foreach (var h in states[i].Covered)
                {
                    if (!coverers.TryGetValue(h, out var list))
                    {
                        coverers[h] = list = [];
                    }

                    list.Add(i);
                }
            }

            // d. reach, with blockers = realms ranked before on the hex that are present there.
            var newReach = new HashSet<HexCoord>[states.Count];
            for (var i = 0; i < states.Count; i++)
            {
                var st = states[i];
                var forbidden = new HashSet<HexCoord>();
                HashSet<HexCoord> reach;
                while (true)
                {
                    reach = Flood(st, i, coverers, states, forbidden, firstIteration, RankKey);
                    var dropped = false;
                    foreach (var h in reach.ToList())
                    {
                        if (giants.TryGetGiant(h, out var giant) && !Giant.Footprint(giant.Anchor).All(reach.Contains))
                        {
                            foreach (var f in Giant.Footprint(giant.Anchor))
                            {
                                dropped |= forbidden.Add(f);
                            }
                        }
                    }

                    if (!dropped)
                    {
                        break;
                    }
                }

                newReach[i] = reach;
            }

            // e. towers
            var changed = false;
            for (var i = 0; i < states.Count; i++)
            {
                var st = states[i];
                var active = st.Towers.Where(t => newReach[i].Contains(t.Coord)).Select(t => (t.Id, t.Coord)).ToHashSet();
                if (!active.SetEquals(st.ActiveTowers) || !newReach[i].SetEquals(st.Reach))
                {
                    changed = true;
                }

                st.ActiveTowers = active;
                st.Reach = newReach[i];
            }

            firstIteration = false;
            if (!changed)
            {
                break;
            }
        }

        // Final covered must match the final active towers (last iteration changed nothing, or cap reached).
        foreach (var st in states)
        {
            st.Covered = CoveredHexes(DiscsOf(st), giants);
        }

        // 3. holders + coverage
        var holders = new Dictionary<HexCoord, (RealmKey, Guid)>();
        var ranked = new Dictionary<HexCoord, (int, DateTimeOffset, int)>();
        var reachByRealm = new Dictionary<RealmKey, HashSet<HexCoord>>();
        var coverage = new List<ClaimCoverage>();
        var discs = new Dictionary<Guid, List<(HexCoord, int)>>();
        var connected = new HashSet<(Guid, HexCoord)>();

        for (var i = 0; i < states.Count; i++)
        {
            var st = states[i];
            reachByRealm[st.Realm.Key] = st.Reach;

            // Coverage runs on every hex the realm's connected claim covers, held or not: a realm that covers a hex another
            // realm holds keeps its own start time, so "covered longest" can pick it when the holder lets go.
            foreach (var h in st.Covered)
            {
                coverage.Add(new ClaimCoverage(st.Realm.Key, h, SinceOf(st, h)));
            }

            foreach (var h in st.Reach)
            {
                var key = RankKey(st, h, i);
                if (!ranked.TryGetValue(h, out var best) || key.CompareTo(best) < 0)
                {
                    ranked[h] = key;
                    holders[h] = (st.Realm.Key, default);
                }
            }

            foreach (var s in st.Realm.Settlements)
            {
                var list = new List<(HexCoord, int)>();
                var lhLevel = s.Buildings.FirstOrDefault(b => b.Type == BuildingType.Longhouse).Level;
                if (Settlement.CentreDisc(s.Centre, lhLevel, Settlement.HasBeachCampAt(s.Buildings, s.Centre)) is { } d)
                {
                    list.Add(d);
                }

                foreach (var t in st.Towers.Where(t => t.Id == s.Id && st.ActiveTowers.Contains((t.Id, t.Coord))))
                {
                    list.Add((t.Coord, Settlement.TowerClaimRadius(t.Level)));
                    connected.Add((t.Id, t.Coord));
                }

                discs[s.Id] = list;
            }
        }

        // Holder settlement: the realm's oldest member whose active discs claim the hex.
        var stateByKey = states.ToDictionary(s => s.Realm.Key);
        foreach (var h in holders.Keys.ToList())
        {
            var realm = holders[h].Item1;
            var st = stateByKey[realm];
            var members = st.Realm.Settlements.OrderBy(s => s.Id).ToList();
            var owner = members.FirstOrDefault(m => Territory.Claims(discs[m.Id], h, giants));
            holders[h] = (realm, (owner.Id == default ? members[0] : owner).Id);
        }

        coverage.Sort(static (a, b) =>
        {
            var c = string.CompareOrdinal(a.Realm.Player, b.Realm.Player);
            if (c != 0) { return c; }
            c = a.Realm.IslandId.CompareTo(b.Realm.IslandId);
            if (c != 0) { return c; }
            c = a.Hex.Q.CompareTo(b.Hex.Q);
            return c != 0 ? c : a.Hex.R.CompareTo(b.Hex.R);
        });

        return new RealmClaims(holders, reachByRealm, discs, connected, coverage);
    }

    private static List<(HexCoord Centre, int Radius)> DiscsOf(RealmState st)
    {
        var list = new List<(HexCoord, int)>(st.CentreDiscs);
        foreach (var t in st.Towers)
        {
            if (st.ActiveTowers.Contains((t.Id, t.Coord)))
            {
                list.Add((t.Coord, Settlement.TowerClaimRadius(t.Level)));
            }
        }

        return list;
    }

    private static HashSet<HexCoord> CoveredHexes(List<(HexCoord Centre, int Radius)> discs, IGiantIndex giants)
    {
        var raw = new HashSet<HexCoord>();
        foreach (var (centre, radius) in discs)
        {
            for (var dq = -radius; dq <= radius; dq++)
            {
                for (var dr = Math.Max(-radius, -dq - radius); dr <= Math.Min(radius, -dq + radius); dr++)
                {
                    raw.Add(new HexCoord(centre.Q + dq, centre.R + dr));
                }
            }
        }

        var result = new HashSet<HexCoord>();
        foreach (var h in raw)
        {
            if (giants.TryGetGiant(h, out var giant) && !Giant.Footprint(giant.Anchor).All(raw.Contains))
            {
                continue;
            }

            result.Add(h);
        }

        return result;
    }

    private static HashSet<HexCoord> Flood(
        RealmState st,
        int index,
        Dictionary<HexCoord, List<int>> coverers,
        List<RealmState> states,
        HashSet<HexCoord> forbidden,
        bool firstIteration,
        Func<RealmState, HexCoord, int, (int, DateTimeOffset, int)> rankKey)
    {
        bool Passable(HexCoord h)
        {
            if (forbidden.Contains(h) || !st.Covered.Contains(h))
            {
                return false;
            }

            var mine = rankKey(st, h, index);
            foreach (var other in coverers[h])
            {
                if (other == index)
                {
                    continue;
                }

                var present = firstIteration || states[other].Reach.Contains(h);
                if (present && rankKey(states[other], h, other).CompareTo(mine) < 0)
                {
                    return false;
                }
            }

            return true;
        }

        var reach = new HashSet<HexCoord>();
        var queue = new Queue<HexCoord>();
        foreach (var c in st.CentreHexes)
        {
            if (reach.Add(c))
            {
                queue.Enqueue(c);
            }
        }

        while (queue.Count > 0)
        {
            var cur = queue.Dequeue();
            foreach (var n in cur.Neighbours())
            {
                if (!reach.Contains(n) && Passable(n))
                {
                    reach.Add(n);
                    queue.Enqueue(n);
                }
            }
        }

        return reach;
    }
}
