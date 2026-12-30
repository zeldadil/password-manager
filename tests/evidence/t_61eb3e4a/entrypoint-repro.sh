#!/usr/bin/env bash
# t_61eb3e4a round 2 — qa r1 D1 repro: boot the REAL entry point
# (`tsx src/index.ts`, no logger option) in production and count the lines
# that mention TRUST_PROXY. Synthetic key only (random, never written).
#
# Usage: bash tests/evidence/t_61eb3e4a/entrypoint-repro.sh <absolute-output-file>
set -u
OUT="${1:?absolute output path required}"
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
API="$REPO/apps/services/api"
DIR="$(mktemp -d "${TMPDIR:-/tmp}/t61eb3e4a-main-XXXX")"
KEY="$(openssl rand -base64 32)"

: > "$OUT"
boot() {
  local label="$1"; shift
  local log="$DIR/$label.log"
  (cd "$API" && env "$@" NODE_ENV=production PORT=0 HOST=127.0.0.1 DATABASE_URL="$DIR/$label.db" \
    PRELOGIN_FAKE_KEY="$KEY" timeout 8 npx tsx src/index.ts > "$log" 2>&1)
  local code=$?
  {
    echo "== $label (exit $code; 124 = still running at timeout, i.e. started)"
    sed -E 's#http://127\.0\.0\.1:[0-9]+#http://127.0.0.1:<port>#' "$log"
    echo "-- lines containing TRUST_PROXY: $(grep -c TRUST_PROXY "$log")"
  } | tee -a "$OUT"
}

boot unset -u TRUST_PROXY
boot empty TRUST_PROXY=
boot listed TRUST_PROXY=203.0.113.10
boot refused-true TRUST_PROXY=true
