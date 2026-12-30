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

restore() { git checkout -- "$theme" "$layout" "$vaultcss"; }
trap restore EXIT

run_case() {
  local name="$1"
  local log="$out/$name.txt"
  echo "== $name" | tee -a "$out/summary.txt"
  git diff --stat -- apps/web/src >> "$out/summary.txt"
  git diff -- apps/web/src > "$out/$name.diff"
  npx playwright test tests/e2e/web/a11y-axe.spec.ts tests/e2e/web/visual.spec.ts "${proj_args[@]}" --reporter=line > "$log" 2>&1
  local rc=$?
  echo "exit=$rc" | tee -a "$out/summary.txt"
  grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped)' "$log" | sed 's/^ */  /' | tee -a "$out/summary.txt"
  grep -E '^\s+\[web-[a-z]+\] ›' "$log" | sed 's/^ */  FAILED /' | sort -u | tee -a "$out/summary.txt"
  # Rule ids / snapshot names named by the failures (first 40 distinct lines).
  grep -oE "axe violations on [^\n]*|Snapshot: [a-z0-9-]+\.png|\[(serious|critical|moderate|minor)\] [a-z0-9-]+" "$log" | sort | uniq -c | sort -rn | head -40 | sed 's/^/  /' | tee -a "$out/summary.txt"
  restore
}

: > "$out/summary.txt"
echo "head: $(git rev-parse HEAD)  projects: ${projects[*]}" | tee -a "$out/summary.txt"

# Control: unmutated source — both specs must pass.
run_case control

# MS1 — contrast: muted text token (dark theme) lowered to #4d545c on #0d1117 (~2.4:1).
sed -i 's/--muted-foreground: #7d8590;/--muted-foreground: #4d545c;/' "$theme"
run_case ms1-contrast-muted-token

# MS2 — target size: header Lock / Account buttons shrunk (no padding, 9px text)
# and packed 2px apart, so they are < 24px with no spacing exception.
sed -i '/^\.app-header__actions {/,/^}/ s/^  gap: 8px;$/  gap: 2px;/; s/^  padding: 6px 12px;$/  padding: 0 2px;\n  font-size: 9px;\n  line-height: 9px;/' "$layout"
run_case ms2-target-size-header

# MS3 — layout only: vault page spacing changed, no colour or target-size impact.
# Must fail the visual spec and leave the a11y spec green.
printf '\n.vault-page { padding-top: 24px; }\n' >> "$vaultcss"
run_case ms3-layout-only

echo "done" | tee -a "$out/summary.txt"
