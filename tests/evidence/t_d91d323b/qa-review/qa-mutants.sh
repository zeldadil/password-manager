#!/usr/bin/env bash
# Mutation check of deploy/smoke/compose-smoke.sh (the CI verifier) — t_d91d323b QA.
# Each mutant: fresh clone of qa-merge, one edit (asserted applied), run the smoke, record result.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/r249a
LAN=$(ip -4 route get 1.1.1.1 | awk '{print $7}')
export PM_SMOKE_PORT=28443
run() { # id file perl-expr desc
  id=$1; f=$2; expr=$3; desc=$4
  d=$R/mut2-$id
  git clone -q --no-hardlinks -b qa-merge "$R/repo" "$d"
  if [ "$f" != "-" ]; then
    before=$(sha256sum "$d/$f" | cut -d' ' -f1)
    perl -0pi -e "$expr" "$d/$f"
    after=$(sha256sum "$d/$f" | cut -d' ' -f1)
    if [ "$before" = "$after" ]; then echo "[$id] EDIT DID NOT APPLY — skipped"; return; fi
    git -C "$d" diff --stat | tail -1
  fi
  ( cd "$d" && PM_SMOKE_PROJECT="qam$(echo $id | tr A-Z a-z)" bash deploy/smoke/compose-smoke.sh "$LAN" ) > "$R/mut-$id.txt" 2>&1
  rc=$?
  nf=$(grep -c '^FAIL' "$R/mut-$id.txt")
  np=$(grep -c '^PASS' "$R/mut-$id.txt")
  echo "[$id] $desc → rc=$rc PASS=$np FAIL=$nf"
  grep '^FAIL' "$R/mut-$id.txt" | cut -c1-160 | sed "s/$LAN/LAN-HOST/g"
}
run C0 - - "control (no edit)"
run M1 deploy/web/csp-snippet.ts 's/"\$\{policy\}"/"\${policy}; upgrade-insecure-requests"/' "generated CSP drifts from csp.ts"
run M2 compose.yaml 's/    # No `ports:` on purpose[^\n]*\n/    ports:\n      - "13000:3000"\n/' "api port published"
run M3 deploy/web/Caddyfile 's/\t\t-Server\n//' "Server header not removed"
run M4 compose.yaml 's/JWT_SECRET: \$\{JWT_SECRET:-\}/JWT_SECRET: \${JWT_SECRET:-<M4-FALLBACK-LITERAL>}/' "JWT_SECRET fallback default (fail-fast defeated)"
run M5 apps/services/api/Dockerfile 's/node --import tsx src\/migrate.ts && exec //' "migrations not run at startup"
run M6 deploy/web/tls-internal.caddy 's/tls internal/tls internal\nheader >Strict-Transport-Security "max-age=31536000"/' "HSTS sent in tls internal mode"
run M7 deploy/web/Caddyfile 's/\@api path \/auth\/\* \/api\/v1\/\* \/health/\@api path \/auth\/* \/api\/v1\/* \/health \/openapi.json/' "openapi.json proxied"
