#!/usr/bin/env bash
# QA probe runner (t_b3c518e5). Run from apps/services/api of a master+PR#186 merge.
# Clean run (expect P1 green), then with mutant Q1 applied (expect P1 red), then restore.
set -u
EV="$(cd "$(dirname "$0")" && pwd)"
OUT="$EV/probe-output.txt"
: > "$OUT"
cp "$EV/qa-probe-lockout.test.ts.txt" tests/auth/qa-probe-lockout.test.ts
echo "== clean ==" >> "$OUT"
QA_PROBE_OUT="$OUT" npx vitest run tests/auth/qa-probe-lockout.test.ts > "$EV/probe-clean.txt" 2>&1
echo "clean rc=$?" >> "$OUT"
echo "== mutant Q1 ==" >> "$OUT"
python3 "$EV/qa-mutants-apply.py" Q1 apply
QA_PROBE_OUT="$OUT" npx vitest run tests/auth/qa-probe-lockout.test.ts > "$EV/probe-q1.txt" 2>&1
echo "Q1 rc=$?" >> "$OUT"
python3 "$EV/qa-mutants-apply.py" Q1 restore
rm tests/auth/qa-probe-lockout.test.ts
git status --porcelain >> "$OUT"
echo "status-porcelain-end" >> "$OUT"
cat "$OUT"
