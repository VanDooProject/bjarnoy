namespace Bjarnoy.Domain.World.Peaks;

/// <summary>
/// Mountain generation version 2: the peak rule, island edition. A line-by-line port of <c>IslandPlan</c> in
/// <c>scripts/mountain-gen-v2/peak_rule.py</c> (the reference; read its header for the rule), and of
/// <c>peakRule.ts</c> in the frontend. Every number the rule compares is an integer (strengths and scores in
/// millionths, hash rolls from <see cref="ValueNoise.Hash2Int"/>); the only floats are the island input's spine
/// numbers, which are only compared. Iteration orders are fixed: the catalogue's list order, rotations 0..5, exits
/// in catalogue order, cells sorted by (q, r). Directions are game directions (<see cref="PeakFrame"/>, the game's frame).
/// </summary>
public static class PeakRule
{
    /// <summary>The plan of one island: runs the rule over <paramref name="island"/> for the world <paramref name="seed"/>.</summary>
    public static PeakPlan Plan(int seed, PeakIslandInput island) => new IslandPlan(seed, island).Run().ToPlan();

    private static readonly Dictionary<string, PeakPieceDef> PiecesByName =
        PeakCatalogueData.Pieces.ToDictionary(p => p.Name);

    private static readonly Dictionary<string, PeakLookDef> LooksByName =
        PeakCatalogueData.Looks.ToDictionary(l => l.Name);

    private static readonly int[] Dot2 = [2, 1, -1, -2, -1, 1];

    // hash salts (docs/design/river-generation.md, hash-offset registry): odd numbers 701..727
    private const int SaltCoreOrder = 701;
    private const int SaltCorePiece = 703;
    private const int SaltCoreRot = 705;
    private const int SaltArmPieces = 707;
    private const int SaltArmSummit = 709;
    private const int SaltArmSummitSize = 711;
    private const int SaltSummitMix = 713;
    private const int SaltScore = 715;
    private const int SaltFoothill = 717;
    private const int SaltFoothillKind = 719;
    private const int SaltFoothillRot = 721;
    private const int SaltLookOrder = 723;
    private const int SaltShoulder = 725;

    private const int S1 = 1_000_000;
    private const int Gap = 1;
    private const int EdgeGap = 1;
    private const int ChainDecayPiece = 800;
    private const int ChainDecayHex = 985;
    private const int HexDecayCap = 4;
    private const int ArmShare = 800;
    private const int ArmPiecesMin = 1;
    private const int ArmPiecesMax = 2;
    private const int SummitMin = 120_000;
    private const int MaxSameTurns = 2;
    private const int BigAbove = 620_000;
    private const int ArmSummitP = 50_000;
    private const int ArmSummitFlowerP = 45_000;
    private const int EndBelow = 200_000;
    private const int ForkBonusMain = 300_000;
    private const int ForkBonusOther = 100_000;
    private const int TipForkBonus = 1_500_000;
    private const int TurnWeight = 350_000;
    private const int SizeWeight = 1_000_000;
    private const int HashWeight = 6;
    private const int FoothillP = 12_000;
    private const int CoreTries = 40;
    private const int RangeArea = 450;
    private const int MaxRanges = 24;
    private const int MinRangeOk = 100;
    private const int ShareMin = 130;
    private const int ShareMax = 200;
    private const int ShareFullAt = 6000;
    private const double TwoLanesAboveW = 26.0;
    private const double LaneOffset = 0.35;
    private const double CoreBand = 0.6;
    private const double CoreLane = 0.2;

    private static readonly (int Size, int Upto)[] SummitMix = [(5, 25_000), (7, 65_000), (8, 100_000)];

    private static readonly string[] Cores = ["peaksc_massif19", "peaksc_massif12", "peaksc_massif10", "peaksc_flower_fork"];
    private static readonly string[] Foothills = ["peaks_single_s", "peaks_knoll", "peaks_twin"];

