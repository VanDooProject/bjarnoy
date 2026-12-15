using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>A realm: all settlements of one player on one island.</summary>
public readonly record struct RealmKey(string Player, Guid IslandId);

/// <summary>One realm as <see cref="RealmClaims"/> sees it. Its age is its smallest settlement id (<see cref="Guid.CompareTo(Guid)"/>).</summary>
public sealed record ClaimRealm(RealmKey Key, IReadOnlyList<RealmSettlement> Settlements);

/// <summary>
/// A realm reaches a hex and has done so since <paramref name="Since"/>; <paramref name="Held"/> says the realm held the hex when the
/// row was written (it keeps it while its claim still reaches it). The rows to store between two resolves.
/// </summary>
public readonly record struct ClaimCoverage(RealmKey Realm, HexCoord Hex, DateTimeOffset Since, bool Held = false);

/// <summary>
/// The first-claim rule for overlapping realms (<c>docs/design/combat.md</c>, <c>docs/design/economy.md</c>): a hex belongs to the
/// realm that claimed it first for as long as that realm's claim still covers it; when it stops, the realm that has covered it
/// longest gets it; at the same moment the older settlement wins; a beach camp always holds its own hex. A tower claims only while
/// connected: a path of hexes its own realm <em>holds</em> leads from one of its longhouses to the tower.
/// </summary>
/// <remarks>
/// Pure and order-independent. One best-first pass (<c>docs/tech/realm-claims.md</c>, "Calculation"): hexes are handed out in rank
/// order and never taken back, so it always ends. The caller stores <see cref="Coverage"/> and hands it back as <c>previous</c> on
/// the next <see cref="Resolve"/>; nothing else is state.
/// </remarks>
public sealed class RealmClaims
{
    /// <summary>
    /// The only buildings a realm's claim reads: the centre building (<see cref="BuildingType.Longhouse"/> or
    /// <see cref="BuildingType.BeachCamp"/>) and the towers. A caller that loads realms from storage loads just these; in an EF query
    /// use it with <c>Contains</c>.
    /// </summary>
    public static readonly IReadOnlyList<BuildingType> ClaimingTypes = [BuildingType.Longhouse, BuildingType.BeachCamp, BuildingType.Tower];

    private readonly Dictionary<HexCoord, (RealmKey Realm, Guid SettlementId)> _holders;
    private readonly Dictionary<Guid, List<(HexCoord Centre, int Radius)>> _discs;
    private readonly HashSet<(Guid SettlementId, HexCoord Tower)> _connectedTowers;
    private readonly Lazy<ILookup<Guid, HexCoord>> _heldBy;

