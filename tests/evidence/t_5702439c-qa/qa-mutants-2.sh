#!/usr/bin/env bash
# QA mutants, second pass: Q6b (loadable) and Q7b (rc asserted).
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv296/c2
PKG=$R/packages/crypto
cd "$R"
echo "HEAD: $(git rev-parse HEAD)"
reset() { git checkout -q -- packages apps; git clean -fdq packages apps; [ -z "$(git status --porcelain)" ] || { echo "RESET FAILED"; exit 1; }; }

echo "== Q6b API src: unused function with dynamic import('argon2') in change-password.ts (module still loads)"
printf "\nexport async function qaServerKdf() { return import('argon2'); }\n" >> apps/services/api/src/auth/change-password.ts
git diff --quiet && echo "SED DID NOT APPLY"
(cd apps/services/api && npx vitest run tests/auth/unlock-security.test.ts 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '×|Tests |Error' | tr -s ' ' | head -8); reset

echo "== Q7b master jwt.ts restored as src/token.ts (not exported)"
git -C /home/sap/.hermes/profiles/qa/cache/scratch/rv296/c1 show origin/master:packages/crypto/src/jwt.ts > "$PKG/src/token.ts"; rc=$?; echo "git show rc=$rc"; [ $rc -eq 0 ] || exit 1
head -c 120 "$PKG/src/token.ts"; echo
(cd "$PKG" && npx vitest run tests/server-barrel-surface.test.ts 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '×|Tests ' | tr -s ' '); reset
echo "== final status"; git status --porcelain | wc -l