    private static readonly string[] Looks =
    [
        "peakt_cirque7", "peakt_meltwater7", "peakt_paternoster3", "peakt_saddle4",
        "peakspring_bend_crook", "peakspring_end_mouth", "peakspring_flower_snowmelt",
        "peakspring_pair_hollow", "peakspring_seep",
        "peakfall_melt1", "peakfall_ribbon7", "peakfall_saddle3", "peakfall_steps3",
    ];

    private static readonly string[] FullOnly = ["peakfall_ribbon7"];
    private static readonly string[] Plain = ["peakspring_seep", "peakspring_pair_hollow", "peakspring_flower_snowmelt"];
    private const string GorgePiece = "peaksc_bend";

    // ---- small helpers
    private static int Mod6(int v) => ((v % 6) + 6) % 6;

    private static HexCoord Add(HexCoord a, HexCoord b, int n = 1) => new(a.Q + (n * b.Q), a.R + (n * b.R));

    private static HexCoord Step(HexCoord a, int k) => new(a.Q + PeakFrame.Dirs[k].Q, a.R + PeakFrame.Dirs[k].R);

    private static HexCoord RotCell(HexCoord c, int k)
    {
        var q = c.Q;
        var r = c.R;
        for (var i = 0; i < Mod6(k); i++)
        {
            (q, r) = (q + r, -q);
        }

        return new HexCoord(q, r);
    }

    private static int TurnSign(int travel, int k)
    {
        var d = Mod6(k - travel + 3) - 3;
        return (d > 0 ? 1 : 0) - (d < 0 ? 1 : 0);
    }

    private static int TurnRun(int run, int sign)
    {
        if (sign == 0)
        {
            return 0;
        }

        return run * sign > 0 ? run + sign : sign;
    }

    private static int WantSize(int s)
    {
        if (s > BigAbove)
        {
            return 5;
        }

        if (s > 550_000)
        {
            return 4;
        }

        if (s > 380_000)
        {
            return 3;
        }

        return s > EndBelow ? 2 : 0;
    }

    private static int Decay(int s, int hexes)
    {
        s = (int)((long)s * ChainDecayPiece / 1000);
        for (var i = 0; i < Math.Min(hexes, HexDecayCap); i++)
        {
            s = (int)((long)s * ChainDecayHex / 1000);
        }

        return s;
    }

    private static bool StraightThrough(PeakExitDef[] exits)
    {
        foreach (var a in exits)
        {
            foreach (var b in exits)
            {
                if (b.Dir == (a.Dir + 3) % 6)
                {
                    return true;
                }
            }
        }

        return false;
    }

    private static int CompareCells(HexCoord a, HexCoord b) => a.Q != b.Q ? a.Q.CompareTo(b.Q) : a.R.CompareTo(b.R);

    private readonly record struct Edge(HexCoord Cell, int Dir);

    private sealed record PlacedPiece(string Name, HexCoord Anchor, int Rot, int Range, PeakPieceKind Kind, HexCoord[] Cells, Edge[] Exits);

    private readonly record struct OpenExit(int S, int Order, HexCoord T, int Back, int Rid, int Heading, int? Left, HexCoord Src, int Since, int Run);

    private readonly record struct Candidate(long Score, int Index, string Name, int Rot, HexCoord Anchor, HexCoord[] Wc, Edge[] We);

    private sealed class IslandPlan
    {
        private readonly int _seed;
        private readonly HashSet<HexCoord> _land;
        private readonly Dictionary<HexCoord, PeakEligibleCell> _elig = [];
        private readonly double _len;
        private readonly HashSet<HexCoord> _ok = [];
        private readonly List<HexCoord> _okSorted;
        private readonly Dictionary<HexCoord, int> _owner = [];
        private readonly Dictionary<HexCoord, int> _reserved = [];
        private readonly List<PlacedPiece> _pieces = [];
        private readonly List<OpenExit> _exitsOpen = [];
        private int _order;
        private readonly HashSet<HexCoord> _mainCells = [];
        private readonly int _budget;
        private int _used;
        private readonly int _nRanges;
        private readonly List<PeakSpring> _springs = [];
        private readonly List<PeakGorge> _gorges = [];

