#!/usr/bin/env bash
# t_8a10e1af — mutants against the real repository files. Usage: bash mutants.sh <repo> <abs-out-file>
# Each mutant edits root package.json and/or the checker, runs the checks, then restores.
set -u
REPO=$1; OUT=$2
cd "$REPO" || exit 2
BK="${TMPDIR:-/tmp}/allowlist-mutants-$$"
mkdir -p "$BK"
cp package.json "$BK/package.json"
cp scripts/qa/install-script-allowlist.mjs "$BK/check.mjs"
git show origin/master:package.json > "$BK/base-package.json"
restore() { cp "$BK/package.json" package.json; cp "$BK/check.mjs" scripts/qa/install-script-allowlist.mjs; }
run() { # label, command...
  local label=$1; shift
  echo "--- $label"
  "$@" > "$BK/run.txt" 2>&1; local code=$?
  grep -E '^(FAIL|PASS frozen|PASS review|::error)|passed, ' "$BK/run.txt" | head -12
  echo "exit=$code"
}
: > "$OUT"
{
  echo "# mutants $(date -u +%FT%TZ)"
  echo "## M0 control (unmodified)"
  run "frozen+installed" node scripts/qa/install-script-allowlist.mjs --installed
  run "pr-review vs origin/master, mark in body" env PR_LABELS='[]' PR_BODY='ADR-013 §5 review' node scripts/qa/install-script-allowlist.mjs --pr-review="$BK/base-package.json"
  run "pr-review vs origin/master, no mark" env PR_LABELS='[]' PR_BODY='' node scripts/qa/install-script-allowlist.mjs --pr-review="$BK/base-package.json"
  run "pr-review vs itself (unchanged list)" env PR_LABELS='[]' PR_BODY='' node scripts/qa/install-script-allowlist.mjs --pr-review="$BK/package.json"

  echo "## M1 package.json list grows (+core-js) — expect frozen exit 1, selftest F0 FAIL"
  sed -i 's/"esbuild"$/"esbuild",\n      "core-js"/' package.json
  grep -A6 '"pnpm"' package.json
  run "frozen" node scripts/qa/install-script-allowlist.mjs
  run "selftest --no-pnpm" node scripts/qa/install-script-allowlist.selftest.mjs --no-pnpm
  restore

  echo "## M2 pnpm field removed — expect frozen exit 1, selftest F0 + P1 FAIL (hooks of pm-hook-probe run)"
  sed -i '/"pnpm": {/,/^  },/d' package.json
  grep -c onlyBuiltDependencies package.json
  run "frozen" node scripts/qa/install-script-allowlist.mjs
  run "selftest (real pnpm)" node scripts/qa/install-script-allowlist.selftest.mjs
  restore

  echo "## M3 list AND frozen constant both grow (+core-js) — frozen passes; pr-review must fail without mark"
  sed -i 's/"esbuild"$/"esbuild",\n      "core-js"/' package.json
  sed -i "s/\['argon2', 'better-sqlite3', 'esbuild'\]/['argon2', 'better-sqlite3', 'core-js', 'esbuild']/" scripts/qa/install-script-allowlist.mjs
  grep -n "ALLOWED_BUILDS = " scripts/qa/install-script-allowlist.mjs
  run "frozen" node scripts/qa/install-script-allowlist.mjs
  cp package.json "$BK/head-grown.json"
  cp "$BK/package.json" "$BK/base-current.json"
  run "pr-review base=this branch, no label/mention" env PR_LABELS='["dependencies"]' PR_BODY='Closes t_x' node scripts/qa/install-script-allowlist.mjs --pr-review="$BK/base-current.json"
  run "pr-review base=this branch, label set" env PR_LABELS='["ADR-013 §5 review"]' PR_BODY='' node scripts/qa/install-script-allowlist.mjs --pr-review="$BK/base-current.json"
  restore

  echo "## M4 CLI drops \$PR_BODY (PR_BODY || '' -> '') — expect selftest R6d FAIL"
  sed -i "s/process.env.PR_BODY || ''/''/" scripts/qa/install-script-allowlist.mjs
  grep -n "checkReview(listOf" scripts/qa/install-script-allowlist.mjs
  run "selftest --no-pnpm" node scripts/qa/install-script-allowlist.selftest.mjs --no-pnpm
  restore

  echo "## M5 CLI drops \$PR_LABELS (labels -> []) — expect selftest R6e FAIL"
  sed -i "s/Array.isArray(labels) ? labels : \[\]/[]/" scripts/qa/install-script-allowlist.mjs
  grep -n "checkReview(listOf" scripts/qa/install-script-allowlist.mjs
  run "selftest --no-pnpm" node scripts/qa/install-script-allowlist.selftest.mjs --no-pnpm
  restore

  echo "## restore check"
  if cmp -s package.json "$BK/package.json" && cmp -s scripts/qa/install-script-allowlist.mjs "$BK/check.mjs"; then echo "restored OK"; else echo "RESTORE MISMATCH"; fi
} >> "$OUT" 2>&1
