"""Builds src/shared/peak-catalogue.json from a VanDooProject/3D_assets checkout (read only).

    python3 -I scripts/mountain-gen-v2/build_catalogue.py <3D_assets checkout> src/shared/peak-catalogue.json

Pieces: the chain pieces (`peaksc_*`, sizes from compose_peakstyle.SIZE) in the asset catalogue's order, then the
foothills. Looks: every spring source look of the tarn, spring and waterfall catalogues (animated ones left out),
normalised to cells, exits, outflow cell and edge, readability per rotation. Side bases: every base with its open
edges. Gorge: the edges peakt_gorge1 crosses.
"""
import json
import os
import sys

SIZE = {"peaksc_end_a": 0, "peaksc_end_b": 0, "peaksc_link": 1, "peaksc_bend": 1, "peaksc_pair": 2,
        "peaksc_tri": 3, "peaksc_line": 3, "peaksc_rhomb": 4, "peaksc_ell": 4, "peaksc_ell_m": 4,
        "peaksc_bar": 4, "peaksc_flower_fork": 5, "peaksc_flower_link": 5, "peaksc_massif10": 6,
        "peaksc_massif12": 7, "peaksc_massif19": 8,
        "peaksc_pair_turn": 2, "peaksc_pair_turn_m": 2, "peaksc_pair_fork": 2,
        "peaksc_tri_turn": 3, "peaksc_line_turn": 3, "peaksc_line_fork": 3,
        "peaksc_flower_turn": 5, "peaksc_massif19_turn": 8, "peaksc_massif12_turn": 7,
        "peaksc_bend60": 1, "peaksc_fork1": 1, "peaksc_pair_side": 2, "peaksc_pair_side_m": 2,
        "peaksc_pair_spur": 2, "peaksc_pair_spur_m": 2}
FOOTHILLS = ("peaks_single_s", "peaks_knoll", "peaks_twin")

root, out = sys.argv[1], sys.argv[2]


# The asset catalogues use compose_peakstyle's frame (pointy-top world(), DIRA (1,0),(0,1),(-1,1),...). Under the
# compositor's screen() that frame shows asset direction 0 straight up and 1 up-left; the game's flat-top axial shows
# (0,-1) up and (-1,0) up-left, so the game cell of asset cell (q, r) is (-r, -q) and asset direction k is game
# direction (k + 2) % 6 (HexCoord.Directions order). A rotation by one step is the same turn in both frames, so the
# rotation index (and the per-rotation readability) carries over.
def cell(c):
    return [-c[1], -c[0]]


def conv(e):
    return dict(e, cells=[cell(c) for c in e["cells"]], exits=[[cell(c), (k + 2) % 6] for c, k in e["exits"]])

peak = os.path.join(root, "MapTiles", "hextile", "peakstyle")
cat = json.load(open(os.path.join(peak, "catalogue.json")))
# a 1-hex range piece may draw its own base instead of the grass tile's (`base`, turned with the piece)
pieces = [dict(name=n, size=SIZE[n], cells=[cell(c) for c in e["cells"]],
               exits=[[cell(c), (k + 2) % 6] for c, k in e["exits"]],
               **({"base": e["base"]["name"], "baseRot": e["base"]["rot"]} if "base" in e else {}))
          for n, e in cat.items() if n in SIZE]
pieces += [dict(name=n, size=-1, cells=[cell(c) for c in cat[n]["cells"]], exits=[]) for n in FOOTHILLS]
assert len(pieces) == len(SIZE) + len(FOOTHILLS)
looks = []
tarn = json.load(open(os.path.join(peak, "tarns", "catalogue.json")))
for n, e in tarn.items():
    if "outflow" in e:
        looks.append(dict(name=n, cells=e["cells"], exits=e["exits"], outflowCell=e["outflow"]["cell"],
                          outflowEdge=e["outflow"]["edge"], readability=e["readability"], base=e["outflow"]["base"]))
for n, e in json.load(open(os.path.join(peak, "springs", "catalogue.json"))).items():
    looks.append(dict(name=n, cells=e["cells"], exits=e["exits"], outflowCell=e["spring"]["cell"],
                      outflowEdge=e["spring"]["edge"], readability=e["readability"], base=e["spring"]["base"]))
for n, e in json.load(open(os.path.join(peak, "waterfalls", "catalogue.json"))).items():
    if e.get("animated"):
        continue
    looks.append(dict(name=n, cells=e["cells"], exits=e["exits"], outflowCell=e["pool"]["cell"],
                      outflowEdge=e["pool"]["mouth"], readability=e["readability"], base=e["pool"]["base"]))