        public IslandPlan(int seed, PeakIslandInput island)
        {
            _seed = seed;
            _land = new HashSet<HexCoord>(island.Land);
            foreach (var e in island.Eligible)
            {
                _elig[new HexCoord(e.Q, e.R)] = e;
            }

            _len = island.Len;
            foreach (var c in _elig.Keys)
            {
                var all = true;
                for (var n = 1; n <= EdgeGap && all; n++)
                {
                    for (var k = 0; k < 6; k++)
                    {
                        if (!_land.Contains(Add(c, PeakFrame.Dirs[k], n)))
                        {
                            all = false;
                            break;
                        }
                    }
                }

                if (all)
                {
                    _ok.Add(c);
                }
            }

            _okSorted = [.. _ok];
            _okSorted.Sort(CompareCells);
            var nOk = _ok.Count;
            var share = ShareMin + ((ShareMax - ShareMin) * Math.Min(nOk, ShareFullAt) / ShareFullAt);
            _budget = nOk * share / 1000;
            _nRanges = Math.Min(MaxRanges, Math.Max(nOk >= MinRangeOk ? 1 : 0, (nOk + (RangeArea / 2)) / RangeArea));
        }

        private int H(int salt, int a, int b) => ValueNoise.Hash2Int(a, b, _seed + salt);

        private int H3(int salt, int a, int b, int c) => ValueNoise.Hash2Int(ValueNoise.Hash2Int(a, b, _seed + salt), c, _seed + salt);

        // ---- geometry
        private static (HexCoord[] Cells, Edge[] Exits) Placed(string name, int rot, HexCoord anchor)
        {
            var def = PiecesByName[name];
            var wc = new HexCoord[def.Cells.Length];
            for (var i = 0; i < wc.Length; i++)
            {
                wc[i] = Add(anchor, RotCell(def.Cells[i], rot));
            }

            var we = new Edge[def.Exits.Length];
            for (var i = 0; i < we.Length; i++)
            {
                we[i] = new Edge(Add(anchor, RotCell(def.Exits[i].Cell, rot)), (def.Exits[i].Dir + rot) % 6);
            }

            return (wc, we);
        }

        private bool ClearOfOthers(HexCoord cell, int rid)
        {
            for (var d = 1; d <= Gap; d++)
            {
                for (var k = 0; k < 6; k++)
                {
                    var n = Add(cell, PeakFrame.Dirs[k], d);
                    int o;
                    if (!_owner.TryGetValue(n, out o) && !_reserved.TryGetValue(n, out o))
                    {
                        continue;
                    }

                    if (o != rid)
                    {
                        return false;
                    }
                }
            }

            return true;
        }

        private bool CanTake(HexCoord[] wc, Edge[] we, int rid, HexCoord? entry, Edge? entryEdge)
        {
            var cellSet = new HashSet<HexCoord>(wc);
            foreach (var c in wc)
            {
                if (!_ok.Contains(c) || _owner.ContainsKey(c))
                {
                    return false;
                }

                if (_reserved.ContainsKey(c) && entry != c)
                {
                    return false;
                }

                if (!ClearOfOthers(c, rid))
                {
                    return false;
                }
            }

            foreach (var e in we)
            {
                var t = Step(e.Cell, e.Dir);
                if (entry == t)
                {
                    continue;
                }

                if (cellSet.Contains(t))
                {
                    return false;
                }

                if (_owner.ContainsKey(t))
                {
                    if (entryEdge != e)
                    {
                        return false;
                    }

                    continue;
                }

                if (!_ok.Contains(t) || _reserved.ContainsKey(t) || !ClearOfOthers(t, rid))
                {
                    return false;
                }
            }

            return true;
        }

