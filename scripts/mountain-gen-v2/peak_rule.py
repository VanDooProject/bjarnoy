"""Mountain generation version 2: the peak rule, island edition (the reference both ports follow).

    python3 -I scripts/mountain-gen-v2/peak_rule.py golden <islands.json> <catalogue.json> <out.json>
    python3 -I scripts/mountain-gen-v2/peak_rule.py stats  <islands.json> <catalogue.json>

The rule is VanDooProject/3D_assets' chain rule (`scripts/compose_peakstyle.py`, `ChainPlan`) and the source
slots of its water rule (`scripts/compose_peak_water.py`, `WaterPlan.options`), moved from the study's
rectangle onto one green island and written so C#, TypeScript and this file give the same answer bit for bit:

  - every number the rule compares is an integer: strengths in millionths, scores in millionths, hash rolls
    in [0, 100000) (`ValueNoise.Hash2`'s own resolution); the study's cos/sin of 60-degree steps is an integer
    table (DOT2 = 2 cos), its md5 roll is `Hash2` with the salts below;
  - the only floats are the island input's spine numbers (s, d, w, len), read as given and only compared;
  - iteration orders are fixed: the catalogue's list order, rotations 0..5, exits in catalogue order, cells
    sorted by (q, r).

Island changes against the study (docs/design/world-generation-rules.md, "Mountain generation version 2"):

  - a mountain hex must be eligible (island land at depth MountainMaxDepth or less, with a spine) and keep
    EDGE_GAP hexes of island land around it (so ranges never touch the sea, a lake or the beach line);
  - the number of ranges and the share budget scale with the island's eligible hexes; range cores are set
    in bands along the spine (two lanes either side of it on wide islands), and a main way's heading follows
    the spine axis at every exit instead of a fixed map direction;
  - the pass guarantee: a placement (piece cells plus the exits it reserves) is taken only if the free land
    it touches stays one connected region, so no range ever cuts an island in two; the next-best candidate
    is tried when the best would.

Everything is in the game's frame: axial (q, r), directions k index DIRA = `HexCoord.Directions` /
`NEIGHBOR_DIRS`, and a rotation turns k into k + 1. The catalogue is already converted from the asset frame
(build_catalogue.py: cell (q, r) -> (-r, -q), direction k -> (k + 2) % 6); the asset frame's rotation index carries
over unchanged, so a piece placed with rotation `rot` is drawn from camera CAM[rot] of compose_peakstyle.
"""
import json
import sys

DIRA = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)]
DOT2 = [2, 1, -1, -2, -1, 1]          # 2 cos(60 (k - h)) by (k - h) mod 6

# ---- hash salts (docs/design/river-generation.md, hash-offset registry): odd numbers 701..727
SALT_CORE_ORDER = 701
SALT_CORE_PIECE = 703
SALT_CORE_ROT = 705
SALT_ARM_PIECES = 707
SALT_ARM_SUMMIT = 709
SALT_ARM_SUMMIT_SIZE = 711
SALT_SUMMIT_MIX = 713
SALT_SCORE = 715
SALT_FOOTHILL = 717
SALT_FOOTHILL_KIND = 719
SALT_FOOTHILL_ROT = 721
SALT_LOOK_ORDER = 723
SALT_SHOULDER = 725

S1 = 1_000_000                        # strength 1.0
GAP = 1                               # open hexes between two ranges
EDGE_GAP = 1                          # island land hexes around every mountain hex
CHAIN_DECAY = (800, 985)              # per mille kept per piece, and per hex of it (at most HEX_DECAY_CAP hexes)
HEX_DECAY_CAP = 4
ARM_SHARE = 800                       # per mille of the parent's strength an arm starts with
ARM_PIECES = (1, 2)
SUMMIT_MIN = 120_000
SUMMIT_MIX = ((5, 25_000), (7, 65_000), (8, 100_000))   # cumulative rolls
MAX_SAME_TURNS = 2
BIG_ABOVE = 620_000
ARM_SUMMIT_P = 50_000
ARM_SUMMIT_FLOWER_P = 45_000
END_BELOW = 200_000
FORK_BONUS = (300_000, 100_000)
TIP_FORK_BONUS = 1_500_000
TURN_WEIGHT = 350_000                 # 0.70 * DOT2 / 2
SIZE_WEIGHT = 1_000_000
HASH_WEIGHT = 6                       # 0.6 * roll / 100000, in millionths
FOOTHILL_P = 12_000
CORE_TRIES = 40
# island scaling
RANGE_AREA = 450                      # eligible hexes per range
MAX_RANGES = 24
MIN_RANGE_OK = 100                    # an island with fewer mountain-capable hexes gets no range
SHARE_MIN, SHARE_MAX, SHARE_FULL_AT = 130, 200, 6000   # budget per mille of the eligible hexes, by island size
TWO_LANES_ABOVE_W = 26.0              # TerrainSampler.SecondCrestMinWidth
LANE_OFFSET = 0.35
CORE_BAND = 0.6                       # share of a range's band its core may sit in
CORE_LANE = 0.2                       # |d - lane| / w a core may be off its lane

