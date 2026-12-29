#!/usr/bin/env bash
# QA round 2 (execution lens) for t_7a8b2791 / PR #174 head bf88b13
set -u
R=/home/sap/.hermes/profiles/qa/cache/scratch/r7a8b
cd "$R"
echo "== node $(node --version); head $(git rev-parse HEAD)"
git status --porcelain
pnpm install --frozen-lockfile >/dev/null 2>&1; echo "pnpm install rc=$?"
cd packages/crypto
echo "== crypto vitest (PR head)"
pnpm exec vitest run 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "Test Files|Tests |FAIL|client-derivation"
echo "== crypto typecheck (PR head)"
pnpm typecheck >/dev/null 2>&1; echo "typecheck rc=$?"
cd "$R"
echo "== merge onto origin/master $(git rev-parse --short origin/master)"
git checkout -q --detach origin/master && git merge -q --no-edit pr174-r2 >/dev/null 2>&1; echo "merge rc=$? -> $(git rev-parse --short HEAD)"
pnpm install --frozen-lockfile >/dev/null 2>&1; echo "pnpm install rc=$?"
cd packages/crypto
pnpm exec vitest run 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "Test Files|Tests |FAIL|client-derivation"
pnpm typecheck >/dev/null 2>&1; echo "crypto typecheck rc=$?"
cd "$R/apps/web" && pnpm typecheck >/dev/null 2>&1; echo "web typecheck rc=$?"
cd "$R/apps/services/api" && pnpm typecheck >/dev/null 2>&1; echo "api typecheck rc=$?"
cd "$R"
echo "== loader claim grep (merged tree)"
git grep -n -e argon2-browser -e loadArgon2WasmModule -- apps; echo "grep apps rc=$? (1 = none)"
git grep -n "configures the loader itself"; echo "old claim rc=$? (1 = gone)"
echo "== gitleaks PR range"
gitleaks detect --source . --log-opts="origin/master..pr174-r2" --redact --no-banner 2>&1 | tail -2
echo "== U+FB01 sanity (independent of repo)"
node "$(dirname "$0")/nfkc.mjs" 2>/dev/null || true
git checkout -q pr174-r2
echo "== back on $(git rev-parse --short HEAD); status:"; git status --porcelain