        // ---- the pass guarantee
        private bool KeepsLandWhole(HexCoord[] wc, Edge[] we, Edge? entryEdge)
        {
            var newCells = new List<HexCoord>();
            var seen = new HashSet<HexCoord>();
            foreach (var c in wc)
            {
                if (!_owner.ContainsKey(c) && !_reserved.ContainsKey(c) && seen.Add(c))
                {
                    newCells.Add(c);
                }
            }

            foreach (var e in we)
            {
                if (entryEdge == e)
                {
                    continue;
                }

                var t = Step(e.Cell, e.Dir);
                if (!_owner.ContainsKey(t) && !_reserved.ContainsKey(t) && seen.Add(t))
                {
                    newCells.Add(t);
                }
            }

            if (newCells.Count == 0)
            {
                return true;
            }

            bool Blocked(HexCoord c) => _owner.ContainsKey(c) || _reserved.ContainsKey(c) || seen.Contains(c);

            // the mountain blob the new hexes join; a pocket of free land it could close off lies inside its (q, r) box
            var blob = new HashSet<HexCoord>(newCells);
            var stack = new Stack<HexCoord>(newCells);
            while (stack.Count > 0)
            {
                var c = stack.Pop();
                foreach (var d in PeakFrame.Dirs)
                {
                    var n = Add(c, d);
                    if (!blob.Contains(n) && Blocked(n))
                    {
                        blob.Add(n);
                        stack.Push(n);
                    }
                }
            }

            var qmin = int.MaxValue;
            var qmax = int.MinValue;
            var rmin = int.MaxValue;
            var rmax = int.MinValue;
            foreach (var c in blob)
            {
                qmin = Math.Min(qmin, c.Q);
                qmax = Math.Max(qmax, c.Q);
                rmin = Math.Min(rmin, c.R);
                rmax = Math.Max(rmax, c.R);
            }

            bool Free(HexCoord c) => _land.Contains(c) && !Blocked(c);

            var border = new List<HexCoord>();
            foreach (var c in newCells)
            {
                foreach (var d in PeakFrame.Dirs)
                {
                    var n = Add(c, d);
                    if (Free(n))
                    {
                        border.Add(n);
                    }
                }
            }

            // every free hex beside the new ones must still reach free land outside the box
            var outside = new HashSet<HexCoord>();
            foreach (var b in border)
            {
                if (outside.Contains(b))
                {
                    continue;
                }

                var reached = new HashSet<HexCoord> { b };
                var st = new Stack<HexCoord>();
                st.Push(b);
                var escaped = false;
                while (st.Count > 0 && !escaped)
                {
                    var c = st.Pop();
                    foreach (var d in PeakFrame.Dirs)
                    {
                        var n = Add(c, d);
                        if (reached.Contains(n) || !Free(n))
                        {
                            continue;
                        }

                        if (outside.Contains(n) || n.Q < qmin || n.Q > qmax || n.R < rmin || n.R > rmax)
                        {
                            escaped = true;
                            break;
                        }

                        reached.Add(n);
                        st.Push(n);
                    }
                }

                if (!escaped)
                {
                    return false;
                }

                outside.UnionWith(reached);
            }

            return true;
        }

        // ---- placing
        /// <summary>The spine axis at t, turned to agree with hd (a main way follows the spine).</summary>
        private int HeadingAt(HexCoord t, int hd)
        {
            if (!_elig.TryGetValue(t, out var e))
            {
                return hd;
            }

            var a = e.Axis;
            return Dot2[Mod6(a - hd)] > 0 ? a : a + 3;
        }