CORES = ("peaksc_massif19", "peaksc_massif12", "peaksc_massif10", "peaksc_flower_fork")
FOOTHILLS = ("peaks_single_s", "peaks_knoll", "peaks_twin")
LOOKS = ("peakt_cirque7", "peakt_meltwater7", "peakt_paternoster3", "peakt_saddle4",
         "peakspring_bend_crook", "peakspring_end_mouth", "peakspring_flower_snowmelt",
         "peakspring_pair_hollow", "peakspring_seep",
         "peakfall_melt1", "peakfall_ribbon7", "peakfall_saddle3", "peakfall_steps3")
FULL_ONLY = ("peakfall_ribbon7",)
PLAIN = ("peakspring_seep", "peakspring_pair_hollow", "peakspring_flower_snowmelt")
GORGE_PIECE = "peaksc_bend"


# ---- ValueNoise.Hash2, JavaScript number semantics
def _u32(v):
    return int(v) % 4294967296            # int() truncates towards zero, like ToUint32


def _i32(v):
    u = _u32(v)
    return u - 4294967296 if u >= 2147483648 else u


def hash2int(x, y, seed):
    """ValueNoise.Hash2 * 100000 as an integer in [0, 100000)."""
    h = float(x) * 374761393.0 + float(y) * 668265263.0 + float(seed) * 2147483647.0
    i = _i32(h)
    i = _i32(float(i ^ _i32(_u32(i) >> 13)) * 1274126177.0)
    i = i ^ _i32(_u32(i) >> 16)
    return _u32(i) % 100000


def add(a, b, n=1):
    return (a[0] + n * b[0], a[1] + n * b[1])


def hexdist(a, b):
    dq, dr = a[0] - b[0], a[1] - b[1]
    return max(abs(dq), abs(dr), abs(dq + dr))


def rot_cell(c, k):
    """Cell c turned k steps of DIRA (DIRA[i] -> DIRA[i + 1]) about the origin."""
    q, r = c
    for _ in range(k % 6):
        q, r = q + r, -q
    return (q, r)


def turn_sign(travel, k):
    d = (k - travel + 3) % 6 - 3
    return (d > 0) - (d < 0)


def turn_run(run, sign):
    if sign == 0:
        return 0
    return run + sign if run * sign > 0 else sign


def want_size(s):
    if s > BIG_ABOVE:
        return 5
    if s > 550_000:
        return 4
    if s > 380_000:
        return 3
    if s > END_BELOW:
        return 2
    return 0


def decay(s, hexes):
    s = s * CHAIN_DECAY[0] // 1000
    for _ in range(min(hexes, HEX_DECAY_CAP)):
        s = s * CHAIN_DECAY[1] // 1000
    return s


class Catalogue:
    def __init__(self, path):
        d = json.load(open(path))
        self.pieces = []                       # [(name, size, cells, exits)] in file order
        self.by_name = {}
        for p in d["pieces"]:
            e = (p["name"], p["size"], [tuple(c) for c in p["cells"]], [(tuple(c), k) for c, k in p["exits"]])
            self.pieces.append(e)
            self.by_name[p["name"]] = e
        self.looks = {}
        for lk in d["looks"]:
            self.looks[lk["name"]] = dict(cells=[tuple(c) for c in lk["cells"]],
                                          exits=[(tuple(c), k) for c, k in lk["exits"]],
                                          outflow_cell=tuple(lk["outflowCell"]), outflow_edge=lk["outflowEdge"],
                                          readability=lk["readability"])
        self.gorge_edges = d["gorge"]["edges"]


