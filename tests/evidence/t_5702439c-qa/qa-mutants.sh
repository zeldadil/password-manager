#!/usr/bin/env bash
# QA independent mutants for PR #296 (t_5702439c), run on merge of ed7c91a onto origin/master.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv296/c2
PKG=$R/packages/crypto
cd "$R"
echo "HEAD: $(git rev-parse HEAD)"
run() { (cd "$PKG" && npx vitest run "$@" 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g'); }
summ() { grep -E '^ +Tests ' | tr -s ' '; }
reset() { git checkout -q -- packages apps; git clean -fdq packages apps; [ -z "$(git status --porcelain)" ] || { echo "RESET FAILED"; git status --porcelain; exit 1; }; }
applied() { if git diff --quiet; then echo "SED DID NOT APPLY: $1"; return 1; fi; }

echo "== control"; run tests/server-barrel-surface.test.ts tests/argon2id-conformance.test.ts tests/client-derivation.test.ts | summ

echo "== Q1 alias re-export of the test helper from src/index.ts (export { nativeArgon2idRaw as deriveKey })"
printf "\nexport { nativeArgon2idRaw as deriveKey } from '../tests/helpers/native-argon2id-reference';\n" >> "$PKG/src/index.ts"
applied Q1 && run tests/server-barrel-surface.test.ts | grep -E '×|Tests ' | tr -s ' '; reset

echo "== Q2 createRequire('argon2') + unexported serverKdf in src/aead.ts (bypass of the import regex?)"
cat >> "$PKG/src/aead.ts" <<'EOF'

import { createRequire } from 'node:module';
const nativeKdf = createRequire(import.meta.url)('argon2');
async function serverKdf(p: Buffer, s: Buffer) { return nativeKdf.hash(p, { type: 2, salt: s, raw: true }); }
void serverKdf;
EOF
applied Q2 && run tests/server-barrel-surface.test.ts | grep -E '×|Tests ' | tr -s ' '; reset

echo "== Q3 type-only KdfRegistrationRecord re-added to src/index.ts"
printf "\nexport interface KdfRegistrationRecord { salt: Buffer }\n" >> "$PKG/src/index.ts"
applied Q3 && run tests/server-barrel-surface.test.ts | grep -E '×|Tests ' | tr -s ' '; reset

echo "== Q4 default export carrying a derivation"
printf "\nexport default { kdf: async () => Buffer.alloc(32) };\n" >> "$PKG/src/index.ts"
applied Q4 && run tests/server-barrel-surface.test.ts | grep -E '×|Tests ' | tr -s ' '; reset

echo "== Q5a helper weakened: argon2id -> argon2i (conformance must fail)"
sed -i 's/type: argon2.argon2id,/type: argon2.argon2i,/' "$PKG/tests/helpers/native-argon2id-reference.ts"
applied Q5a && run tests/argon2id-conformance.test.ts tests/client-derivation.test.ts tests/crypto.test.ts | grep -E '×|Tests ' | tr -s ' ' | tail -12; reset

echo "== Q5b helper ignores params.iterations (timeCost fixed to 2)"
sed -i 's/timeCost: params.iterations,/timeCost: 2,/' "$PKG/tests/helpers/native-argon2id-reference.ts"
applied Q5b && run tests/argon2id-conformance.test.ts tests/client-derivation.test.ts | grep -E '×|Tests ' | tr -s ' ' | tail -12; reset

echo "== Q6 API src imports the native argon2 binding (change-password.ts)"
sed -i "0,/^import /s//import argon2 from 'argon2';\nvoid argon2;\nimport /" apps/services/api/src/auth/change-password.ts
applied Q6 && (cd apps/services/api && npx vitest run tests/auth/unlock-security.test.ts 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '×|Tests |Error' | tr -s ' ' | head -8); reset

echo "== Q7 jwt.ts restored under a new name (src/token.ts, not exported)"
git show origin/master:packages/crypto/src/jwt.ts > "$PKG/src/token.ts"; echo "git show rc=$?"
run tests/server-barrel-surface.test.ts | grep -E '×|Tests ' | tr -s ' '; reset

echo "== final status"; git status --porcelain | wc -l