        private void Put(string name, int rot, HexCoord anchor, int rid, int strength, int heading, Edge? entryEdge, int? left = null, int since = 0, int run = 0)
        {
            var (wc, we) = Placed(name, rot, anchor);
            var size = PiecesByName[name].Size;
            foreach (var c in wc)
            {
                _owner[c] = rid;
                _reserved.Remove(c);
            }

            _pieces.Add(new PlacedPiece(
                name, anchor, rot, rid, entryEdge is null ? PeakPieceKind.Core : (left is null ? PeakPieceKind.Main : PeakPieceKind.Arm), wc, we));
            _used += wc.Length;
            var onward = we.Where(e => entryEdge != e).ToList();
            if (onward.Count == 0)
            {
                return;
            }

            Edge best = onward[0];
            foreach (var e in onward)
            {
                if (Dot2[Mod6(e.Dir - heading)] > Dot2[Mod6(best.Dir - heading)])
                {
                    best = e;
                }
            }

            var mains = new List<Edge> { best };
            if (entryEdge is null)
            {
                var worst = onward[0];
                foreach (var e in onward)
                {
                    if (Dot2[Mod6(e.Dir - heading)] < Dot2[Mod6(worst.Dir - heading)])
                    {
                        worst = e;
                    }
                }

                mains.Add(worst);
            }

            var sOn = Decay(strength, wc.Length);
            var sinceOn = size >= 5 ? 0 : Math.Max(since, 0) + 1;
            if (left is null)
            {
                foreach (var c in wc)
                {
                    _mainCells.Add(c);
                }
            }

            foreach (var e in onward)
            {
                var t = Step(e.Cell, e.Dir);
                _reserved[t] = rid;
                var isMain = mains.Contains(e);
                var s = isMain ? sOn : (int)((long)sOn * ArmShare / 1000);
                int hd;
                if (isMain)
                {
                    hd = Dot2[Mod6(e.Dir - heading)] >= 0 ? heading : (heading + 3) % 6;
                    hd = Mod6(HeadingAt(t, hd));
                }
                else
                {
                    hd = e.Dir;
                }

                int? lf;
                if (left is null)
                {
                    lf = isMain ? null : ArmPiecesMin + (int)((long)H(SaltArmPieces, t.Q, t.R) * (ArmPiecesMax - ArmPiecesMin + 1) / 100000);
                }
                else
                {
                    lf = isMain ? left - 1 : Math.Min(1, left.Value - 1);
                }

                _order++;
                int runOn;
                if (isMain && lf is null && entryEdge is not null)
                {
                    runOn = TurnRun(run, TurnSign((entryEdge.Value.Dir + 3) % 6, e.Dir));
                }
                else
                {
                    runOn = 0;
                }

                _exitsOpen.Add(new OpenExit(s, _order, t, (e.Dir + 3) % 6, rid, hd, lf, e.Cell, isMain && lf is null ? sinceOn : 0, runOn));
            }
        }

        private bool FillExit(int s, HexCoord t, int back, int rid, int heading, HexCoord src, int? left = null, int floor = 2, int since = 0, int run = 0)
        {
            var over = _used >= _budget;
            var want = (s < EndBelow || over || left == 0) ? 0 : WantSize(s);
            var summit = left is null && want > 0 && floor == 2 && since >= 1 && s >= SummitMin;
            var armOpen = left is not null && since >= 0 && _mainCells.Contains(src) && want > 0 && floor == 2
                && H(SaltArmSummit, t.Q, t.R) < ArmSummitP;
            if (armOpen)
            {
                floor = 5;
                want = H(SaltArmSummitSize, t.Q, t.R) < ArmSummitFlowerP ? 5 : 7;
            }
            else if (left == 1 && floor == 2 && want > 0 && since >= 0)
            {
                floor = 1;
            }

            if (summit)
            {
                floor = 5;
                var r = H(SaltSummitMix, t.Q, t.R);
                foreach (var (size, upto) in SummitMix)
                {
                    if (r < upto)
                    {
                        want = size;
                        break;
                    }
                }
            }

            var entryEdge = new Edge(t, back);
            var cands = new List<Candidate>();
            var pieces = PeakCatalogueData.Pieces;
            for (var pi = 0; pi < pieces.Length; pi++)
            {
                var def = pieces[pi];
                var size = def.Size;
                if (StraightThrough(def.Exits))
                {
                    continue;
                }

                if (want == 0)
                {
                    if (size != 0)
                    {
                        continue;
                    }
                }
                else if (size > want + 1 || size < floor)
                {
                    continue;
                }

                for (var rot = 0; rot < 6; rot++)
                {
                    foreach (var ex in def.Exits)
                    {
                        if ((ex.Dir + rot) % 6 != back)
                        {
                            continue;
                        }

                        var rc = RotCell(ex.Cell, rot);
                        var anchor = new HexCoord(t.Q - rc.Q, t.R - rc.R);
                        var (wc, we) = Placed(def.Name, rot, anchor);
                        if (!CanTake(wc, we, rid, t, entryEdge))
                        {
                            continue;
                        }

                        if (size > 0 && _used + wc.Length > _budget)
                        {
                            continue;
                        }

                        var onward = we.Where(e => entryEdge != e).Select(e => e.Dir).ToList();
                        if (left is null && onward.Count > 0 && want > 0)
                        {
                            var kMain = onward[0];
                            foreach (var k in onward)
                            {
                                if (Dot2[Mod6(k - heading)] > Dot2[Mod6(kMain - heading)])
                                {
                                    kMain = k;
                                }
                            }

                            if (Math.Abs(TurnRun(run, TurnSign((back + 3) % 6, kMain))) > MaxSameTurns)
                            {
                                continue;
                            }
                        }

                        var turn = 0;
                        if (onward.Count > 0)
                        {
                            turn = onward.Max(k => Dot2[Mod6(k - heading)]);
                        }

                        long score = ((long)-SizeWeight * Math.Abs(size - want)) + ((long)TurnWeight * turn)
                            + ((long)HashWeight * H3(SaltScore, t.Q, t.R, (pi * 6) + rot));
                        if (def.Exits.Length >= 3 && want >= 2)
                        {
                            score += left is null ? ForkBonusMain : ForkBonusOther;
                        }

                        if (floor == 1 && size == 1 && def.Exits.Length >= 3)
                        {
                            score += TipForkBonus;
                        }

                        cands.Add(new Candidate(score, cands.Count, def.Name, rot, anchor, wc, we));
                    }
                }
            }

            // best score first; equal scores keep the enumeration order
            cands.Sort((a, b) => a.Score != b.Score ? b.Score.CompareTo(a.Score) : a.Index.CompareTo(b.Index));
            foreach (var c in cands)
            {
                if (!KeepsLandWhole(c.Wc, c.We, entryEdge))
                {
                    continue;
                }

                Put(c.Name, c.Rot, c.Anchor, rid, s, heading, entryEdge, left, since, run);
                return true;
            }

            if (floor == 5)
            {
                return FillExit(s, t, back, rid, heading, src, left, floor: 2, since: -9, run: run);
            }

            if (want > 0 && floor > 1)
            {
                return FillExit(s, t, back, rid, heading, src, left, floor: 1, since: since, run: run);
            }

            return want > 0 && FillExit(0, t, back, rid, heading, src, 0);
        }

