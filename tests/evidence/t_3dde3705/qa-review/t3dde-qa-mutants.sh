#!/usr/bin/env bash
# QA independent mutants for t_3dde3705 (PR #276), complementing the
# implementer's M0-M9. Usage: bash qa-mutants.sh <repo-root> <abs-output>
set -u
ROOT="$1"; OUT="$2"
API="$ROOT/apps/services/api"
S=/home/sap/.hermes/profiles/qa/cache/scratch
BACKUP="$S/t3dde-qa-src-backup-$$"
cp -r "$API/src" "$BACKUP"
SUITES="tests/production-logging.test.ts tests/auth/prelogin-trust-proxy.test.ts"
LOG="$S/t3dde-qa-mut-last.txt"

restore() { cp -r "$BACKUP/." "$API/src/"; }

run() {
  local name="$1" file="$2" expr="$3"
  restore
  sed -i "$expr" "$API/src/$file"
  if cmp -s "$BACKUP/$file" "$API/src/$file"; then
    echo "$name: SED DID NOT APPLY ($file)" | tee -a "$OUT"; return
  fi
  if (cd "$API" && npx vitest run $SUITES > "$LOG" 2>&1); then
    echo "$name: SURVIVED" | tee -a "$OUT"
  else
    local clean failing to
    clean=$(sed -E 's/\x1b\[[0-9;]*m//g' "$LOG")
    failing=$(printf '%s\n' "$clean" | grep -E '^ +× ' | sed -E 's/^ +× //; s/ [0-9]+ms$//' | sort -u | tr '\n' '|')
    to=$(printf '%s\n' "$clean" | grep -c 'timed out' || true)
    echo "$name: KILLED timedOut=$to failing=[$failing]" | tee -a "$OUT"
  fi
}

: > "$OUT"
echo "# QA mutants t_3dde3705 — $(date -u +%FT%TZ) — HEAD $(git -C "$ROOT" rev-parse HEAD)" | tee -a "$OUT"
restore
if (cd "$API" && npx vitest run $SUITES > "$LOG" 2>&1); then echo "CONTROL: PASS" | tee -a "$OUT"; else echo "CONTROL: FAIL" | tee -a "$OUT"; exit 1; fi

run QM1-iv-event-carries-secretIv routes/resources.ts "s/{ securityEvent: 'resource_secret_iv_reuse', ...ctx }/{ securityEvent: 'resource_secret_iv_reuse', ...ctx, iv: (request.body as { secretIv?: string }).secretIv }/"
run QM2-iv-event-carries-auth-header routes/resources.ts "s/{ securityEvent: 'resource_secret_iv_reuse', ...ctx }/{ securityEvent: 'resource_secret_iv_reuse', ...ctx, a: request.headers.authorization }/"
run QM3-iv-event-carries-ciphertext-hex routes/resources.ts "s/{ securityEvent: 'resource_secret_iv_reuse', ...ctx }/{ securityEvent: 'resource_secret_iv_reuse', ...ctx, c: Buffer.from(String((request.body as { secretCiphertext?: string }).secretCiphertext), 'base64').toString('hex') }/"
run QM4-drop-redact-req.headers.authorization logger.ts "/^  'req.headers.authorization',$/d"
run QM5-drop-redact-req.headers.cookie logger.ts "/^  'req.headers.cookie',$/d"
run QM6-drop-redact-req.body logger.ts "/^  'req.body',$/d"
run QM7-drop-redact-headers.authorization logger.ts "/^  'headers.authorization',$/d"
run QM8-drop-redact-headers.cookie logger.ts "/^  'headers.cookie',$/d"
run QM9-drop-redact-body logger.ts "/^  'body',$/d"
run QM10-drop-redact-request.paths logger.ts "/^  'request\./d"
run QM11-drop-redact-set-cookie logger.ts "/set-cookie/d"
run QM12-5xx-boundary-gt500 middleware/error-handler.ts "s/if (statusCode >= 500) log.error/if (statusCode > 500) log.error/"
run QM13-4xx-at-error middleware/error-handler.ts "s/if (statusCode >= 500) log.error/if (statusCode >= 400) log.error/"
run QM14-old-statusCode-source middleware/error-handler.ts "s/const statusCode = envelope.header.code;/const statusCode = (error.statusCode ?? 0) as number;/"
run QM15-add-raw-url-field middleware/error-handler.ts "s/const fields = { statusCode, method: request.method, route: request.routeOptions?.url };/const fields = { statusCode, method: request.method, route: request.routeOptions?.url, url: request.url };/"
run QM16-no-explicit-stream logger.ts "/^    stream: process.stdout,$/d"
run QM17-test-env-logs logger.ts "s/  if (nodeEnv === 'test') return false;/  if (nodeEnv === 'qa-never') return false;/"
run QM18-drop-method-field middleware/error-handler.ts "s/const fields = { statusCode, method: request.method, route/const fields = { statusCode, route/"

restore
if diff -r "$BACKUP" "$API/src" > /dev/null; then echo "src restored: identical" | tee -a "$OUT"; else echo "src NOT identical" | tee -a "$OUT"; fi
git -C "$ROOT" status --porcelain | tee -a "$OUT"
