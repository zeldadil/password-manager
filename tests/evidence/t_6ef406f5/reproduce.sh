#!/usr/bin/env bash
# t_6ef406f5 — reproduce the theme.test.ts "first match only" gap and the hardened test.
# Run from the repo root on Node 22 after `pnpm install --frozen-lockfile`.
# Usage: bash tests/evidence/t_6ef406f5/reproduce.sh <base-ref>   (default origin/master)
set -euo pipefail
base="${1:-origin/master}"
out="tests/evidence/t_6ef406f5"
export NO_COLOR=1 FORCE_COLOR=0

echo "== 1. every rgb/hsl call in layout.css on ${base}"
git show "${base}:apps/web/src/components/layout/layout.css" | grep -noE "\b(rgba?|hsla?)\([^)]*\)" || true

echo "== 2. OLD theme.test.ts (${base}) against ${base} layout.css — expected: green (the gap)"
probe="apps/web/src/theme.base.probe.test.ts"
git show "${base}:apps/web/src/theme.test.ts" > "${probe}"
cur_css="$(mktemp)"
cp apps/web/src/components/layout/layout.css "${cur_css}"
git show "${base}:apps/web/src/components/layout/layout.css" > apps/web/src/components/layout/layout.css
set +e
(cd apps/web && pnpm exec vitest run src/theme.base.probe.test.ts) > "${out}/old-test-on-base-css.txt" 2>&1
old_rc=$?
echo "== 3. HARDENED theme.test.ts against ${base} layout.css — expected: red, names layout.css:352"
(cd apps/web && pnpm exec vitest run src/theme.test.ts) > "${out}/hardened-test-on-base-css.txt" 2>&1
red_rc=$?
set -e
cp "${cur_css}" apps/web/src/components/layout/layout.css
rm -f "${probe}" "${cur_css}"
echo "old test exit=${old_rc}  hardened test exit=${red_rc}"
grep -E "Tests |layout.css:" "${out}/old-test-on-base-css.txt" "${out}/hardened-test-on-base-css.txt" || true

echo "== 4. HARDENED theme.test.ts against the working-tree layout.css"
set +e
(cd apps/web && pnpm exec vitest run src/theme.test.ts) > "${out}/hardened-test-on-worktree-css.txt" 2>&1
cur_rc=$?
set -e
sed -i "s#${PWD}#<repo>#g" "${out}"/*.txt
echo "hardened test on worktree exit=${cur_rc}"
grep -E "Tests |layout.css:" "${out}/hardened-test-on-worktree-css.txt" || true