        // ---- cores
        private List<HexCoord> CoreCandidates(int i)
        {
            var lanes = _elig.Values.Any(e => e.W > TwoLanesAboveW) ? 2 : 1;
            var bands = (_nRanges + lanes - 1) / lanes;
            var band = i / lanes;
            var lane = i % lanes;
            var half = _len / (2 * bands);
            var sI = half * ((2 * band) + 1);
            var off = lanes == 1 ? 0.0 : (lane == 0 ? LaneOffset : -LaneOffset);
            var found = new List<(int H, HexCoord C)>();
            foreach (var c in _okSorted)
            {
                var e = _elig[c];
                if (Math.Abs(e.S - sI) <= half * CoreBand && Math.Abs(e.D - (off * e.W)) <= CoreLane * e.W)
                {
                    found.Add((H(SaltCoreOrder, c.Q, c.R), c));
                }
            }

            found.Sort((a, b) => a.H != b.H ? a.H.CompareTo(b.H) : CompareCells(a.C, b.C));
            return found.Take(CoreTries).Select(f => f.C).ToList();
        }

        private bool PlaceCore(int rid)
        {
            foreach (var c in CoreCandidates(rid))
            {
                var first = (int)((long)H(SaltCorePiece, c.Q, c.R) * Cores.Length / 100000);
                var r0 = (int)((long)H(SaltCoreRot, c.Q, c.R) * 6 / 100000);
                for (var j = 0; j < Cores.Length; j++)
                {
                    var core = Cores[(first + j) % Cores.Length];
                    for (var dr = 0; dr < 6; dr++)
                    {
                        var rot = (r0 + dr) % 6;
                        var (wc, we) = Placed(core, rot, c);
                        if (_used + wc.Length > _budget)
                        {
                            continue;
                        }

                        if (!CanTake(wc, we, rid, null, null) || !KeepsLandWhole(wc, we, null))
                        {
                            continue;
                        }

                        Put(core, rot, c, rid, S1, _elig[c].Axis, null);
                        return true;
                    }
                }
            }

            return false;
        }

