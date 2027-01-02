#!/usr/bin/env bash
# qa independent mutants for PR #307 (t_03dc27f5), run on origin/master + PR merge.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv307/c1
M="python3 /home/sap/.hermes/profiles/qa/cache/scratch/rv307/mut.py"
API=$R/apps/services/api; PKG=$R/packages/crypto
cd "$R"
echo "HEAD $(git rev-parse HEAD) parents $(git log -1 --format=%P)"
[ -z "$(git status --porcelain packages apps)" ] || { echo "TREE NOT CLEAN"; exit 1; }
reset() { git checkout -q -- packages apps; [ -z "$(git status --porcelain packages apps)" ] || { echo "RESET FAILED"; exit 1; }; }
clean() { sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +(×|FAIL)|Tests |Test Files |Error:' | tr -s ' ' | head -14; }
api() { (cd "$API" && npx vitest run tests/auth/unlock-security.test.ts tests/module-specifier-scan.test.ts 2>&1 | clean); }
pkg() { (cd "$PKG" && npx vitest run tests/server-barrel-surface.test.ts tests/module-specifier-scan.test.ts 2>&1 | clean); }
run() { # id target(api|pkg) file mode old new
  local id=$1 t=$2 f=$3 mode=$4 old=$5 new=$6
  echo "== $id ($t: ${f#$R/}, $mode)"
  if $M "$f" "$mode" "$old" "$new"; then
    git diff --stat -- packages apps | tail -1
    $t
  else echo "  INVALID (mutant did not apply)"; fi
  reset
}
echo "== control"; echo "-- api"; api; echo "-- crypto"; pkg

# --- source mutants: the scan must kill them
run Q2-verbatim pkg "$PKG/src/aead.ts" append "" $'\nimport { createRequire } from \'node:module\';\nconst nativeKdf = createRequire(import.meta.url)(\'argon2\');\nasync function serverKdf(p: Buffer, s: Buffer) { return nativeKdf.hash(p, { type: 2, salt: s, raw: true }); }\nvoid serverKdf;\n'
run Q6b-verbatim api "$API/src/auth/change-password.ts" append "" $'\nexport async function qaServerKdf() { return import(\'argon2\'); }\n'
run R1-api-module.require-argon2-browser api "$API/src/auth/unlock.ts" append "" $'\ndeclare const module: { require(m: string): unknown };\nexport const qaK = () => module.require("argon2-browser");\n'
run R2-crypto-template-import pkg "$PKG/src/kdf-params.ts" append "" $'\nexport async function qaK() { return import(`argon2`); }\n'
run R3-crypto-require.resolve-subpath pkg "$PKG/src/resource-secret.ts" append "" $'\ndeclare const require: { resolve(m: string): string };\nexport const qaP = () => require.resolve(\'argon2/package.json\');\n'
run R4-crypto-createRequire-in-client-derivation pkg "$PKG/src/client-derivation.ts" append "" $'\nimport { createRequire as qaCr } from \'node:module\';\nexport const qaK = () => qaCr(import.meta.url)(\'argon2\');\n'

# --- bypass probes (limits): expected to SURVIVE; recorded, not counted as kills
run B1-string-with-double-slash-same-line api "$API/src/auth/change-password.ts" append "" $'\nconst qaSep = \'a//b\'; export async function qaK() { return import(\'argon2\'); } void qaSep;\n'
run B2-glob-string-opens-block-comment api "$API/src/auth/change-password.ts" append "" $'\nexport const qaGlob = \'src/*\';\nexport async function qaK() { return import(\'argon2\'); }\n/** end of qa probe */\n'
run B3-regex-literal-slash-same-line pkg "$PKG/src/aead.ts" append "" $'\nimport { createRequire as qaCr } from \'node:module\';\nexport const qaK = (s: string) => [s.replace(/\\//g, \'_\'), qaCr(import.meta.url)(\'argon2\')];\n'
run B4-runtime-built-specifier pkg "$PKG/src/aead.ts" append "" $'\nexport async function qaK() { return import(\'arg\' + \'on2\'); }\n'

# --- helper / wiring mutants: the self-tests must kill them
H=$PKG/tests/helpers/module-specifier-scan.ts
run H7-no-unescape pkg "$H" replace "out.push(m[2]!.replace(/\\\\(.)/g, '\$1'));" "out.push(m[2]!);"
run H8-no-leading-anchor pkg "$H" replace 'new RegExp(`^(?:' 'new RegExp(`(?:'
run H9-no-trailing-anchor pkg "$H" replace '(?:[\\\\/].*)?$`)' '(?:[\\\\/].*)?`)'
run H10-api-rule-drops-argon2-browser api "$API/tests/helpers/server-derivation-rules.ts" replace "['argon2', 'argon2-browser', " "['argon2', "
run H11-api-callsite-narrowed api "$API/tests/auth/unlock-security.test.ts" replace "forbiddenModuleRefs(source, API_FORBIDDEN_MODULES)" "forbiddenModuleRefs(source, ['argon2'])"
run H12-crypto-callsite-typo pkg "$PKG/tests/server-barrel-surface.test.ts" replace "forbiddenModuleRefs(code, ['argon2'])" "forbiddenModuleRefs(code, ['argon2x'])"
run H13-api-scan-reads-codeOnly-twice-control api "$API/tests/auth/unlock-security.test.ts" replace "forbiddenModuleRefs(source, API_FORBIDDEN_MODULES)" "forbiddenModuleRefs(code, API_FORBIDDEN_MODULES)"

echo "== final status: $(git status --porcelain packages apps | wc -l) dirty paths"
