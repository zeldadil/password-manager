#!/usr/bin/env bash
# t_f1a078ba — baseline: run the C §12 integration suite against master's
# register-body.ts + register.ts (pre-C §12 behaviour), then restore.
# Usage: bash tests/evidence/t_f1a078ba/baseline-master.sh <absolute-output-file>
set -u
OUT="${1:?absolute output path required}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT/apps/services/api" || exit 2
BK="${TMPDIR:-/tmp}/c12-baseline-$$"
mkdir -p "$BK"
cp src/auth/register-body.ts src/auth/register.ts "$BK/"
git show origin/master:apps/services/api/src/auth/register-body.ts > src/auth/register-body.ts
git show origin/master:apps/services/api/src/auth/register.ts > src/auth/register.ts
npx vitest run tests/auth/identifier-hygiene.test.ts > "$OUT" 2>&1
cp "$BK/register-body.ts" "$BK/register.ts" src/auth/
git diff --quiet HEAD -- src/auth/register-body.ts src/auth/register.ts \
  && echo "restore check: src matches HEAD" >> "$OUT" \
  || echo "restore check: src differs from HEAD (expected only before commit)" >> "$OUT"
