#!/usr/bin/env bash
# t_3dde3705 — negative controls for tests/production-logging.test.ts (and the
# updated prelogin-trust-proxy default-logger cases).
#
# Each mutant edits apps/services/api/src with one sed, runs the two suites,
# and records KILLED (the suites fail) or SURVIVED. src is restored from a
# unique backup after every mutant, and diffed against it at the end.
#
# Usage: bash tests/evidence/t_3dde3705/mutants.sh /ABSOLUTE/path/to/output.txt
set -u
OUT="${1:?absolute output path required}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
API="$ROOT/apps/services/api"
BACKUP="${TMPDIR:-/tmp}/t3dde3705-src-$$"
cp -r "$API/src" "$BACKUP"

SUITES="tests/production-logging.test.ts tests/auth/prelogin-trust-proxy.test.ts"

restore() {
  cp "$BACKUP/server.ts" "$API/src/server.ts"
  cp "$BACKUP/logger.ts" "$API/src/logger.ts"
  cp "$BACKUP/middleware/error-handler.ts" "$API/src/middleware/error-handler.ts"
  cp "$BACKUP/routes/resources.ts" "$API/src/routes/resources.ts"
}

run() {
  local name="$1" file="$2" expr="$3"
  restore
  sed -i "$expr" "$API/src/$file"
  if cmp -s "$BACKUP/$file" "$API/src/$file"; then
    echo "$name: SED DID NOT APPLY ($file)" | tee -a "$OUT"
    return
  fi
  if (cd "$API" && npx vitest run $SUITES > "${TMPDIR:-/tmp}/t3dde3705-mut.log" 2>&1); then
    echo "$name: SURVIVED" | tee -a "$OUT"
  else
    local failed
    failed=$(grep -cE '^ +(FAIL|×)' "${TMPDIR:-/tmp}/t3dde3705-mut.log")
    echo "$name: KILLED ($failed failing test lines)" | tee -a "$OUT"
  fi
}

: > "$OUT"
echo "# t_3dde3705 mutants — $(date -u +%FT%TZ) — HEAD $(git -C "$ROOT" rev-parse --short HEAD)" | tee -a "$OUT"

# Control: unmodified tree passes.
restore
if (cd "$API" && npx vitest run $SUITES > "${TMPDIR:-/tmp}/t3dde3705-mut.log" 2>&1); then
  echo "CONTROL (no mutation): PASS" | tee -a "$OUT"
else
  echo "CONTROL (no mutation): FAIL — aborting" | tee -a "$OUT"; restore; exit 1
fi

# M0 — master behaviour: logger off outside development.
run M0-master-logger-off server.ts \
  "s/const logger = resolveLogger(opts?.logger);/const logger = opts?.logger ?? config.nodeEnv === 'development';/"
# M1 — production level info (request lines with URL/client address come back).
run M1-level-info logger.ts "s/export const PRODUCTION_LOG_LEVEL = 'warn';/export const PRODUCTION_LOG_LEVEL = 'info';/"
# M2 — production level error (warn-level security events dropped).
run M2-level-error logger.ts "s/export const PRODUCTION_LOG_LEVEL = 'warn';/export const PRODUCTION_LOG_LEVEL = 'error';/"
# M3 — no redaction paths.
run M3-no-redact logger.ts "s/    redact: { paths: \[...LOG_REDACT_PATHS\], censor: LOG_REDACTED },//"
# M4 — production logger off for anything but 'production' (staging etc. silent).
run M4-only-exact-production logger.ts "s/  if (nodeEnv === 'test') return false;/  if (nodeEnv !== 'production') return false;/"
# M5 — 5xx logged at warn instead of error.
run M5-5xx-at-warn middleware/error-handler.ts "s/if (statusCode >= 500) log.error(fields, safeMessage);/if (statusCode >= 500) log.warn(fields, safeMessage);/"
# M6 — raw URL instead of the route pattern (ids and query strings logged).
run M6-raw-url middleware/error-handler.ts "s/route: request.routeOptions?.url/route: request.url/"
# M7 — IV-reuse event at info.
run M7-iv-event-info routes/resources.ts "s/  request.log.warn(\$/  request.log.info(/"
# M8 — IV-reuse event not logged at all.
run M8-iv-event-dropped routes/resources.ts "s/securityEvent: 'resource_secret_iv_reuse', ...ctx/ignored: true/"
# M9 — error handler logs the raw (unredacted) message.
run M9-raw-message middleware/error-handler.ts "s/const safeMessage = redactSecrets(error.message);/const safeMessage = String(error.message);/"

restore
if diff -r "$BACKUP" "$API/src" > /dev/null; then
  echo "src restored: identical to backup" | tee -a "$OUT"
else
  echo "src NOT identical to backup" | tee -a "$OUT"
fi