        public IslandPlan Run()
        {
            for (var rid = 0; rid < _nRanges; rid++)
            {
                PlaceCore(rid);
            }

            while (_exitsOpen.Count > 0)
            {
                // the open exit with the key (arm?, -s, order) smallest
                var bi = 0;
                for (var i = 1; i < _exitsOpen.Count; i++)
                {
                    if (ExitBefore(_exitsOpen[i], _exitsOpen[bi]))
                    {
                        bi = i;
                    }
                }

                var x = _exitsOpen[bi];
                _exitsOpen.RemoveAt(bi);
                if (!FillExit(x.S, x.T, x.Back, x.Rid, x.Heading, x.Src, x.Left, since: x.Since, run: x.Run))
                {
                    throw new InvalidOperationException($"peak rule: exit at {x.T} could not be closed");
                }
            }

            // foothills: a single peak on a hex touching a range, two never touching
            var ranges = new HashSet<HexCoord>(_owner.Where(kv => kv.Value >= 0).Select(kv => kv.Key));
            foreach (var c in _okSorted)
            {
                if (_owner.ContainsKey(c))
                {
                    continue;
                }

                if (!PeakFrame.Dirs.Any(d => ranges.Contains(Add(c, d))))
                {
                    continue;
                }

                if (PeakFrame.Dirs.Any(d => _owner.TryGetValue(Add(c, d), out var o) && o < 0))
                {
                    continue;
                }

                if (H(SaltFoothill, c.Q, c.R) >= FoothillP)
                {
                    continue;
                }

                if (!KeepsLandWhole([c], [], null))
                {
                    continue;
                }

                var rid = -1 - _pieces.Count;
                var name = Foothills[(int)((long)H(SaltFoothillKind, c.Q, c.R) * 3 / 100000)];
                var rot = (int)((long)H(SaltFoothillRot, c.Q, c.R) * 6 / 100000);
                _owner[c] = rid;
                _pieces.Add(new PlacedPiece(name, c, rot, rid, PeakPieceKind.Foothill, [c], []));
            }

            CheckClosed();
            WaterSlots();
            return this;
        }

        private static bool ExitBefore(OpenExit a, OpenExit b)
        {
            var al = a.Left is not null;
            var bl = b.Left is not null;
            if (al != bl)
            {
                return !al;
            }

            if (a.S != b.S)
            {
                return a.S > b.S;
            }

            return a.Order < b.Order;
        }

        private void CheckClosed()
        {
            var edges = new HashSet<Edge>();
            foreach (var p in _pieces)
            {
                edges.UnionWith(p.Exits);
            }

            foreach (var e in edges)
            {
                if (!edges.Contains(new Edge(Step(e.Cell, e.Dir), (e.Dir + 3) % 6)))
                {
                    throw new InvalidOperationException($"peak rule: open exit at {e.Cell} dir {e.Dir}");
                }
            }

            if (_reserved.Count > 0)
            {
                throw new InvalidOperationException("peak rule: reservations left");
            }
        }

        // ---- cell roles (singleTile art) and water slots
        private Dictionary<HexCoord, PeakCellRole> Roles()
        {
            var roles = new Dictionary<HexCoord, PeakCellRole>();
            foreach (var p in _pieces)
            {
                var cells = new HashSet<HexCoord>(p.Cells);
                var exitCells = new HashSet<HexCoord>(p.Exits.Select(e => e.Cell));
                foreach (var c in p.Cells)
                {
                    PeakCellRole role;
                    if (p.Kind == PeakPieceKind.Foothill)
                    {
                        role = PeakCellRole.Summit;
                    }
                    else if (p.Cells.Length <= 2)
                    {
                        role = PeakCellRole.Crest;
                    }
                    else if (c == p.Anchor || PeakFrame.Dirs.All(d => cells.Contains(Add(c, d))))
                    {
                        role = PeakCellRole.Summit;
                    }
                    else if (exitCells.Contains(c))
                    {
                        role = PeakCellRole.Crest;
                    }
                    else
                    {
                        role = PeakCellRole.Shoulder;
                    }

                    roles[c] = role;
                }
            }

            return roles;
        }

