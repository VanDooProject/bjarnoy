#!/usr/bin/env bash
# Regenerates src/shared/mountain-gen-v2-golden.json: island inputs from worldGenerator.ts (peakIslandInput),
# placements from the Python reference (peak_rule.py). Run from the repository root after `npm ci` in src/frontend.
set -euo pipefail
tmp=$(mktemp -d)
cd src/frontend
npx tsx ../../scripts/mountain-gen-v2/dump-islands.ts --seeds 1-2 --radius 300 --compact --out "$tmp/compact.json"
npx tsx ../../scripts/mountain-gen-v2/dump-islands.ts --seeds 1-1 --radius 1000 --islands 3 --out "$tmp/default.json"
cd ../..
python3 -I -c "import json,sys; json.dump(json.load(open(sys.argv[1])) + json.load(open(sys.argv[2])), open(sys.argv[3], 'w'))" \
  "$tmp/compact.json" "$tmp/default.json" "$tmp/islands.json"
python3 -I scripts/mountain-gen-v2/peak_rule.py golden "$tmp/islands.json" src/shared/peak-catalogue.json src/shared/mountain-gen-v2-golden.json
rm -rf "$tmp"
