#!/usr/bin/env bash
# qa t_cc710d48 review — AC1/AC3 on (origin/master + PR #312 head) merged locally.
# Usage: bash unit-mutants.sh <repo> <out-file>
set -uo pipefail
R=$1; OUT=$2
cd "$R"
exec >"$OUT" 2>&1
echo "=== qa review t_cc710d48 — unit + mutants, $(date -u +%FT%TZ)"
echo "HEAD $(git rev-parse HEAD) parents: $(git log -1 --format=%P)"
echo "origin/master $(git rev-parse origin/master)  pr312 $(git rev-parse pr312)"
echo "node $(node --version) pnpm $(pnpm --version)"

echo "--- pnpm install --frozen-lockfile"
LOCK_BEFORE=$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)
pnpm install --frozen-lockfile >$TMPDIR/qa312-install.txt 2>&1; rc=$?
tail -n 3 $TMPDIR/qa312-install.txt
echo "install exit=$rc lockfile unchanged: $([ "$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)" = "$LOCK_BEFORE" ] && echo yes || echo NO)"
echo "git status --porcelain: [$(git status --porcelain | tr '\n' ' ')]"

run_crypto() { # prints summary lines, returns vitest rc
	(cd packages/crypto && npx vitest run "$@" 2>&1) | sed -E 's/\x1b\[[0-9;]*m//g' >$TMPDIR/qa312-v.txt
	local rc=${PIPESTATUS[0]}
	grep -E '^ *(✓|×|❯) tests/|Test Files|Tests  |FAIL|AssertionError|Cannot find|Error:' $TMPDIR/qa312-v.txt | head -n 14
	return "$rc"
}

echo "--- control: crypto unit suite (full)"
run_crypto; echo "crypto rc=$?"
echo "--- control: crypto typecheck"
(cd packages/crypto && npx tsc --noEmit >$TMPDIR/qa312-tsc.txt 2>&1); echo "tsc rc=$? ($(wc -l <$TMPDIR/qa312-tsc.txt) lines)"

PKG=packages/crypto/package.json
cp "$PKG" $TMPDIR/qa312-pkg.orig
mut() { # $1 id, $2 description, $3 node-script mutating pkg (JSON), rest: vitest args
	local id=$1 desc=$2 js=$3; shift 3
	cp $TMPDIR/qa312-pkg.orig "$PKG"
	node --input-type=module -e "import fs from 'node:fs'; const p=JSON.parse(fs.readFileSync('$PKG','utf8')); $js; fs.writeFileSync('$PKG', JSON.stringify(p,null,2)+'\n');"
	if cmp -s "$PKG" $TMPDIR/qa312-pkg.orig; then echo "### $id INVALID (mutation did not apply) — $desc"; return; fi
	echo "### $id — $desc"
	git diff --stat -- "$PKG" | tail -n1
	run_crypto "$@"; local rc=$?
	if [ $rc -ne 0 ]; then echo "### $id KILLED (vitest rc=$rc)"; else echo "### $id SURVIVED"; fi
	cp $TMPDIR/qa312-pkg.orig "$PKG"
}
T=tests/server-barrel-surface.test.ts
mut M1 "argon2 back in dependencies (devDeps kept)" "p.dependencies.argon2=p.devDependencies.argon2" $T
mut M2 "argon2 also in optionalDependencies" "p.optionalDependencies={argon2:p.devDependencies.argon2}" $T
mut M3 "argon2 also in peerDependencies" "p.peerDependencies={argon2:p.devDependencies.argon2}" $T
mut M4 "argon2 moved back to dependencies (removed from devDeps) = pre-PR state" "p.dependencies.argon2=p.devDependencies.argon2; delete p.devDependencies.argon2" $T
mut M5 "argon2 dropped from devDependencies (nowhere)" "delete p.devDependencies.argon2" $T
mut M6 "argon2-browser dropped from dependencies" "delete p.dependencies['argon2-browser']" $T
echo "--- restored: $(cmp -s "$PKG" $TMPDIR/qa312-pkg.orig && echo identical)"

echo "--- lockfile drift probe: PR package.json with master's lockfile -> frozen install must refuse"
cp pnpm-lock.yaml $TMPDIR/qa312-lock.orig
git show origin/master:pnpm-lock.yaml >pnpm-lock.yaml; echo "git show rc=$?"
pnpm install --frozen-lockfile --lockfile-only >$TMPDIR/qa312-drift.txt 2>&1; rc=$?
grep -E 'ERR_PNPM|specifiers in the lockfile|argon2' $TMPDIR/qa312-drift.txt | head -n 5
echo "frozen install on drifted lockfile exit=$rc (expect non-zero)"
cp $TMPDIR/qa312-lock.orig pnpm-lock.yaml

echo "--- AC3: argon2id-conformance verbose"
run_crypto tests/argon2id-conformance.test.ts --reporter=verbose; echo "conformance rc=$?"
grep -cE '^ +✓ ' $TMPDIR/qa312-v.txt | sed 's/^/passing test lines: /'
echo "--- AC3: onlyBuiltDependencies (root package.json)"
node --input-type=module -e "import fs from 'node:fs'; const p=JSON.parse(fs.readFileSync('package.json','utf8')); console.log(JSON.stringify(p.pnpm?.onlyBuiltDependencies))"
echo "--- native binding actually built in the dev install"
find node_modules/.pnpm -path '*argon2@0.45.1*' -name '*.node' 2>/dev/null | sed 's#^#  #' | head -n 4
echo "--- final git status --porcelain: [$(git status --porcelain | tr '\n' ' ')]"
echo "=== done $(date -u +%FT%TZ)"
