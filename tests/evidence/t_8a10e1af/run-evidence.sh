#!/usr/bin/env bash
# t_8a10e1af evidence run (ADR-013 §5). Usage: bash run-evidence.sh <repo> <out-dir> <store-dir>
# Fresh node_modules, side-effects cache off, so every allowed hook really runs.
# Outputs are .txt: the repository .gitignore excludes *.log.
set -u
REPO=$1; OUT=$2; STORE=$3
mkdir -p "$OUT"
cd "$REPO" || exit 2
stamp() { date -u +%FT%TZ; }
if [ -d node_modules ]; then mv node_modules "$STORE/../nm-moved-$(date +%s)"; fi
echo "# $(stamp) pnpm $(pnpm --version) node $(node --version)" > "$OUT/01-pnpm-install.txt"
pnpm install --frozen-lockfile --store-dir "$STORE" --config.side-effects-cache=false --reporter=append-only >> "$OUT/01-pnpm-install.txt" 2>&1
echo "EXIT=$?" >> "$OUT/01-pnpm-install.txt"
git status --porcelain pnpm-lock.yaml > "$OUT/02-lockfile-unchanged.txt"; echo "EXIT(git status, empty above = lockfile unchanged)=$?" >> "$OUT/02-lockfile-unchanged.txt"
node scripts/qa/install-script-allowlist.mjs --installed > "$OUT/03-allowlist-installed.txt" 2>&1; echo "EXIT=$?" >> "$OUT/03-allowlist-installed.txt"
node scripts/qa/install-script-allowlist.selftest.mjs > "$OUT/04-selftest.txt" 2>&1; echo "EXIT=$?" >> "$OUT/04-selftest.txt"
ls -l node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3/build/Release/better_sqlite3.node node_modules/.pnpm/argon2@*/node_modules/argon2/build/Release/argon2.node node_modules/.pnpm/argon2@*/node_modules/argon2/prebuilds 2>&1 | sed "s#$REPO/##" > "$OUT/05-native-artifacts.txt"
echo "# $(stamp)" > "$OUT/06-typecheck.txt"; pnpm typecheck >> "$OUT/06-typecheck.txt" 2>&1; echo "EXIT=$?" >> "$OUT/06-typecheck.txt"
echo "# $(stamp)" > "$OUT/07-api-unit.txt"; (cd apps/services/api && pnpm run test:unit) >> "$OUT/07-api-unit.txt" 2>&1; echo "EXIT=$?" >> "$OUT/07-api-unit.txt"
echo "# $(stamp)" > "$OUT/08-api-integration.txt"; (cd apps/services/api && pnpm run test:integration) >> "$OUT/08-api-integration.txt" 2>&1; echo "EXIT=$?" >> "$OUT/08-api-integration.txt"
echo "# $(stamp)" > "$OUT/09-crypto-unit.txt"; (cd packages/crypto && pnpm run test:unit) >> "$OUT/09-crypto-unit.txt" 2>&1; echo "EXIT=$?" >> "$OUT/09-crypto-unit.txt"
echo "# $(stamp)" > "$OUT/10-build.txt"; pnpm build >> "$OUT/10-build.txt" 2>&1; echo "EXIT=$?" >> "$OUT/10-build.txt"
echo "# $(stamp) done" >> "$OUT/10-build.txt"
# Replace the local checkout path with <repo> in every log.
for f in "$OUT"/*; do sed -i -e "s#$REPO#<repo>#g" -e "s#$HOME#<home>#g" "$f"; done
