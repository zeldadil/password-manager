#!/usr/bin/env bash
# QA probe runner t_453ff67f. Usage: bash qa453-probe.sh <repo> <outdir> <relpath-under-apps/web/src>
set -uo pipefail
REPO="$1"; OUT="$2"; REL="${3:-adr013QaProbe.tmp.ts}"
D="$(cd "$(dirname "$0")" && pwd)"
P="$REPO/apps/web/src/$REL"
mkdir -p "$(dirname "$P")" "$OUT"
cp "$D/qa453-probe.ts" "$P"
cd "$REPO/apps/web"
npx eslint --no-warn-ignored -f json "src/$REL" > "$OUT/eslint.json" 2> "$OUT/eslint.err"
echo "eslint exit=$?" > "$OUT/exit.txt"
npx eslint "src/$REL" > "$OUT/eslint.txt" 2>&1
echo "eslint-stylish exit=$?" >> "$OUT/exit.txt"
rm -f "$P"
cd "$REPO"; git status --porcelain > "$OUT/status.txt"
python3 "$D/qa453-grade.py" "$D/qa453-probe.ts" "$OUT/eslint.json" > "$OUT/grade.txt"
cat "$OUT/exit.txt" "$OUT/grade.txt"; echo "porcelain-lines=$(wc -l < "$OUT/status.txt")"