        private static List<(HexCoord Off, int Rot)> Fits(PeakLookDef look, HexCoord[] wcells, Edge[] wexits)
        {
            var cells = look.Cells;
            var tc = new HashSet<HexCoord>(wcells);
            var te = new HashSet<Edge>(wexits);
            var res = new List<(HexCoord, int)>();
            for (var r = 0; r < 6; r++)
            {
                var c0 = RotCell(cells[0], r);
                foreach (var w in wcells)
                {
                    var off = new HexCoord(w.Q - c0.Q, w.R - c0.R);
                    if (!tc.SetEquals(cells.Select(c => Add(off, RotCell(c, r)))))
                    {
                        continue;
                    }

                    var mine = look.Exits.Select(h => new Edge(Add(off, RotCell(h.Cell, r)), (h.Dir + r) % 6));
                    if (te.SetEquals(mine))
                    {
                        res.Add((off, r));
                    }
                }
            }

            return res;
        }

        /// <summary>
        /// Per placed range piece, the spring the water rule offers there: the looks of its slot readable in the placed
        /// rotation (full-only looks only at full), else a plain spring of the shape, in hashed order; the first whose
        /// outflow faces free land is the slot.
        /// </summary>
        private void WaterSlots()
        {
            foreach (var p in _pieces)
            {
                if (p.Kind == PeakPieceKind.Foothill)
                {
                    continue;
                }

                if (p.Name == GorgePiece)
                {
                    var ge = PeakCatalogueData.GorgeEdges.Select(k => (k + p.Rot) % 6).ToArray();
                    _gorges.Add(new PeakGorge(p.Anchor, ge[0], ge[1]));
                }

                var opts = new List<(string Name, HexCoord Anchor, int Rot)>();
                var tier = PeakSpringTier.Reads;
                foreach (var n in Looks)
                {
                    var lk = LooksByName[n];
                    foreach (var (a, r) in Fits(lk, p.Cells, p.Exits))
                    {
                        var band = lk.Readability[r];
                        if (band == "full" || (band == "good" && !FullOnly.Contains(n)))
                        {
                            opts.Add((n, a, r));
                        }
                    }
                }

                if (opts.Count == 0)
                {
                    tier = PeakSpringTier.Plain;
                    foreach (var n in Plain)
                    {
                        foreach (var (a, r) in Fits(LooksByName[n], p.Cells, p.Exits))
                        {
                            opts.Add((n, a, r));
                        }
                    }
                }

                if (opts.Count == 0)
                {
                    continue;
                }

                var kk = (int)((long)H(SaltLookOrder, p.Anchor.Q, p.Anchor.R) * opts.Count / 100000);
                foreach (var (n, a, r) in opts.Skip(kk).Concat(opts.Take(kk)))
                {
                    var lk = LooksByName[n];
                    var oc = Add(a, RotCell(lk.OutflowCell, r));
                    var edge = (lk.OutflowEdge + r) % 6;
                    var t = Step(oc, edge);
                    if (_land.Contains(t) && !_owner.ContainsKey(t))
                    {
                        _springs.Add(new PeakSpring(n, a, r, oc, edge, tier));
                        break;
                    }
                }
            }
        }

        public PeakPlan ToPlan()
        {
            var roles = Roles();
            var shoulders = new HashSet<HexCoord>(
                roles.Where(kv => kv.Value == PeakCellRole.Shoulder && H(SaltShoulder, kv.Key.Q, kv.Key.R) >= 50000).Select(kv => kv.Key));
            var pieces = _pieces
                .Select(p => new PeakPiece(
                    p.Name,
                    p.Anchor,
                    p.Rot,
                    p.Range,
                    p.Kind,
                    p.Cells,
                    p.Exits.Select(e => new PeakExit(e.Cell, e.Dir)).ToArray(),
                    PiecesByName[p.Name].Base,
                    PiecesByName[p.Name].BaseRot))
                .ToArray();
            return new PeakPlan(pieces, roles, shoulders, _springs.ToArray(), _gorges.ToArray());
        }
    }
}
