#!/usr/bin/env bash
# QA t_9bf1a659: static checks on PR #297 (merged onto origin/master locally).
set -u
cd "$(dirname "$0")/repo"
B=origin/master; H=pr297
echo "# static checks $(date -u +%FT%TZ) master $(git rev-parse $B) pr $(git rev-parse $H)"
echo "## S1 CSP unchanged: diff of csp.ts / vite.config.ts / index.html / deploy proxy files between master and PR head"
git diff --stat $B...$H -- apps/web/csp.ts apps/web/vite.config.ts apps/web/index.html deploy/ | cat
echo "lines changed: $(git diff $B...$H -- apps/web/csp.ts apps/web/vite.config.ts apps/web/index.html deploy/ | wc -l)"
echo "csp.ts sha256 master $(git show $B:apps/web/csp.ts | sha256sum | cut -c1-64) pr $(git show $H:apps/web/csp.ts | sha256sum | cut -c1-64)"
echo "## S2 new/changed non-test source files: browser storage, console, telemetry, workers, new network destinations"
FILES=$(git diff --name-only --diff-filter=AM $B...$H -- apps/web/src | grep -vE '\.test\.|testHarness|\.css$')
echo "$FILES"
echo "-- hits:"
grep -nE 'console\.|localStorage|sessionStorage|indexedDB|document\.cookie|persist\(|caches\.|new Worker|navigator\.sendBeacon|fetch\(|XMLHttpRequest|WebSocket|dangerouslySetInnerHTML|innerHTML|href=' $FILES || echo "(none)"
echo "## S3 package.json / lockfile changed?"
git diff --name-only $B...$H -- package.json pnpm-lock.yaml apps/web/package.json | cat; echo "(end)"
echo "## S4 createResource callers and secretExtra use"
grep -rn "createResource(" apps/web/src --include=*.ts --include=*.tsx | grep -v test | cat
grep -rn "secretExtra" apps/web/src | grep -v test | cat
echo "## S5 where plaintext row fields are read in the import screen (password / notes)"
grep -nE 'row\.password|row\.notes|\.password\b|notes' apps/web/src/pages/ImportPage.tsx | cat
echo "## S6 import notice store: fields recorded"
grep -nE 'account|imported|planned|failed|vaultChecked' apps/web/src/stores/importNoticeStore.ts | head -20
echo "## S7 dist bundle: test fixtures not bundled, no marker prefix"
ls apps/web/dist/assets/*.js >/dev/null 2>&1 && grep -lE 'syntheticImportSecret|chromeExportCsv' apps/web/dist/assets/*.js || echo "fixtures not in dist (or dist missing)"
echo "## S8 gitleaks git-mode on the PR range"
if command -v gitleaks >/dev/null; then gitleaks detect --redact -c .gitleaks.toml --log-opts="$B..$H" 2>&1 | tail -3; else echo "gitleaks not installed"; fi
