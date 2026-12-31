#!/usr/bin/env bash
# Build compact QA report for t_453ff67f
set -uo pipefail
S=/home/sap/.hermes/profiles/qa/cache/scratch
R=$S/qa453-report.txt
{
echo "QA review t_453ff67f / PR #263 — round 1 (artifact lens). Reviewer: qa run 2666."
echo "Reviewed: PR head 8c790e3232901f58723e3bf0e92e7e50994f3791 merged onto origin/master 5b2801a (clean merge, 1 file)."
echo "Toolchain: node $(node --version), pnpm 9.12.0 (pinned), pnpm install --frozen-lockfile exit 0."
echo
echo "== AC1 positive: root pnpm lint on master+PR"
grep -E "problems|ELIFECYCLE|Prettier" $S/r453a-lint-root.txt | sed 's#/home/sap[^ ]*/##'
echo "(exit 0; 3 warnings are the pre-existing SessionProvider.tsx 214/285, VaultPage.tsx 88)"
echo "print-config: src/auth/pmV1.ts has no-restricted-imports; src/pages/VaultPage.test.tsx has no-restricted-syntax; vite.config.ts has neither (out of scope, as stated)."
echo
echo "== Probe 1: 35 specifiers in apps/web/src/adr013QaProbe.tmp.ts (eslint -f json, graded per line)"
cat $S/qa453-out-pr/grade.txt
echo "Same probe as src/auth/deep/adr013QaProbe.tmp.test.tsx (test file, nested): $(grep SUMMARY $S/qa453-out-pr-nested/grade.txt)"
echo "git status --porcelain after probes: $(wc -l < $S/qa453-out-pr/status.txt) lines"
echo
echo "== Probe 2: resolvability of every lint-silent specifier (eslint / tsc -p tsconfig.app.json / vite build), imported from main.tsx"
cat $S/qa453-out-bypass/summary.txt
echo
echo "== Probe 3: dist-level proof (marker 'Hash length is too large' is a literal of argon2@0.45.1/argon2.cjs)"
cat $S/qa453-out-dist/dist-summary.txt
echo "Note: eslint_exit=1 in probe 3 comes only from the harness line appended to main.tsx (no-explicit-any on 'as any');"
echo "qaBypass.tmp.ts itself has 0 problems for CONTROL_client, BYPASS_reldir and BYPASS_tpl; CAUGHT_root gets the ADR-013 error."
echo "vite warnings for BYPASS_reldir show argon2@0.45.1/argon2.cjs and node-gyp-build.js being bundled (each imports a node builtin that vite externalizes)."
echo "Probe 2's dist_files_with_node_argon2_markers column used a marker regex that does not survive minification (0 even when argon2 is bundled); it is superseded by probe 3."
echo
echo "== CI (run 53040138213, attempt 1, head 8c790e3)"
echo "At 21:32:38Z e2e was in_progress (step 9 'E2E tests'); it completed success at 21:33:10Z."
echo "The handoff at 21:29 claimed '13/13 green (incl. e2e)' before e2e had finished."
echo
echo "== Script digests (sha256)"
cd $S && sha256sum qa453-probe.ts qa453-probe.sh qa453-grade.py qa453-bypass.sh qa453-dist.sh
} > $R
wc -c $R; sha256sum $R