looks = [dict(lk, cells=[cell(c) for c in lk["cells"]], exits=[[cell(c), (k + 2) % 6] for c, k in lk["exits"]],
              outflowCell=cell(lk["outflowCell"]), outflowEdge=(lk["outflowEdge"] + 2) % 6) for lk in looks]
gorge = tarn["peakt_gorge1"]
# the side bases: one per set of open edges (exits plus seams onto the piece's own hexes) up to rotation; a hex with
# open edges draws the base whose edges, turned, are its own (3D_assets scripts/peak_bases.py, side_bases.json)
side_bases = [dict(base=n, edges=sorted((k + 2) % 6 for k in ks))
              for n, ks in json.load(open(os.path.join(peak, "side_bases.json"))).items()]
doc = {
    "source": "VanDooProject/3D_assets MapTiles/hextile/peakstyle (catalogue.json, tarns/, springs/, waterfalls/); "
              "built by scripts/mountain-gen-v2/build_catalogue.py",
    "pieces": pieces,
    "looks": looks,
    "sideBases": side_bases,
    "gorge": {"piece": gorge["base"], "look": "peakt_gorge1", "edges": [(k + 2) % 6 for k in gorge["gorge"]["edges"]],
              "base": gorge["gorge"]["base"], "baseRot": gorge["gorge"]["base_rot"]},
}
with open(out, "w") as f:
    f.write("{\n")
    f.write(f'  "source": {json.dumps(doc["source"])},\n')
    for key in ("pieces", "looks", "sideBases"):
        f.write(f'  "{key}": [\n')
        f.write(",\n".join("    " + json.dumps(x, separators=(", ", ": ")) for x in doc[key]))
        f.write("\n  ],\n")
    f.write(f'  "gorge": {json.dumps(doc["gorge"])}\n}}\n')
print(len(pieces), "pieces", len(looks), "looks")

# The backend reads the same data from a generated C# file (no runtime file access, nothing extra to copy
# into the Docker build); PeakCatalogueTests checks it against the JSON.
cs_out = os.path.join(os.path.dirname(out), "..", "backend", "src", "Bjarnoy.Domain", "World", "Peaks",
                      "PeakCatalogueData.g.cs")


def cells_cs(cells):
    return "[" + ", ".join(f"new({c[0]}, {c[1]})" for c in cells) + "]"


def exits_cs(exits):
    return "[" + ", ".join(f"new(new({c[0]}, {c[1]}), {k})" for c, k in exits) + "]"


lines = ["// <auto-generated>", "// Built by scripts/mountain-gen-v2/build_catalogue.py from src/shared/peak-catalogue.json.",
         "// Do not edit by hand; rebuild instead.", "// </auto-generated>", "namespace Bjarnoy.Domain.World.Peaks;", "",
         "internal static class PeakCatalogueData", "{",
         "    public static readonly PeakPieceDef[] Pieces =", "    ["]
for p in pieces:
    base = f', "{p["base"]}", {p["baseRot"]}' if "base" in p else ""
    lines.append(f'        new("{p["name"]}", {p["size"]}, {cells_cs(p["cells"])}, {exits_cs(p["exits"])}{base}),')
lines += ["    ];", "", "    public static readonly PeakLookDef[] Looks =", "    ["]
for lk in looks:
    rd = ", ".join(f'"{x}"' for x in lk["readability"])
    lines.append(f'        new("{lk["name"]}", {cells_cs(lk["cells"])}, {exits_cs(lk["exits"])}, '
                 f'new({lk["outflowCell"][0]}, {lk["outflowCell"][1]}), {lk["outflowEdge"]}, [{rd}], "{lk["base"]}"),')
lines += ["    ];", "", f'    public const string GorgePiece = "{gorge["base"]}";', "",
          f'    public static readonly int[] GorgeEdges = [{", ".join(str((k + 2) % 6) for k in gorge["gorge"]["edges"])}];', "",
          f'    public const string GorgeBase = "{gorge["gorge"]["base"]}";', "",
          f'    public const int GorgeBaseRot = {gorge["gorge"]["base_rot"]};', "}", ""]
os.makedirs(os.path.dirname(cs_out), exist_ok=True)
with open(cs_out, "w") as f:
    f.write("\n".join(lines))
print("wrote", os.path.normpath(cs_out))
