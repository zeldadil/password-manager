#!/usr/bin/env bash
# QA t_9bf1a659: run the import security probe (and optionally the PR's import spec).
# usage: bash run-probe.sh <outfile> <grep> <project...>
set -u
OUT="$(realpath -m "$1")"; shift
cd "$(dirname "$0")/repo"
GREP="$1"; shift
export E2E_API_PORT=3391 E2E_CLOCK_PORT=3392 E2E_WEB_PORT=4391
PROJ=()
for p in "$@"; do PROJ+=(--project "$p"); done
{
  echo "# $(date -u +%FT%TZ) node $(node --version) head $(git rev-parse HEAD) (origin/master $(git rev-parse origin/master) + pr297 $(git rev-parse pr297))"
  echo "# spec sha256 $(sha256sum tests/e2e/web/qa-import-security.spec.ts | cut -c1-64)"
  npx playwright test ${SPEC:-tests/e2e/web/qa-import-security.spec.ts} -g "$GREP" "${PROJ[@]}" ${EXTRA:-} --reporter=list 2>&1
  echo "# exit=$?"
} > "$OUT"
tail -5 "$OUT"
