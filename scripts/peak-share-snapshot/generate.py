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
  over a seed set, per orientation; per water-look slot, how often each look
  was placed and how often the plain piece stayed (the fallback); each look's
  readability per orientation as the study docs rate it.

Run it against a 3D_assets checkout that has the chain rule
(``scripts/compose_peakstyle.py``) and the water rule
(``scripts/compose_peak_water.py``) plus the springs and waterfalls
catalogues, e.g. a scratch merge of #215, #213 and #214:

    python3 scripts/peak-share-snapshot/generate.py /path/to/3d_assets \
        --seeds 1-100 --ref feat/peak-tarn-study --ref feat/peak-springs-study \
        --ref feat/peak-waterfall-study

The source commits (the checkout's HEAD and every ``--ref``'s sha) go into
the snapshot, so the numbers can be traced back to the rule they came from.
Replace this with live numbers once the rule port lands.
"""
import argparse
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..",
                       "src", "frontend", "src", "lib", "docs", "peak")

# A tile turned 60r degrees is drawn with camera CAM[r] (compose_peakstyle.CAM).
# The atlas frames are named by these cameras, so the page keys by them too.
CAM = ["W", "NW", "NE", "E", "SE", "SW"]

# Readability per rotation, transcribed from the study docs: the code has no
# such table yet. Springs: share of the spring's water pixels still visible
# under the topping (docs/peak-springs.md, "How much of the spring a rotation
# shows"), rated full >= 90 %, good >= 60 %, partial >= 25 %, else none.
# Waterfalls: the by-eye rating (docs/peak-waterfalls.md, "Facing"): "best"
# is full, "well" good, "partly"/"only the lowest step" partial, the rest none.
# Tarns and the gorge are not rated per rotation in docs/peak-tarns.md.
SPRING_VISIBLE = {
    "peakspring_end_mouth": [100, 91, 53, 4, 7, 44],
    "peakspring_flower_snowmelt": [71, 26, 0, 14, 47, 99],
    "peakspring_pair_hollow": [88, 13, 0, 28, 38, 91],
    "peakspring_bend_crook": [100, 61, 0, 0, 0, 62],
    "peakspring_seep": [99, 86, 36, 18, 32, 79],
}
FALL_RATING = {
    "peakfall_ribbon7": {2: "full", 1: "partial", 3: "partial"},
    "peakfall_saddle3": {4: "full", 5: "full", 0: "partial"},
    "peakfall_steps3": {5: "full", 0: "good", 4: "partial"},
    "peakfall_melt1": {3: "full", 4: "good", 2: "partial"},
}
READABILITY_SOURCE = {
    "spring": "docs/peak-springs.md, How much of the spring a rotation shows",
    "waterfall": "docs/peak-waterfalls.md, Facing",
}


def rate_percent(p):
    return "full" if p >= 90 else "good" if p >= 60 else "partial" if p >= 25 else "none"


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

    seeds = parse_seeds(args.seeds)
    placements = Counter()
    hexes = Counter()
    range_pl, foot_pl = Counter(), Counter()
    by_orient = defaultdict(Counter)
    before = Counter()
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
    in_rule = set(cw.LOOKS.values()) | set(cw.GORGE_OF.values())
    slot_looks = defaultdict(list)
    for name, e in catalogue.items():
        if "slotPieces" in e:
            slot_looks[tuple(e["slotPieces"])].append(name)
    slots = []
    for bases, looks in sorted(slot_looks.items()):
        total = sum(before[b] for b in bases)
        placed = {lk: placements[lk] for lk in sorted(looks)}
        fallback = total - sum(placed.values())
        slots.append({
            "id": "+".join(b.replace("peaksc_", "") for b in bases),
            "pieces": list(bases),
            "placements": total,
            "looks": placed,
            "fallback": fallback,
            "fallbackShare": round(fallback / total, 5) if total else None,
        })
    slot_of = {lk: s["id"] for s in slots for lk in s["looks"]}

    looks = {}
    for name, e in catalogue.items():
        if "slotPieces" not in e:
            continue
        kind = e["group"]
        if name in SPRING_VISIBLE:
            vis = SPRING_VISIBLE[name]
            read = {CAM[r]: {"rating": rate_percent(vis[r]), "percent": vis[r]} for r in range(6)}
        elif name in FALL_RATING:
            read = {CAM[r]: {"rating": FALL_RATING[name].get(r, "none")} for r in range(6)}
        else:
            read = None
        looks[name] = {
            "kind": kind,
            "slot": slot_of[name],
            "inRule": name in in_rule,
            "readability": read,
            "readabilitySource": READABILITY_SOURCE.get(kind) if read else None,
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