    private RealmClaims(
        Dictionary<HexCoord, (RealmKey, Guid)> holders,
        Dictionary<Guid, List<(HexCoord, int)>> discs,
        HashSet<(Guid, HexCoord)> connectedTowers,
        IReadOnlyCollection<ClaimCoverage> coverage)
    {
        _holders = holders;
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

    /// <summary>Every standing tower that is connected, with the settlement it belongs to.</summary>
    public IEnumerable<(Guid SettlementId, HexCoord Tower)> ConnectedTowers() => _connectedTowers;

    /// <summary>The settlement's centre disc (none for a destroyed longhouse) followed by its connected towers' discs.</summary>
    public IReadOnlyList<(HexCoord Centre, int Radius)> ActiveDiscsOf(Guid settlementId) =>
        _discs.TryGetValue(settlementId, out var d) ? d : [];

    private sealed class RealmState
    {
        public required ClaimRealm Realm { get; init; }
        public required Guid Age { get; init; }
        public int Index { get; set; }
        public List<HexCoord> CentreHexes { get; } = [];
        public HashSet<HexCoord> BeachCamps { get; } = [];

        /// <summary>Standing towers (level 1+) not connected yet, by hex.</summary>
        public Dictionary<HexCoord, List<(Guid Id, int Level)>> PendingTowers { get; } = [];

        /// <summary>Active discs per settlement: its centre disc, then its connected towers' discs.</summary>
        public Dictionary<Guid, List<(HexCoord Centre, int Radius)>> DiscsBySettlement { get; } = [];

        public HashSet<(Guid Id, HexCoord Tower)> ConnectedTowers { get; } = [];

        /// <summary>Every hex the active discs cover (a giant's hexes are in it individually; the giant rule is checked on pop).</summary>
        public HashSet<HexCoord> Raw { get; } = [];

        /// <summary>Hexes this realm was handed.</summary>
        public HashSet<HexCoord> Assigned { get; } = [];

        /// <summary>Candidates in the queue and not popped yet.</summary>
        public HashSet<HexCoord> Pending { get; } = [];
    }

    /// <summary>Queue priority of a realm on a hex: own beach camp, previous holder, covered since, realm (age, key), hex.</summary>
    private readonly record struct Rank(int Camp, int Previous, DateTimeOffset Since, int RealmIndex, HexCoord Hex);

    private sealed class RankComparer : IComparer<Rank>
    {
        public static readonly RankComparer Instance = new();

        public int Compare(Rank x, Rank y)
        {
            var c = x.Camp.CompareTo(y.Camp);
            if (c != 0) { return c; }
            c = x.Previous.CompareTo(y.Previous);
            if (c != 0) { return c; }
            c = x.Since.CompareTo(y.Since);
            if (c != 0) { return c; }
            c = x.RealmIndex.CompareTo(y.RealmIndex);
            if (c != 0) { return c; }
            c = x.Hex.Q.CompareTo(y.Hex.Q);
            return c != 0 ? c : x.Hex.R.CompareTo(y.Hex.R);
        }
    }

    /// <summary>
    /// Resolves every realm of the world (or island) at once. A disc covers only what <paramref name="ground"/> says is claimable
    /// (land and the coastal ring): any other hex is never covered, so never assigned, held or counted for connectivity.
    /// </summary>
    public static RealmClaims Resolve(
        IReadOnlyList<ClaimRealm> realms,
        IReadOnlyCollection<ClaimCoverage> previous,
        DateTimeOffset now,
        IGiantIndex giants,
        IClaimGround ground)
    {
        ArgumentNullException.ThrowIfNull(realms);
        ArgumentNullException.ThrowIfNull(previous);
        ArgumentNullException.ThrowIfNull(giants);
        ArgumentNullException.ThrowIfNull(ground);

        var states = realms
            .Where(r => r.Settlements.Count > 0)
            .Select(r => new RealmState { Realm = r, Age = r.Settlements.Min(s => s.Id) })
            .OrderBy(s => s.Age)
            .ThenBy(s => s.Realm.Key.Player, StringComparer.Ordinal)
            .ThenBy(s => s.Realm.Key.IslandId)
            .ToList();
        for (var i = 0; i < states.Count; i++)
        {
            states[i].Index = i;
        }

        var prevSince = new Dictionary<(RealmKey, HexCoord), DateTimeOffset>();
        var prevHeld = new HashSet<(RealmKey, HexCoord)>();
        foreach (var row in previous)
        {
            prevSince[(row.Realm, row.Hex)] = row.Since;
            if (row.Held)
            {
                prevHeld.Add((row.Realm, row.Hex));
            }
        }

        var queue = new PriorityQueue<(RealmState Realm, HexCoord Hex), Rank>(RankComparer.Instance);

        Rank RankOf(RealmState st, HexCoord h) =>
            new(
                st.BeachCamps.Contains(h) ? 0 : 1,
                prevHeld.Contains((st.Realm.Key, h)) ? 0 : 1,
                prevSince.TryGetValue((st.Realm.Key, h), out var t) ? t : now,
                st.Index,
                h);

        void Push(RealmState st, HexCoord h)
        {
            if (st.Assigned.Contains(h) || !st.Pending.Add(h))
            {
                return;
            }

            queue.Enqueue((st, h), RankOf(st, h));
        }

        // A disc becomes active: its hexes join the realm's covered ground. What goes into the queue (docs/tech/realm-claims.md):
        // (a) every hex that is covered now and was not before and touches the realm's assigned ground, and (b) every hex of a giant
        // whose 7-hex footprint this disc makes fully covered, when any hex of the footprint is assigned or touches assigned ground.
        void AddDisc(RealmState st, HexCoord centre, int radius)
        {
            var added = new HashSet<HexCoord>();
            for (var dq = -radius; dq <= radius; dq++)
            {
                for (var dr = Math.Max(-radius, -dq - radius); dr <= Math.Min(radius, -dq + radius); dr++)
                {
                    var h = new HexCoord(centre.Q + dq, centre.R + dr);
                    if (ground.Claimable(h) && st.Raw.Add(h))
                    {
                        added.Add(h);
                    }
                }
            }

            if (st.Assigned.Count == 0)
            {
                return;
            }

            bool Touches(HexCoord h) => h.Neighbours().Any(st.Assigned.Contains);

            // Covered: inside the discs, a giant's hex only with its whole footprint. Before: without what this disc added.
            bool Covered(HexCoord h, bool before)
            {
                bool Inside(HexCoord x) => st.Raw.Contains(x) && !(before && added.Contains(x));
                return Inside(h) && (!giants.TryGetGiant(h, out var giant) || Giant.Footprint(giant.Anchor).All(Inside));
            }

            var footprints = new Dictionary<HexCoord, IReadOnlyList<HexCoord>>();
            var affected = new HashSet<HexCoord>(added);
            foreach (var h in added)
            {
                if (giants.TryGetGiant(h, out var giant) && !footprints.ContainsKey(giant.Anchor))
                {
                    var footprint = Giant.Footprint(giant.Anchor);
                    footprints[giant.Anchor] = footprint;
                    affected.UnionWith(footprint);
                }
            }

            foreach (var h in affected)
            {
                if (Covered(h, before: false) && !Covered(h, before: true) && Touches(h))
                {
                    Push(st, h);
                }
            }

            foreach (var footprint in footprints.Values)
            {
                if (footprint.All(f => Covered(f, before: false)) && !footprint.All(f => Covered(f, before: true))
                    && footprint.Any(f => st.Assigned.Contains(f) || Touches(f)))
                {
                    foreach (var f in footprint)
                    {
                        Push(st, f);
                    }
                }
            }
        }

        // 1. Every realm starts with its centre discs active and its centre hexes as seeds.
        foreach (var st in states)
        {
            foreach (var s in st.Realm.Settlements.OrderBy(s => s.Id))
            {
                var discs = new List<(HexCoord, int)>();
                var lhLevel = s.Buildings.FirstOrDefault(b => b.Type == BuildingType.Longhouse).Level;
                var camp = Settlement.HasBeachCampAt(s.Buildings, s.Centre);
                if (Settlement.CentreDisc(s.Centre, lhLevel, camp) is { } disc)
                {
                    discs.Add(disc);
                    st.CentreHexes.Add(s.Centre);
                    if (camp)
                    {
                        st.BeachCamps.Add(s.Centre);
                    }

                    AddDisc(st, disc.Centre, disc.Radius);
                }

                st.DiscsBySettlement[s.Id] = discs;

                foreach (var b in s.Buildings)
                {
                    if (b.Type == BuildingType.Tower && b.Level >= 1)
                    {
                        if (!st.PendingTowers.TryGetValue(b.Coord, out var at))
                        {
                            st.PendingTowers[b.Coord] = at = [];
                        }

                        at.Add((s.Id, b.Level));
                    }
                }
            }

            foreach (var c in st.CentreHexes)
            {
                Push(st, c);
            }
        }

        // 2. Pop the smallest candidate; hand the hex out unless it is taken or no longer covered.
        var holderOf = new Dictionary<HexCoord, RealmState>();
        while (queue.TryDequeue(out var item, out _))
        {
            var (st, hex) = item;
            st.Pending.Remove(hex);
            if (holderOf.ContainsKey(hex) || !st.Raw.Contains(hex))
            {
                continue;
            }

            IReadOnlyList<HexCoord> taking = [hex];
            if (giants.TryGetGiant(hex, out var giant))
            {
                var footprint = Giant.Footprint(giant.Anchor);
                if (!footprint.All(f => st.Raw.Contains(f) && !holderOf.ContainsKey(f)))
                {
                    continue;
                }

                taking = footprint;
            }

            foreach (var h in taking)
            {
                holderOf[h] = st;
                st.Assigned.Add(h);
            }

            foreach (var h in taking)
            {
                // A standing tower on a hex the realm got is connected: its disc becomes active.
                if (st.PendingTowers.Remove(h, out var towers))
                {
                    foreach (var (id, level) in towers)
                    {
                        var radius = Settlement.TowerClaimRadius(level);
                        st.DiscsBySettlement[id].Add((h, radius));
                        st.ConnectedTowers.Add((id, h));
                        AddDisc(st, h, radius);
                    }
                }
            }

            foreach (var h in taking)
            {
                foreach (var n in h.Neighbours())
                {
                    if (st.Raw.Contains(n))
                    {
                        Push(st, n);
                    }
                }
            }
        }

        // 3. Holders, connected towers, active discs and the coverage rows.
        var holders = new Dictionary<HexCoord, (RealmKey, Guid)>();
        var coverage = new List<ClaimCoverage>();
        var discsOut = new Dictionary<Guid, List<(HexCoord, int)>>();
        var connected = new HashSet<(Guid, HexCoord)>();

        foreach (var st in states)
        {
            foreach (var h in st.Raw)
            {
                if (giants.TryGetGiant(h, out var giant) && !Giant.Footprint(giant.Anchor).All(st.Raw.Contains))
                {
                    continue;
                }

                coverage.Add(new ClaimCoverage(
                    st.Realm.Key, h, prevSince.TryGetValue((st.Realm.Key, h), out var t) ? t : now, st.Assigned.Contains(h)));
            }

            foreach (var s in st.Realm.Settlements)
            {
                var list = st.DiscsBySettlement[s.Id];
                discsOut[s.Id] = list;
            }

            connected.UnionWith(st.ConnectedTowers);

            // Holder settlement: the realm's oldest member whose active discs claim the hex.
            var members = st.Realm.Settlements.OrderBy(s => s.Id).ToList();
            foreach (var h in st.Assigned)
            {
                var owner = members.FirstOrDefault(m => Territory.Claims(discsOut[m.Id], h, giants));
                holders[h] = (st.Realm.Key, (owner.Id == default ? members[0] : owner).Id);
            }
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

        return new RealmClaims(holders, discsOut, connected, coverage);
    }
}
