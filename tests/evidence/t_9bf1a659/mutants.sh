#!/usr/bin/env bash
# QA t_9bf1a659: mutants against PR #297 — each graded by the PR's own unit files AND the QA probe.
set -u
W="$(cd "$(dirname "$0")" && pwd)"
R="$W/repo"
OUT="$W/ev/mutants.txt"
cd "$R"
git checkout -q -- apps/web/src
echo "# mutants $(date -u +%FT%TZ) HEAD $(git rev-parse HEAD) probe sha256 $(sha256sum tests/e2e/web/qa-import-security.spec.ts | cut -c1-64)" > "$OUT"
run_one() {
  local id="$1" grep="$2"
  git checkout -q -- apps/web/src
  if ! node "$W/mutate.mjs" "$R" "$id" >> "$OUT"; then echo "$id INVALID (anchor) — skipped" >> "$OUT"; return; fi
  local unit
  unit=$(cd apps/web && npx vitest run src/import src/pages/ImportPage.test.tsx src/api/resources.test.ts 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E '^\s+Tests ' | tail -1)
  echo "$id unit: ${unit:-<no Tests line: build/transform error?>}" >> "$OUT"
  if [ "$grep" != "-" ]; then
    QA_Q1_N=20 bash "$W/run-probe.sh" "$W/ev/mut-$id.txt" "$grep" web-chromium > /dev/null 2>&1
    local res
    res=$(sed 's/\x1b\[[0-9;]*m//g' "$W/ev/mut-$id.txt" | grep -E '^\s+[0-9]+ (passed|failed)' | tr -s ' ' | tr '\n' ' ')
    local why
    why=$(sed 's/\x1b\[[0-9;]*m//g' "$W/ev/mut-$id.txt" | grep -m1 -E 'Error:|Expected' | tr -s ' ')
    echo "$id probe[$grep]: ${res:-<no result line>} | first error: ${why:-none}" >> "$OUT"
  fi
  git checkout -q -- apps/web/src
}
run_one M1_notes_in_description Q1
run_one M2_extra_wins_over_v_password -
run_one M3_concurrency_8 Q3
run_one M4_retry_new_ids Q3
run_one M5_never_stop Q4
run_one M6_console_leak Q1
run_one M7_session_storage_leak Q1
run_one M8_preview_shows_password Q1
run_one M9_no_409_recovery Q3
run_one M10_utf8_not_fatal Q2
run_one M11_notes_as_metadata_field Q1
echo "# clean tree after restore: [$(git status --porcelain -- apps/web/src)]" >> "$OUT"
cat "$OUT"
