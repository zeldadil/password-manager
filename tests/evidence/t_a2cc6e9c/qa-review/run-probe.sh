#!/usr/bin/env bash
# Runs the QA probe on the PR head (expect pass) and under mutant Q3 (expect fail), then restores.
set -u
REPO="$1"; EV="$2"
WEB="$REPO/apps/web"
P="$WEB/src/auth/qaProbe.refreshKeepsAccount.test.tsx"
F="$WEB/src/auth/SessionProvider.tsx"
cp "$EV/qaProbe.refreshKeepsAccount.test.tsx" "$P"
cp "$F" "$EV/SessionProvider.orig"
cd "$WEB"
echo "### control (PR head 96a2127)"
npx vitest run src/auth/qaProbe.refreshKeepsAccount.test.tsx 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "✓|×|Tests |AssertionError|Expected|Received" | head -12
echo "control rc=${PIPESTATUS[0]}"
sed -i 's/account: account ?? prev.account,/account: account ?? null,/' "$F"
grep -c "account: account ?? null," "$F"
echo "### mutant Q3 (account ?? null)"
npx vitest run src/auth/qaProbe.refreshKeepsAccount.test.tsx 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "✓|×|Tests |AssertionError|Expected|Received" | head -12
echo "mutant rc=${PIPESTATUS[0]}"
cp "$EV/SessionProvider.orig" "$F"
rm -f "$P" "$EV/SessionProvider.orig"
cd "$REPO" && git status --porcelain && echo "tree-clean-check-done"
