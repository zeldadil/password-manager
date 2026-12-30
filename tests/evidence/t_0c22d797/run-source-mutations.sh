#!/usr/bin/env bash
# QA-002d (t_0c22d797) — source-level mutation runner.
#
# Applies one deliberate defect at a time to the REAL app source, runs the two
# QA-002d specs against the production build, records the outcome, restores the
# file. Each mutation must turn the expected spec red; the unmutated control must
# be green. Usage (repo root):
#   bash tests/evidence/t_0c22d797/run-source-mutations.sh <out-dir> [playwright project ...]
# Default projects: web-chromium web-firefox (WebKit does not launch on the QA host;
# it runs on CI).
set -uo pipefail
cd "$(dirname "$0")/../../.."
out="${1:?usage: $0 <out-dir> [project ...]}"
shift
projects=("$@")
[ ${#projects[@]} -eq 0 ] && projects=(web-chromium web-firefox)
mkdir -p "$out"
proj_args=()
for p in "${projects[@]}"; do proj_args+=("--project=$p"); done

theme=apps/web/src/theme.css
layout=apps/web/src/components/layout/layout.css
vaultcss=apps/web/src/pages/VaultPage.css
axets=tests/e2e/web/support/axe.ts

restore() { git checkout -- "$theme" "$layout" "$vaultcss" "$axets"; }
trap restore EXIT

run_case() {
  local name="$1"
  local log="$out/$name.txt"
  echo "== $name" | tee -a "$out/summary.txt"
  git diff --stat -- apps/web/src tests/e2e/web/support >> "$out/summary.txt"
  git diff -- apps/web/src tests/e2e/web/support > "$out/$name.diff"
  npx playwright test tests/e2e/web/a11y-axe.spec.ts tests/e2e/web/visual.spec.ts "${proj_args[@]}" --reporter=line > "$log" 2>&1
  local rc=$?
  echo "exit=$rc" | tee -a "$out/summary.txt"
  grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped)' "$log" | sed 's/^ */  /' | tee -a "$out/summary.txt"
  grep -E '^\s+\[web-[a-z]+\] ›' "$log" | sed 's/^ */  FAILED /' | sort -u | tee -a "$out/summary.txt"
  # Rule ids / snapshot names named by the failures (first 40 distinct lines).
  grep -oE "axe (violations|incomplete) on [^:]*|Snapshot: [a-z0-9-]+\.png|\[(serious|critical|moderate|minor)\] [a-z0-9-]+: [^ ]+|known violation [^ ]+ \(t_[0-9a-f]+\) no longer reported|did not fail [a-z-]+" "$log" | sort | uniq -c | sort -rn | head -40 | sed 's/^/  /' | tee -a "$out/summary.txt"
  restore
}

: > "$out/summary.txt"
echo "head: $(git rev-parse HEAD)  projects: ${projects[*]}" | tee -a "$out/summary.txt"

# Control: unmutated source — both specs must pass.
run_case control

# MS1 — contrast: muted text token (dark theme) lowered to #4d545c on #0d1117 (~2.5:1).
sed -i 's/--muted-foreground: #7d8590;/--muted-foreground: #4d545c;/' "$theme"
run_case ms1-contrast-muted-token

# MS2 — target size: header Lock / Account buttons shrunk to 14 px wide, 9 px text,
# no padding, packed with no gap: < 24 px and the neighbour is closer than 12 px from
# the centre, so the WCAG 2.5.8 spacing exception cannot apply. (A first version
# kept the buttons ~25 px wide with a 2 px gap: axe rightly passed it via the
# spacing exception — CI run 52781919320.) The size goes in a rule appended at the
# end: the original block's `font: inherit` would reset a font-size written above it.
sed -i '/^\.app-header__actions {/,/^}/ s/^  gap: 8px;$/  gap: 0;/; s/^  padding: 6px 12px;$/  padding: 0;/' "$layout"
printf '\n.app-header__lock,\n.app-header__user-toggle {\n  font-size: 9px;\n  line-height: 9px;\n  width: 14px;\n  min-width: 0;\n  overflow: hidden;\n}\n' >> "$layout"
run_case ms2-target-size-header

# MS3 — layout only: vault page spacing changed, no colour or target-size impact.
# Must fail the visual spec and leave the a11y spec green.
printf '\n.vault-page { padding-top: 24px; }\n' >> "$vaultcss"
run_case ms3-layout-only

# MS4 — pin discipline: the WebKit known-violation entry is re-targeted at the
# current engine, where the toggle does NOT violate. The spec must fail with
# "known violation … no longer reported" (a fixed defect cannot stay pinned).
sed -i "s/engine: 'web-webkit',/engine: '${projects[0]}',/" "$axets"
run_case ms4-stale-known-violation-pin

echo "done" | tee -a "$out/summary.txt"
