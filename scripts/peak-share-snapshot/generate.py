#!/usr/bin/env python3
"""Study snapshot of the peak-style mountain rule, for the /docs/peak-mountains page.

The peak-style map rule (ranges of multi-hex pieces, then springs, falls and
tarns) is still Python in VanDooProject/3D_assets and not ported to the
game's TypeScript generator. Until it is, the docs page's admin view shows
the shares measured from that Python rule, written here into two JSON files:

- ``peakCatalogue.json``: every piece and water look - its footprint, exits,
  group, and for a water look the hex that draws its own base (the outflow,
  spring or pool hex) and the chain piece whose place it takes. The page
  lists its entries from this file.
- ``peakShareSnapshot.json``: placements and map hexes per piece and look
  over a seed set, per orientation; per water-look slot, which readability
  tier the placed rotations allowed, how often each look was placed, how
  often the rule's plain-spring fallback was used, and how often the plain
  chain piece stayed; each look's readability per orientation (from its
  catalogue).

Run it against a 3D_assets checkout that has the chain rule
(``scripts/compose_peakstyle.py``) and the water rule
(``scripts/compose_peak_water.py``) plus the springs and waterfalls
catalogues (3D_assets main since #215):

    python3 scripts/peak-share-snapshot/generate.py /path/to/3d_assets \
        --seeds 1-100 --ref main

With ``--coverage DIR`` it also takes the rock-coverage study
(3D_assets ``docs/peak-coverage.md``): ``DIR/coverage.json`` from
``scripts/peak_coverage.py pieces`` and ``DIR/world_coverage.txt`` from
``scripts/peak_coverage.py world`` (seeds 1-6), and rates every piece
against the study's recommended rule (``COVERAGE_RULE``).

The source commits (the checkout's HEAD and every ``--ref``'s sha) go into
the snapshot, so the numbers can be traced back to the rule they came from.
Replace this with live numbers once the rule port lands.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..",
                       "src", "frontend", "src", "lib", "docs", "peak")

# A tile turned 60r degrees is drawn with camera CAM[r] (compose_peakstyle.CAM).
# The atlas frames are named by these cameras, so the page keys by them too.
CAM = ["W", "NW", "NE", "E", "SE", "SW"]

# The coverage rule the owner keeps (docs/peak-coverage.md, "Recommendation"):
# piece mean >= 60 % over all hexes and cameras; every hex >= 45 % in every
# camera, cameras with an exit toward the viewer left out; 1-hex pieces exempt.
# The third point, "hex centre not grass", is not in coverage.json: the tool's
# centre test fails a tree too, so its cameras are listed, not rated.
COVERAGE_RULE = {"pieceMean": 0.60, "hexFloor": 0.45, "exemptHexes": 1}
WORLD_SEED = re.compile(r"seed (\d+): (\d+) land hexes, (\d+) mountain-piece hexes; mountain hexes rock mean "
                        r"(\d+)%, median (\d+)%, under 60%: (\d+) \((\d+)%\); whole map faces: grass (\d+)%, "
                        r"rock (\d+)%, snow (\d+)%, trees (\d+)%")
WORLD_FAMILY = re.compile(r"^  (.+?)\s+(\d+)  mean (\d+)%  under 60%: (\d+)%$")


def coverage_of(cov_dir):
    pieces = json.load(open(os.path.join(cov_dir, "coverage.json")))
    out = {}
    for name, p in pieces.items():
        hexes = {}
        for label, h in p["hexes"].items():
            q, r = label.split(",")
            hexes[f"q{q}_r{r}"] = {
                "mean": h["mean"], "min": h["min"], "minNoArch": h["min_noarch"], "archCameras": h["arch"],
                "tree": h["tree"], "snow": h["snow"], "rockByCamera": h["rock"],
                "centreNotRockCameras": h["centre_fails"], "exit": h["exit"],
            }
        exempt = p["n"] <= COVERAGE_RULE["exemptHexes"]
        mean_ok = p["mean"] >= COVERAGE_RULE["pieceMean"]
        floor_ok = all(h["minNoArch"] >= COVERAGE_RULE["hexFloor"] for h in hexes.values())
        out[name] = {
            "family": p["family"], "mean": p["mean"], "min": p["min"], "tree": p["tree"], "snow": p["snow"],
            "hexes": hexes,
            "rule": {"exempt": exempt, "meanOk": mean_ok, "floorOk": floor_ok,
                     "pass": exempt or (mean_ok and floor_ok)},
        }
    seeds, families = [], []
    for line in open(os.path.join(cov_dir, "world_coverage.txt")).read().splitlines():
        m = WORLD_SEED.match(line)
        if m:
            v = [int(x) for x in m.groups()]
            seeds.append({"seed": v[0], "landHexes": v[1], "mountainHexes": v[2], "rockMean": v[3] / 100,
                          "rockMedian": v[4] / 100, "under60": v[5], "under60Share": v[6] / 100,
                          "faces": {"grass": v[7] / 100, "rock": v[8] / 100, "snow": v[9] / 100, "trees": v[10] / 100}})
            continue
        m = WORLD_FAMILY.match(line)
        if m:
            families.append({"family": m.group(1), "hexes": int(m.group(2)), "rockMean": int(m.group(3)) / 100,
                             "under60Share": int(m.group(4)) / 100})
    return {"tool": "scripts/peak_coverage.py", "doc": "docs/peak-coverage.md", "rule": COVERAGE_RULE,
            "pieces": out, "world": {"seeds": seeds, "families": families}}


def git(repo, *args):
    return subprocess.check_output(["git", "-C", repo, *args], text=True).strip()


def parse_seeds(text):
    seeds = []
    for part in text.split(","):
        a, _, b = part.partition("-")
        seeds.extend(range(int(a), int(b or a) + 1))
    return seeds


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("assets", help="3D_assets checkout with the chain and water rules")
    ap.add_argument("--seeds", default="1-100")
    ap.add_argument("--ref", action="append", default=[], help="a 3D_assets ref the checkout is built from")
    ap.add_argument("--out", default=OUT_DIR)
    ap.add_argument("--coverage", help="peak_coverage.py output dir (coverage.json + world_coverage.txt)")
    ap.add_argument("--coverage-note", default="", help="how the coverage renders/maps were made, kept in the snapshot")
    args = ap.parse_args()

    assets = os.path.abspath(args.assets)
    sys.path.insert(0, os.path.join(assets, "scripts"))
    import compose_peakstyle as cp  # noqa: E402
    import compose_peak_water as cw  # noqa: E402

    peak_dir = os.path.join(assets, "MapTiles", "hextile", "peakstyle")
    chain_cat = json.load(open(os.path.join(peak_dir, "catalogue.json")))
    water_cats = {
        "tarn": json.load(open(os.path.join(peak_dir, "tarns", "catalogue.json"))),
        "spring": json.load(open(os.path.join(peak_dir, "springs", "catalogue.json"))),
        "waterfall": json.load(open(os.path.join(peak_dir, "waterfalls", "catalogue.json"))),
    }

    # ------------------------------------------------------------ catalogue
    def shape(cells, exits, k):
        """cells and exits turned by k 60-degree steps, moved so the smallest cell is (0, 0)."""
        cs = [cp.rot_cell(tuple(c), k) for c in cells]
        ex = [(cp.rot_cell(tuple(c), k), (e + k) % 6) for c, e in exits]
        o = min(cs)
        sub = lambda c: (c[0] - o[0], c[1] - o[1])  # noqa: E731
        return frozenset(map(sub, cs)), frozenset((sub(c), e) for c, e in ex)

    def same_shape(a, b):
        target = shape(b["cells"], b["exits"], 0)
        return any(shape(a["cells"], a["exits"], k) == target for k in range(6))

    catalogue = {}
    for name, e in sorted(chain_cat.items()):
        group = "base" if name.startswith("peaks_") else "connected"
        catalogue[name] = {
            "group": group,
            "hexes": len(e["cells"]),
            "exits": len(e["exits"]),
            "straight": group == "connected" and cp.straight_through([(tuple(c), k) for c, k in e["exits"]]),
            "cells": e["cells"],
        }
    water_base_key = {"tarn": "outflow", "spring": "spring", "waterfall": "pool"}
    for kind, cat in water_cats.items():
        for name, e in sorted(cat.items()):
            if e.get("animated"):
                continue  # the animated twin of a still look (peakfall_melt1_anim): same look, its own clip
            group = "gorge" if "gorge" in e else kind
            special = e.get("gorge") or e.get(water_base_key[kind])
            slot = sorted(n for n, c in chain_cat.items() if n.startswith("peaksc_") and same_shape(e, c))
            catalogue[name] = {
                "group": group,
                "hexes": len(e["cells"]),
                "exits": len(e["exits"]),
                "cells": e["cells"],
                "waterBase": {"family": special["base"], "part": "q{}_r{}".format(*special["cell"])},
                "slotPieces": slot,
            }
            if "base" in e and e["base"] not in slot:
                raise SystemExit(f"{name}: catalogue base {e['base']} does not match its shape ({slot})")

    # ------------------------------------------------------------ the rule
    class Measured(cw.WaterPlan):
        def place_water(self):
            self.before_water = list(self.pieces)
            super().place_water()
            self.slot_tiers = [(self.before_water[i][0], t) for i, t in self.slots.items()]

    seeds = parse_seeds(args.seeds)
    placements = Counter()
    hexes = Counter()
    range_pl, foot_pl = Counter(), Counter()
    by_orient = defaultdict(Counter)
    before = Counter()
    slot_tier = defaultdict(Counter)     # chain piece -> the tier its rotation allowed (reads/partial/plain/none)
    look_tier = defaultdict(Counter)     # look -> the tier it was placed in
    land_total = 0
    mountain_total = 0
    for seed in seeds:
        p = Measured(seed).run()
        land_total += len(p.land)
        for name, _anchor, rot, cells, rid in p.pieces:
            if name == cp.GROVE:
                continue
            placements[name] += 1
            hexes[name] += len(cells)
            mountain_total += len(cells)
            by_orient[name][CAM[rot % 6]] += 1
            (range_pl if rid >= 0 else foot_pl)[name] += 1
        for name, *_ in p.before_water:
            before[name] += 1
        for name, tier in p.slot_tiers:
            slot_tier[name][tier] += 1
        for tier, look in p.choices:
            look_tier[look][tier] += 1
    total_pl = sum(placements.values())

    pieces = {}
    for name in catalogue:
        n = placements[name]
        pieces[name] = {
            "placements": n,
            "placementShare": round(n / total_pl, 5),
            "hexes": hexes[name],
            "mapHexShare": round(hexes[name] / land_total, 5),
            "mountainHexShare": round(hexes[name] / mountain_total, 5),
            "rangePlacements": range_pl[name],
            "foothillPlacements": foot_pl[name],
            "byOrientation": {c: by_orient[name][c] for c in CAM},
        }

    # ------------------------------------------------------------ slots
    # A slot is the chain piece(s) a set of looks fits. Per slot placement, the
    # rule rates the looks for the rotation the chain placed it in: "reads"
    # (full or good), "partial" (only when nothing reads), "plain" (the plain
    # spring of that shape, when nothing shows: the fallback), "none". Caps and
    # gaps (sources per map and range, distance) then leave most slots as the
    # plain chain piece ("kept").
    in_rule = set(cw.LOOKS) | set(cw.GORGE_OF.values())
    water = cw.water_looks()
    slot_looks = defaultdict(list)
    for name, e in catalogue.items():
        if "slotPieces" in e:
            slot_looks[tuple(e["slotPieces"])].append(name)
    slots = []
    for bases, names in sorted(slot_looks.items()):
        total = sum(before[b] for b in bases)
        placed = {lk: placements[lk] for lk in sorted(names)}
        tiers = Counter()
        for b in bases:
            tiers.update(slot_tier[b])
        fallback = sum(look_tier[lk]["plain"] for lk in names)
        kept = total - sum(placed.values())
        slots.append({
            "id": "+".join(b.replace("peaksc_", "") for b in bases),
            "pieces": list(bases),
            "placements": total,
            "looks": placed,
            "rotationTiers": {t: tiers[t] for t in ("reads", "partial", "plain", "none")},
            "fallback": fallback,
            "fallbackShare": round(fallback / total, 5) if total else None,
            "kept": kept,
            "keptShare": round(kept / total, 5) if total else None,
        })
    slot_of = {lk: s["id"] for s in slots for lk in s["looks"]}

    looks = {}
    for name, e in catalogue.items():
        if "slotPieces" not in e:
            continue
        rated = water.get(name, {}).get("readability")
        looks[name] = {
            "kind": e["group"],
            "slot": slot_of[name],
            "inRule": name in in_rule,
            "placedByTier": {t: look_tier[name][t] for t in ("reads", "partial", "plain")},
            "readability": {CAM[r]: {"rating": rated[r]} for r in range(6)} if rated else None,
            "readabilitySource": "readability in the look's catalogue.json" if rated else None,
        }

    source = {
        "repo": "VanDooProject/3D_assets",
        "checkoutHead": git(assets, "rev-parse", "HEAD"),
        "refs": {r: git(assets, "rev-parse", f"origin/{r}") for r in args.ref},
        "rule": "compose_peakstyle.ChainPlan + compose_peak_water.WaterPlan",
    }
    snapshot = {
        "kind": "study-snapshot",
        "generator": "scripts/peak-share-snapshot/generate.py",
        "source": source,
        "seeds": {"from": min(seeds), "to": max(seeds), "count": len(seeds)},
        "map": {"columns": cp.MAP_W, "rows": cp.MAP_H, "hexes": land_total // len(seeds)},
        "totals": {"placements": total_pl, "mountainHexes": mountain_total, "mapHexes": land_total},
        "pieces": pieces,
        "slots": slots,
        "looks": looks,
    }
    if args.coverage:
        snapshot["coverage"] = {**coverage_of(args.coverage), "note": args.coverage_note}
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "peakCatalogue.json"), "w") as f:
        json.dump({"source": source, "pieces": catalogue}, f, indent=1)
        f.write("\n")
    with open(os.path.join(args.out, "peakShareSnapshot.json"), "w") as f:
        json.dump(snapshot, f, indent=1)
        f.write("\n")
    print(f"{len(seeds)} seeds, {total_pl} placements, {len(catalogue)} pieces/looks, {len(slots)} slots")


if __name__ == "__main__":
    main()
