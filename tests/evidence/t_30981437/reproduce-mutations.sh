#!/usr/bin/env bash
# Local mutation runs for t_30981437 (non-vacuity of the key assertion of each journey).
# Run from the repo root on branch qa/t_30981437-e2e-create-edit (clean tree).
set -u
SPEC=tests/e2e/web/resource-form.spec.ts
OUT=${1:-../mutations.txt}
: > "$OUT"
run_mutant() {
  local label="$1" line="$2" from="$3" to="$4"
  git checkout -q -- "$SPEC"
  sed -i "${line}s|${from}|${to}|" "$SPEC"
  echo "=== $label (line $line) ===" >> "$OUT"
  git diff -U0 -- "$SPEC" | grep '^[-+] ' >> "$OUT"
  pnpm exec playwright test --project=web-chromium "$SPEC" --reporter=line 2>&1 \
    | grep -v WebServer | grep -E '✓|✘|passed|failed|Error:|Expected|Received' | head -20 >> "$OUT"
  echo "exit=${PIPESTATUS[0]}" >> "$OUT"
}
run_mutant "M1 create read-back inverted" 144 "expect(stored.plaintext).toBe(created.pw);" "expect(stored.plaintext).not.toBe(created.pw);"
run_mutant "M2 empty-password field message inverted" 260 "await expect(pwField).toHaveAccessibleDescription(" "await expect(pwField).not.toHaveAccessibleDescription("
run_mutant "M3 generator Reveal inverted" 343 "await expect(secret).toHaveText(generated);" "await expect(secret).not.toHaveText(generated);"
git checkout -q -- "$SPEC"
echo "=== baseline (unmutated) ===" >> "$OUT"
pnpm exec playwright test --project=web-chromium "$SPEC" --reporter=line 2>&1 | grep -v WebServer | grep -E 'passed|failed' >> "$OUT"
echo "exit=${PIPESTATUS[0]}" >> "$OUT"
