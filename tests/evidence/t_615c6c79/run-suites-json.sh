#!/bin/bash
# t_615c6c79 — re-run the vitest suites that own the checklist's covered/partial rows, with the JSON
# reporter, on the current clone. Usage: bash run-suites-json.sh <out dir>   (run from the repo root)
set -u
REPO="$(git rev-parse --show-toplevel)"
OUT="$1"; mkdir -p "$OUT"
echo "node $(node --version)  head $(git -C "$REPO" rev-parse HEAD)" > "$OUT/00-head.txt"
(cd "$REPO/packages/crypto" && npx vitest run --reporter=json --outputFile="$OUT/crypto.json") > "$OUT/crypto.log" 2>&1
echo "crypto rc=$?" >> "$OUT/00-head.txt"
(cd "$REPO/apps/services/api" && npx vitest run --reporter=json --outputFile="$OUT/api.json") > "$OUT/api.log" 2>&1
echo "api rc=$?" >> "$OUT/00-head.txt"
(cd "$REPO/apps/web" && npx vitest run --reporter=json --outputFile="$OUT/web.json") > "$OUT/web.log" 2>&1
echo "web rc=$?" >> "$OUT/00-head.txt"
(cd "$REPO" && npx vitest run --config tests/integration/web/vitest.config.ts --reporter=json --outputFile="$OUT/integration-web.json") > "$OUT/integration-web.log" 2>&1
echo "integration-web rc=$?" >> "$OUT/00-head.txt"
cat "$OUT/00-head.txt"
