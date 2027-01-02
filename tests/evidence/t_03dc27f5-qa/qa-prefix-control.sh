#!/usr/bin/env bash
# Pre-fix control: master 66fe12e test files, same node_modules, Q2 + Q6b + B-probes' kin must SURVIVE.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv307/c1
M="python3 /home/sap/.hermes/profiles/qa/cache/scratch/rv307/mut.py"
API=$R/apps/services/api; PKG=$R/packages/crypto
cd "$R"
[ -z "$(git status --porcelain packages apps)" ] || { echo "TREE NOT CLEAN"; exit 1; }
prefix() { git checkout -q origin/master -- apps/services/api/tests packages/crypto/tests
  git rm -q --cached apps/services/api/tests/helpers/module-specifier-scan.ts apps/services/api/tests/helpers/server-derivation-rules.ts apps/services/api/tests/module-specifier-scan.test.ts packages/crypto/tests/helpers/module-specifier-scan.ts packages/crypto/tests/module-specifier-scan.test.ts
  mkdir -p ../parked; mv apps/services/api/tests/module-specifier-scan.test.ts ../parked/api-self.ts; mv packages/crypto/tests/module-specifier-scan.test.ts ../parked/pkg-self.ts; }
restore() { git reset -q HEAD -- packages apps; git checkout -q -- packages apps; mv ../parked/api-self.ts apps/services/api/tests/module-specifier-scan.test.ts; mv ../parked/pkg-self.ts packages/crypto/tests/module-specifier-scan.test.ts; git status --porcelain packages apps; }
clean() { sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +×|Tests |Test Files ' | tr -s ' ' | head -6; }
api() { (cd "$API" && npx vitest run tests/auth/unlock-security.test.ts 2>&1 | clean); }
pkg() { (cd "$PKG" && npx vitest run tests/server-barrel-surface.test.ts 2>&1 | clean); }
prefix
echo "pre-fix test files from $(git rev-parse origin/master); diff vs origin/master (tests): $(git diff origin/master --stat -- apps/services/api/tests packages/crypto/tests | tail -1)"
echo "== control"; api; pkg
cp packages/crypto/src/aead.ts ../aead.bak; cp apps/services/api/src/auth/change-password.ts ../cp.bak
echo "== Q2 verbatim on pre-fix scan"
$M packages/crypto/src/aead.ts append "" $'\nimport { createRequire } from \'node:module\';\nconst nativeKdf = createRequire(import.meta.url)(\'argon2\');\nasync function serverKdf(p: Buffer, s: Buffer) { return nativeKdf.hash(p, { type: 2, salt: s, raw: true }); }\nvoid serverKdf;\n' && pkg
cp ../aead.bak packages/crypto/src/aead.ts
echo "== Q6b verbatim on pre-fix scan"
$M apps/services/api/src/auth/change-password.ts append "" $'\nexport async function qaServerKdf() { return import(\'argon2\'); }\n' && api
cp ../cp.bak apps/services/api/src/auth/change-password.ts
echo "== restore"; restore; echo "dirty after restore: $(git status --porcelain packages apps | wc -l)"
