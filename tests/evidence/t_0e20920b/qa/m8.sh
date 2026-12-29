#!/bin/bash
# M8 re-run (isolated) + clean re-run, to separate timeout flake from mutation effect
set -u
W=/home/sap/.hermes/kanban/workspaces/t_0e20920b
export PATH="$W/shim:$PATH"
export TMPDIR=/home/sap/.hermes/profiles/qa/cache/scratch
R="$W/repo"; A="$R/apps/services/api"; OUT="$W/ev/mutation-m8-rerun.txt"
: > "$OUT"
echo "M8 rerun: register.ts verifierHash filler zeroed" >> "$OUT"
sed -i 's/verifierHash: randomBytes(32),/verifierHash: Buffer.alloc(32),/' "$A/src/auth/register.ts"
git -C "$R" diff --stat >> "$OUT"
( cd "$A" && npx vitest run 2>&1 ) > "$W/ev/m8-full.txt"; echo "  vitest rc=$? :: $(grep -E '^ +Tests ' "$W/ev/m8-full.txt" | tr -s ' ')" >> "$OUT"
grep -E 'timed out|^ FAIL' "$W/ev/m8-full.txt" | head -6 >> "$OUT"
git -C "$R" checkout -q -- apps/services/api
echo "clean rerun (no mutation)" >> "$OUT"
( cd "$A" && npx vitest run 2>&1 ) > "$W/ev/clean-full-2.txt"; echo "  vitest rc=$? :: $(grep -E '^ +Tests ' "$W/ev/clean-full-2.txt" | tr -s ' ')" >> "$OUT"
echo "porcelain:" >> "$OUT"; git -C "$R" status --porcelain >> "$OUT"
cat "$OUT"
