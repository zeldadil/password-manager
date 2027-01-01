#!/usr/bin/env bash
set -uo pipefail
R=<scratch>
cd "$R/clone"
echo "## HEAD $(git rev-parse HEAD)"
echo "## markdownlint-cli2 0.14.0 on changed files (PR head)"
npx --yes markdownlint-cli2@0.14.0 README.md docs/development/setup.md docs/architecture/deployment-diagram.md 2>&1 | tail -4
echo "rc=${PIPESTATUS[0]}"
echo "## markdownlint-cli2 0.14.0 on master blobs (control: pre-existing count)"
mkdir -p "$R/masterblobs/docs/development" "$R/masterblobs/docs/architecture"
git show origin/master:README.md > "$R/masterblobs/README.md"
git show origin/master:docs/development/setup.md > "$R/masterblobs/docs/development/setup.md"
git show origin/master:docs/architecture/deployment-diagram.md > "$R/masterblobs/docs/architecture/deployment-diagram.md"
cp .markdownlint* "$R/masterblobs/" 2>/dev/null; ls -a | grep -i markdownlint
( cd "$R/masterblobs" && npx --yes markdownlint-cli2@0.14.0 README.md docs/development/setup.md docs/architecture/deployment-diagram.md 2>&1 | tail -2 )
echo "## docs-lint script as CI runs it"
grep -n "docs-lint\|markdownlint\|validate-docs" package.json .github/workflows/*.yml | head
echo "## validate-docs links"
node scripts/qa/validate-docs.mjs --checks=links --all-md 2>&1 | tail -3; echo "rc=${PIPESTATUS[0]}"
echo "## AC1 grep: logger described as off/disabled in production, over all tracked md (excluding tests/evidence)"
git ls-files -- '*.md' | grep -v '^tests/evidence/' | xargs grep -n -i -E "logger[^.]{0,80}(off|disabled|only on|silent|no log)|(off|disabled)[^.]{0,40}logger|only on when .?NODE_ENV=development|logs? (are|is) (off|disabled)" 2>/dev/null
echo "## same grep incl. tests/evidence (historical records)"
git ls-files -- '*.md' | grep '^tests/evidence/' | xargs grep -l -i -E "logger[^.]{0,80}(off|disabled)" 2>/dev/null | head
echo "## production-logging spec"
cd apps/services/api && npx vitest run tests/production-logging.test.ts 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | tail -8
