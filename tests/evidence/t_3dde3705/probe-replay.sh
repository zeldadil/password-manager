#!/usr/bin/env bash
# t_3dde3705 — replay QA probe P1 of t_72879f5b (tests/evidence/t_72879f5b/
# qa-probe-t72879f5b.test.ts.txt) on this branch, as the probe wrote it, once
# under NODE_ENV=test (the probe's original run) and once under
# NODE_ENV=production. The probe asserts the BUG (0 event lines): on this
# branch it must still pass under test (logger deliberately off there) and
# FAIL under production (the event is now written). The probe file is copied
# in temporarily and removed afterwards; synthetic env values are per run.
set -u
OUT="${1:?absolute output path required}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
API="$ROOT/apps/services/api"
PROBE="$API/tests/qa-probe-t72879f5b.test.ts"
cp "$ROOT/tests/evidence/t_72879f5b/qa-probe-t72879f5b.test.ts.txt" "$PROBE"
: > "$OUT"
cd "$API"
echo "## NODE_ENV=test" >> "$OUT"
NODE_ENV=test npx vitest run tests/qa-probe-t72879f5b.test.ts -t P1 >> "$OUT" 2>&1; echo "exit=$?" >> "$OUT"
echo "## NODE_ENV=production" >> "$OUT"
SIGNING="synthetic-signing-$(openssl rand -hex 16)"
KEY="$(openssl rand -base64 32)"
NODE_ENV=production TRUST_PROXY=203.0.113.10 PRELOGIN_FAKE_KEY="$KEY" JWT_SECRET="$SIGNING" \
  npx vitest run tests/qa-probe-t72879f5b.test.ts -t P1 >> "$OUT" 2>&1; echo "exit=$?" >> "$OUT"
mv "$PROBE" "${TMPDIR:-/tmp}/qa-probe-t72879f5b.removed.$$"
