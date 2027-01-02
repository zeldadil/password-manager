#!/usr/bin/env bash
# QA t_9bf1a659: PR #297 lanes on (origin/master + PR head), Node 22.
set -u
cd "$(dirname "$0")/repo/apps/web"
echo "# lanes $(date -u +%FT%TZ) node $(node --version) HEAD $(git rev-parse HEAD)"
echo "## typecheck"; pnpm typecheck > /tmp/qa-tc.$$ 2>&1; echo "exit=$?"; tail -3 /tmp/qa-tc.$$
echo "## lint"; pnpm lint > /tmp/qa-lint.$$ 2>&1; echo "exit=$?"; tail -3 /tmp/qa-lint.$$
echo "## unit (full web suite)"; pnpm test > /tmp/qa-unit.$$ 2>&1; echo "exit=$?"; grep -E "Test Files|Tests " /tmp/qa-unit.$$ | tail -2
echo "## import-related unit files"; grep -E "(importPlan|importRunner|ImportPage|resources\.test|browserCsv|importNotice)" /tmp/qa-unit.$$ | sed 's/\x1b\[[0-9;]*m//g' | head -20
echo "## a11y"; pnpm test:a11y > /tmp/qa-a11y.$$ 2>&1; echo "exit=$?"; grep -E "Test Files|Tests " /tmp/qa-a11y.$$ | tail -2
rm -f /tmp/qa-tc.$$ /tmp/qa-lint.$$ /tmp/qa-unit.$$ /tmp/qa-a11y.$$
