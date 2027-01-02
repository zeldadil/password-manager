#!/usr/bin/env bash
# t_03dc27f5 mutants: re-run qa mutants Q2 and Q6b (t_5702439c) plus variants and
# helper-weakening mutants, against the "no server derivation" static scans.
#
# Usage: bash mutants.sh <repo-root> <absolute-output-file>
# The repo must have a clean tree under packages/ and apps/ (each mutant is undone
# with git checkout + git clean). Runs on this branch and on an origin/master
# worktree (baseline: the old scans); self-test files are run only if present.
set -uo pipefail
R=$(cd "$1" && pwd); OUT=$2
API=$R/apps/services/api; PKG=$R/packages/crypto
exec > >(tee "$OUT") 2>&1
cd "$R"
echo "HEAD: $(git rev-parse HEAD) ($(git log -1 --format=%s | cut -c1-80))"
[ -z "$(git status --porcelain packages apps)" ] || { echo "TREE NOT CLEAN"; exit 1; }
reset() { git checkout -q -- packages apps; git clean -fdq packages apps; [ -z "$(git status --porcelain packages apps)" ] || { echo "RESET FAILED"; exit 1; }; }
applied() { git diff --quiet && { echo "  MUTANT DID NOT APPLY"; return 1; }; return 0; }
clean() { sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +(×|✓ .*scan)|Tests |Error:' | tr -s ' ' | head -12; }
existing() { local d=$1; shift; for f in "$@"; do [ -f "$d/$f" ] && printf '%s ' "$f"; done; }
API_T=$(existing "$API" tests/auth/unlock-security.test.ts tests/module-specifier-scan.test.ts)
PKG_T=$(existing "$PKG" tests/server-barrel-surface.test.ts tests/module-specifier-scan.test.ts)
api() { (cd "$API" && npx vitest run $API_T 2>&1 | clean); }
pkg() { (cd "$PKG" && npx vitest run $PKG_T 2>&1 | clean); }
echo "api tests: $API_T"; echo "crypto tests: $PKG_T"

echo "== control (no mutant)"; echo "-- api"; api; echo "-- crypto"; pkg

echo "== Q2 (qa, verbatim): createRequire('argon2') + unexported serverKdf in crypto src/aead.ts"
cat >> "$PKG/src/aead.ts" <<'EOF'

import { createRequire } from 'node:module';
const nativeKdf = createRequire(import.meta.url)('argon2');
async function serverKdf(p: Buffer, s: Buffer) { return nativeKdf.hash(p, { type: 2, salt: s, raw: true }); }
void serverKdf;
EOF
applied && pkg; reset

echo "== Q2b crypto src/aead.ts: specifier held in a const, then dynamic import"
printf "\nconst qaName = 'argon2';\nexport async function qaKdf() { return import(qaName); }\n" >> "$PKG/src/aead.ts"
applied && pkg; reset

echo "== Q2c crypto src/aead.ts: plain require('argon2')"
printf "\ndeclare const require: (m: string) => unknown;\nexport const qaKdf = () => require('argon2');\n" >> "$PKG/src/aead.ts"
applied && pkg; reset

echo "== Q6b (qa, verbatim): dynamic import('argon2') in api src/auth/change-password.ts"
printf "\nexport async function qaServerKdf() { return import('argon2'); }\n" >> "$API/src/auth/change-password.ts"
applied && api; reset

echo "== Q6 (qa, original): static import argon2 in api change-password.ts (must stay killed)"
sed -i "0,/^import /s//import argon2 from 'argon2';\nvoid argon2;\nimport /" "$API/src/auth/change-password.ts"
applied && api; reset

echo "== Q6c api: createRequire(import.meta.url)('argon2-browser') in change-password.ts"
printf "\nimport { createRequire as qaCr } from 'node:module';\nexport const qaKdf = () => qaCr(import.meta.url)('argon2-browser');\n" >> "$API/src/auth/change-password.ts"
applied && api; reset

echo "== Q6d api: dynamic import of @password-manager/crypto/client in unlock.ts"
printf "\nexport async function qaClient() { return import('@password-manager/crypto/client'); }\n" >> "$API/src/auth/unlock.ts"
applied && api; reset

if [ -f "$PKG/tests/helpers/module-specifier-scan.ts" ]; then
  H=$PKG/tests/helpers/module-specifier-scan.ts
  echo "== H1 helper: no overlapping scan (drop the lastIndex rewind)"
  sed -i '/re.lastIndex = m.index + 1;/d' "$H"; applied && pkg; reset
  echo "== H2 helper: codeOnly is a no-op (comments scanned)"
  sed -i "s|  return source.replace(/\\\\/\\\\\*\[\\\\s\\\\S\]\*?\\\\\*\\\\//g, '').*|  return source;|" "$H"; applied && pkg; reset
  echo "== H3 helper: namesPackage without the node_modules prefix"
  sed -i 's|(?:.\*\[\\\\\\\\/\]node_modules\[\\\\\\\\/\])?||' "$H"; applied && pkg; reset
  echo "== H4 helper: only single quotes are literals"
  sed -i "s|const re = /(\['\"\`\])|const re = /(['])|" "$H"; applied && pkg; reset
  echo "== H5 helper: exact match only (no subpath)"
  sed -i 's|(?:\[\\\\\\\\/\].\*)?\$|$|' "$H"; applied && pkg; reset
  echo "== H6 api copy drifts from the crypto copy (parity test)"
  printf "\n// drift\n" >> "$API/tests/helpers/module-specifier-scan.ts"; applied && api; reset
fi

echo "== final status"; git status --porcelain packages apps | wc -l
