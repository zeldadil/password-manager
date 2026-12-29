#!/usr/bin/env bash
# QA t_2d3834a5: run the suites on (origin/master + PR #185 head) merged tree.
set -u
cd "$(dirname "$0")/rv"
OUT="$(dirname "$0")/out"
mkdir -p "$OUT"
hdr() {
  echo "# node $(node --version) pnpm $(pnpm --version)"
  echo "# tree $(git rev-parse HEAD) = merge of origin/master $(git rev-parse origin/master) + pr185 $(git rev-parse pr185)"
  echo "# date $(date -u +%FT%TZ)"
}
run() {
  name="$1"; shift
  hdr > "$OUT/$name.txt"
  echo "# cmd: $*" >> "$OUT/$name.txt"
  "$@" >> "$OUT/$name.txt" 2>&1
  rc=$?
  echo "# exit $rc" >> "$OUT/$name.txt"
  echo "$name exit $rc"
}
run 01-web-unit pnpm --filter ./apps/web run test:unit
run 02-integration-web pnpm run test:integration:web
run 03-typecheck pnpm typecheck
run 04-lint pnpm lint
run 05-build pnpm --filter ./apps/web run build
run 06-a11y pnpm --filter ./apps/web run test:a11y
run 07-crypto-unit pnpm --filter ./packages/crypto run test:unit