def straight_through(exits):
    ks = [k for _c, k in exits]
    return any((k + 3) % 6 in ks for k in ks)


class IslandPlan:
    def __init__(self, seed, island, cat):
        self.seed = seed
        self.cat = cat
        self.land = set(tuple(c) for c in island["land"])
        self.elig = {}
        for e in island["eligible"]:
            self.elig[(e["q"], e["r"])] = e
        self.len = island["len"]
        # where a mountain hex may go: eligible, with EDGE_GAP rings of island land around it
        self.ok = set()
        for c in self.elig:
            if all(add(c, DIRA[k], n) in self.land for n in range(1, EDGE_GAP + 1) for k in range(6)):
                self.ok.add(c)
        self.owner = {}
        self.reserved = {}
        self.pieces = []           # dicts
        self.exits_open = []
        self.order = 0
        self.main_cells = set()
        n_ok = len(self.ok)
        share = SHARE_MIN + (SHARE_MAX - SHARE_MIN) * min(n_ok, SHARE_FULL_AT) // SHARE_FULL_AT
        self.budget = n_ok * share // 1000
        self.used = 0
        self.n_ranges = min(MAX_RANGES, max(1 if n_ok >= MIN_RANGE_OK else 0, (n_ok + RANGE_AREA // 2) // RANGE_AREA))
        self.rejected_by_pass = 0

    def h(self, salt, a, b):
        return hash2int(a, b, self.seed + salt)

    def h3(self, salt, a, b, c):
        return hash2int(hash2int(a, b, self.seed + salt), c, self.seed + salt)

    # ---- geometry
    def placed(self, name, rot, anchor):
        _n, _s, cells, exits = self.cat.by_name[name]
        wc = [add(anchor, rot_cell(c, rot)) for c in cells]
        we = [(add(anchor, rot_cell(c, rot)), (k + rot) % 6) for c, k in exits]
        return wc, we

    def clear_of_others(self, cell, rid):
        for d in range(1, GAP + 1):
            for k in range(6):
                n = add(cell, DIRA[k], d)
                o = self.owner.get(n, self.reserved.get(n))
                if o is not None and o != rid:
                    return False
        return True

    def can_take(self, wc, we, rid, entry, entry_edge):
        cellset = set(wc)
        for c in wc:
            if c not in self.ok or c in self.owner:
                return False
            if c in self.reserved and c != entry:
                return False
            if not self.clear_of_others(c, rid):
                return False
        for c, k in we:
            t = add(c, DIRA[k])
            if t == entry:
                continue
            if t in cellset:
                return False
            if t in self.owner:
                if entry_edge != (c, k):
                    return False
                continue
            if t not in self.ok or t in self.reserved or not self.clear_of_others(t, rid):
                return False
        return True

    # ---- the pass guarantee
    def keeps_land_whole(self, wc, we, entry_edge):
        new = []
        seen = set()
        for c in wc:
            if c not in self.owner and c not in self.reserved and c not in seen:
                new.append(c)
                seen.add(c)
        for c, k in we:
            if (c, k) == entry_edge:
                continue
            t = add(c, DIRA[k])
            if t not in self.owner and t not in self.reserved and t not in seen:
                new.append(t)
                seen.add(t)
        if not new:
            return True

        def blocked(c):
            return c in self.owner or c in self.reserved or c in seen

        # the mountain blob the new hexes join (every range and foothill touching them); a pocket of free land
        # it could close off lies inside its (q, r) box, since mountains never touch non-land (EDGE_GAP)
        blob = set(new)
        stack = list(new)
        while stack:
            c = stack.pop()
            for d in DIRA:
                n = add(c, d)
                if n not in blob and blocked(n):
                    blob.add(n)
                    stack.append(n)
        qmin = min(c[0] for c in blob)
        qmax = max(c[0] for c in blob)
        rmin = min(c[1] for c in blob)
        rmax = max(c[1] for c in blob)

        def free(c):
            return c in self.land and not blocked(c)

        border = []
        for c in new:
            for d in DIRA:
                n = add(c, d)
                if free(n):
                    border.append(n)
        # every free hex beside the new ones must still reach free land outside the box
        outside = set()
        for b in border:
            if b in outside:
                continue
            reached = {b}
            stack = [b]
            escaped = False
            while stack and not escaped:
                c = stack.pop()
                for d in DIRA:
                    n = add(c, d)
                    if n in reached or not free(n):
                        continue
                    if n in outside or n[0] < qmin or n[0] > qmax or n[1] < rmin or n[1] > rmax:
                        escaped = True
                        break
                    reached.add(n)
                    stack.append(n)
            if not escaped:
                return False
            outside |= reached
        return True

    # ---- placing
    def heading_at(self, t, hd):
        """The spine axis at t, turned to agree with hd (a main way follows the spine)."""
        e = self.elig.get(t)
        if e is None:
            return hd
        a = e["axis"]
        return a if DOT2[(a - hd) % 6] > 0 else a + 3

    def put(self, name, rot, anchor, rid, strength, heading, entry_edge, left=None, since=0, run=0):
        wc, we = self.placed(name, rot, anchor)
        size = self.cat.by_name[name][1]
        for c in wc:
            self.owner[c] = rid
            self.reserved.pop(c, None)
        self.pieces.append(dict(name=name, anchor=anchor, rot=rot, cells=wc, exits=we, range=rid,
                                kind="core" if entry_edge is None else ("main" if left is None else "arm")))
        self.used += len(wc)
        onward = [(c, k) for c, k in we if (c, k) != entry_edge]
        if not onward:
            return
        best = None
        for e in onward:
            if best is None or DOT2[(e[1] - heading) % 6] > DOT2[(best[1] - heading) % 6]:
                best = e
        mains = [best]
        if entry_edge is None:
            worst = None
            for e in onward:
                if worst is None or DOT2[(e[1] - heading) % 6] < DOT2[(worst[1] - heading) % 6]:
                    worst = e
            mains.append(worst)
        s_on = decay(strength, len(wc))
        since_on = 0 if size >= 5 else max(since, 0) + 1
        if left is None:
            self.main_cells |= set(wc)
        for c, k in onward:
            t = add(c, DIRA[k])
            self.reserved[t] = rid
            is_main = (c, k) in mains
            s = s_on if is_main else s_on * ARM_SHARE // 1000
            if is_main:
                hd = heading if DOT2[(k - heading) % 6] >= 0 else (heading + 3) % 6
                hd = self.heading_at(t, hd) % 6
            else:
                hd = k
            if left is None:
                lf = None if is_main else ARM_PIECES[0] + self.h(SALT_ARM_PIECES, t[0], t[1]) * (
                    ARM_PIECES[1] - ARM_PIECES[0] + 1) // 100000
            else:
                lf = left - 1 if is_main else min(1, left - 1)
            self.order += 1
            if is_main and lf is None and entry_edge is not None:
                run_on = turn_run(run, turn_sign((entry_edge[1] + 3) % 6, k))
            else:
                run_on = 0
            self.exits_open.append((s, self.order, t, (k + 3) % 6, rid, hd, lf, c,
                                    since_on if (is_main and lf is None) else 0, run_on))

    def fill_exit(self, s, t, back, rid, heading, src, left=None, floor=2, since=0, run=0):
        over = self.used >= self.budget
        want = 0 if (s < END_BELOW or over or left == 0) else want_size(s)
        summit = left is None and want > 0 and floor == 2 and since >= 1 and s >= SUMMIT_MIN
        arm_open = (left is not None and since >= 0 and src in self.main_cells and want > 0 and floor == 2
                    and self.h(SALT_ARM_SUMMIT, t[0], t[1]) < ARM_SUMMIT_P)
        if arm_open:
            floor = 5
            want = 5 if self.h(SALT_ARM_SUMMIT_SIZE, t[0], t[1]) < ARM_SUMMIT_FLOWER_P else 7
        elif left == 1 and floor == 2 and want > 0 and since >= 0:
            floor = 1
        if summit:
            floor = 5
            r = self.h(SALT_SUMMIT_MIX, t[0], t[1])
            for size, upto in SUMMIT_MIX:
                if r < upto:
                    want = size
                    break
        entry_edge = (t, back)
        cands = []
        for pi, (name, size, cells, exits) in enumerate(self.cat.pieces):
            if straight_through(exits):
                continue
            if want == 0:
                if size != 0:
                    continue
            elif size > want + 1 or size < floor:
                continue
            for rot in range(6):
                for ec, ek in exits:
                    if (ek + rot) % 6 != back:
                        continue
                    rc = rot_cell(ec, rot)
                    anchor = (t[0] - rc[0], t[1] - rc[1])
                    wc, we = self.placed(name, rot, anchor)
                    if not self.can_take(wc, we, rid, t, entry_edge):
                        continue
                    if size > 0 and self.used + len(wc) > self.budget:
                        continue
                    onward = [k for c, k in we if (c, k) != entry_edge]
                    if left is None and onward and want > 0:
                        k_main = onward[0]
                        for k in onward:
                            if DOT2[(k - heading) % 6] > DOT2[(k_main - heading) % 6]:
                                k_main = k
                        if abs(turn_run(run, turn_sign((back + 3) % 6, k_main))) > MAX_SAME_TURNS:
                            continue
                    turn = max((DOT2[(k - heading) % 6] for k in onward), default=0)
                    score = (-SIZE_WEIGHT * abs(size - want) + TURN_WEIGHT * turn
                             + HASH_WEIGHT * self.h3(SALT_SCORE, t[0], t[1], pi * 6 + rot))
                    if len(exits) >= 3 and want >= 2:
                        score += FORK_BONUS[0] if left is None else FORK_BONUS[1]
                    if floor == 1 and size == 1 and len(exits) >= 3:
                        score += TIP_FORK_BONUS
                    cands.append((score, len(cands), name, rot, anchor, wc, we))
        # best score first; equal scores keep the enumeration order (the study's `score > best`)
        cands.sort(key=lambda x: (-x[0], x[1]))
        for _sc, _i, name, rot, anchor, wc, we in cands:
            if not self.keeps_land_whole(wc, we, entry_edge):
                self.rejected_by_pass += 1
                continue
            self.put(name, rot, anchor, rid, s, heading, entry_edge, left, since, run)
            return True
        if floor == 5:
            return self.fill_exit(s, t, back, rid, heading, src, left, floor=2, since=-9, run=run)
        if want > 0 and floor > 1:
            return self.fill_exit(s, t, back, rid, heading, src, left, floor=1, since=since, run=run)
        return want > 0 and self.fill_exit(0, t, back, rid, heading, src, 0)

    # ---- cores
    def core_candidates(self, i):
        lanes = 2 if any(e["w"] > TWO_LANES_ABOVE_W for e in self.elig.values()) else 1
        bands = (self.n_ranges + lanes - 1) // lanes
        band, lane = i // lanes, i % lanes
        half = self.len / (2 * bands)
        s_i = half * (2 * band + 1)
        off = 0.0 if lanes == 1 else (LANE_OFFSET if lane == 0 else -LANE_OFFSET)
        out = []
        for c in sorted(self.ok):
            e = self.elig[c]
            if abs(e["s"] - s_i) <= half * CORE_BAND and abs(e["d"] - off * e["w"]) <= CORE_LANE * e["w"]:
                out.append((self.h(SALT_CORE_ORDER, c[0], c[1]), c))
        out.sort()
        return [c for _h, c in out[:CORE_TRIES]]

    def place_core(self, rid):
        for c in self.core_candidates(rid):
            first = self.h(SALT_CORE_PIECE, c[0], c[1]) * len(CORES) // 100000
            r0 = self.h(SALT_CORE_ROT, c[0], c[1]) * 6 // 100000
            for j in range(len(CORES)):
                core = CORES[(first + j) % len(CORES)]
                for dr in range(6):
                    rot = (r0 + dr) % 6
                    wc, we = self.placed(core, rot, c)
                    if self.used + len(wc) > self.budget:
                        continue
                    if not self.can_take(wc, we, rid, None, None) or not self.keeps_land_whole(wc, we, None):
                        continue
                    self.put(core, rot, c, rid, S1, self.elig[c]["axis"], None)
                    return True
        return False

    def run(self):
        for rid in range(self.n_ranges):
            self.place_core(rid)
        while self.exits_open:
            self.exits_open.sort(key=lambda e: (e[6] is not None, -e[0], e[1]))
            s, _o, t, back, rid, heading, left, src, since, run = self.exits_open.pop(0)
            if not self.fill_exit(s, t, back, rid, heading, src, left, since=since, run=run):
                raise RuntimeError(f"exit at {t} could not be closed")
        # foothills: a single peak on a hex touching a range, two never touching
        ranges = set(c for c, r in self.owner.items() if r >= 0)
        for c in sorted(self.ok):
            if c in self.owner:
                continue
            if not any(add(c, d) in ranges for d in DIRA):
                continue
            if any(self.owner.get(add(c, d), 0) < 0 for d in DIRA):
                continue
            if self.h(SALT_FOOTHILL, c[0], c[1]) >= FOOTHILL_P:
                continue
            if not self.keeps_land_whole([c], [], None):
                self.rejected_by_pass += 1
                continue
            rid = -1 - len(self.pieces)
            name = FOOTHILLS[self.h(SALT_FOOTHILL_KIND, c[0], c[1]) * 3 // 100000]
            rot = self.h(SALT_FOOTHILL_ROT, c[0], c[1]) * 6 // 100000
            self.owner[c] = rid
            self.pieces.append(dict(name=name, anchor=c, rot=rot, cells=[c], exits=[], range=rid, kind="foothill"))
        self.check_closed()
        self.water_slots()
        return self

    def check_closed(self):
        edges = set()
        for p in self.pieces:
            edges |= set(p["exits"])
        bad = [(c, k) for c, k in edges if (add(c, DIRA[k]), (k + 3) % 6) not in edges]
        assert not bad, f"open exits {bad[:5]}"
        assert not self.reserved, "reservations left"

    # ---- cell roles (singleTile art) and water slots
    def roles(self):
        out = {}
        for p in self.pieces:
            cells = set(p["cells"])
            exit_cells = set(c for c, _k in p["exits"])
            for c in p["cells"]:
                if p["kind"] == "foothill":
                    role = "summit"
                elif len(p["cells"]) <= 2:
                    role = "crest"
                elif c == p["anchor"] or all(add(c, d) in cells for d in DIRA):
                    role = "summit"
                elif c in exit_cells:
                    role = "crest"
                else:
                    role = "shoulder"
                out[c] = role
        return out

    def fits(self, look, wcells, wexits):
        cells = look["cells"]
        tc = set(wcells)
        te = set(wexits)
        res = []
        for r in range(6):
            c0 = rot_cell(cells[0], r)
            for w in wcells:
                off = (w[0] - c0[0], w[1] - c0[1])
                if set(add(off, rot_cell(c, r)) for c in cells) != tc:
                    continue
                if set((add(off, rot_cell(h, r)), (k + r) % 6) for h, k in look["exits"]) == te:
                    res.append((off, r))
        return res

    def water_slots(self):
        """Per placed range piece, the spring the water rule offers there: the looks of its slot readable in the
        placed rotation (FULL_ONLY looks only at full), else a PLAIN spring of the shape, in hashed order; the
        first whose outflow faces free land is the slot."""
        self.springs = []
        self.gorges = []
        for p in self.pieces:
            if p["kind"] == "foothill":
                continue
            if p["name"] == GORGE_PIECE:
                ge = [(k + p["rot"]) % 6 for k in self.cat.gorge_edges]
                self.gorges.append(dict(cell=p["anchor"], edges=ge))
            opts, tier = [], "reads"
            for n in LOOKS:
                lk = self.cat.looks[n]
                for a, r in self.fits(lk, p["cells"], p["exits"]):
                    band = lk["readability"][r]
                    if band == "full" or (band == "good" and n not in FULL_ONLY):
                        opts.append((n, a, r))
            if not opts:
                tier = "plain"
                for n in PLAIN:
                    for a, r in self.fits(self.cat.looks[n], p["cells"], p["exits"]):
                        opts.append((n, a, r))
            if not opts:
                continue
            k = self.h(SALT_LOOK_ORDER, p["anchor"][0], p["anchor"][1]) * len(opts) // 100000
            for n, a, r in opts[k:] + opts[:k]:
                lk = self.cat.looks[n]
                oc = add(a, rot_cell(lk["outflow_cell"], r))
                edge = (lk["outflow_edge"] + r) % 6
                t = add(oc, DIRA[edge])
                if t in self.land and t not in self.owner:
                    self.springs.append(dict(look=n, anchor=a, rot=r, cell=oc, edge=edge, tier=tier))
                    break

    def output(self):
        roles = self.roles()
        return dict(
            pieces=[[p["name"], p["anchor"][0], p["anchor"][1], p["rot"], p["range"], p["kind"],
                     [list(c) for c in p["cells"]], [[c[0], c[1], k] for c, k in p["exits"]]] for p in self.pieces],
            roles=[[c[0], c[1], roles[c]] for c in sorted(roles)],
            shoulders=[[c[0], c[1]] for c in sorted(roles) if roles[c] == "shoulder"
                       and self.h(SALT_SHOULDER, c[0], c[1]) >= 50000],
            springs=[[s["look"], s["anchor"][0], s["anchor"][1], s["rot"], s["cell"][0], s["cell"][1], s["edge"],
                      s["tier"]] for s in self.springs],
            gorges=[[g["cell"][0], g["cell"][1], g["edges"][0], g["edges"][1]] for g in self.gorges],
        )


def components(cells):
    seen, out = set(), []
    for c in sorted(cells):
        if c in seen:
            continue
        seen.add(c)
        stack, n = [c], 0
        while stack:
            x = stack.pop()
            n += 1
            for d in DIRA:
                y = add(x, d)
                if y in cells and y not in seen:
                    seen.add(y)
                    stack.append(y)
        out.append(n)
    return sorted(out, reverse=True)


def cut_off(land, mountains):
    before = components(land)
    after = components(land - mountains)
    return (sum(after) - after[0]) - (sum(before) - before[0])


def input_digest(island):
    """The digest both ports compute over their own island input, so a golden mismatch tells an input drift from a
    rule drift: h = (h * 31 + v) mod 2^32 over q, r of every land hex, then q, r, axis, floor(1000 s), floor(1000 d),
    floor(1000 w) of every eligible hex, in the input's (q, r) order."""
    import math
    h = 0

    def mix(v):
        nonlocal h
        h = (h * 31 + v) % 4294967296

    for q, r in island["land"]:
        mix(q)
        mix(r)
    for e in island["eligible"]:
        for v in (e["q"], e["r"], e["axis"], math.floor(e["s"] * 1000), math.floor(e["d"] * 1000),
                  math.floor(e["w"] * 1000)):
            mix(v)
    return h


def main():
    cmd, islands_path, cat_path = sys.argv[1], sys.argv[2], sys.argv[3]
    cat = Catalogue(cat_path)
    islands = json.load(open(islands_path))
    if cmd == "golden":
        out = []
        for isl in islands:
            p = IslandPlan(isl["seed"], isl, cat).run()
            out.append(dict(seed=isl["seed"], preset=isl.get("preset", ""), radius=isl.get("radius", 0),
                            cellCol=isl["cellCol"], cellRow=isl["cellRow"], land=len(isl["land"]),
                            eligible=len(isl["eligible"]), inputDigest=input_digest(isl), **p.output()))
        with open(sys.argv[4], "w") as f:
            f.write("[\n" + ",\n".join(json.dumps(x, separators=(",", ":")) for x in out) + "\n]\n")
        print(f"{len(out)} islands")
    elif cmd == "stats":
        from collections import Counter
        tl = tm = te = tv = 0
        sizes, looks, tiers = Counter(), Counter(), Counter()
        rej = sp = cut = 0
        for isl in islands:
            p = IslandPlan(isl["seed"], isl, cat).run()
            cut += cut_off(p.land, set(p.owner))
            m = len(p.owner)
            tl += len(p.land)
            tm += m
            te += len(p.ok)
            tv += isl.get("v1Mountains", 0)
            rej += p.rejected_by_pass
            sp += len(p.springs)
            for q in p.pieces:
                sizes[len(q["cells"])] += 1
            for s in p.springs:
                looks[s["look"]] += 1
                tiers[s["tier"]] += 1
        print(f"islands {len(islands)}  mountain/land v2 {tm / tl:.3f} v1 {tv / tl:.3f}  mountain/ok {tm / te:.3f}")
        print("pieces per size", dict(sorted(sizes.items())))
        print(f"spring slots {sp} ({sp / len(islands):.1f}/island), tiers {dict(tiers)}, pass rejections {rej}")
        print("looks", dict(looks.most_common()))
        print(f"free land hexes outside their island's largest free region, minus the same without mountains: {cut}")


if __name__ == "__main__":
    main()
