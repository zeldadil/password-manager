#!/bin/bash
# QA replay for t_0e20920b on PR #165 head ea967e3 (Node 22, pnpm 9.12.0 pinned)
set -u
W=/home/sap/.hermes/kanban/workspaces/t_0e20920b
mkdir -p "$W/shim" "$W/ev"
printf '#!/bin/sh\nexec corepack pnpm@9.12.0 "$@"\n' > "$W/shim/pnpm"
chmod +x "$W/shim/pnpm"
export PATH="$W/shim:$PATH"
export TMPDIR=/home/sap/.hermes/profiles/qa/cache/scratch
cd "$W/repo"
echo "HEAD $(git rev-parse HEAD)"; node --version; pnpm --version
pnpm install --frozen-lockfile > "$W/ev/install.txt" 2>&1; echo "install rc=$?"
cd apps/services/api
pnpm typecheck > "$W/ev/typecheck.txt" 2>&1; echo "typecheck rc=$?"
pnpm build > "$W/ev/build.txt" 2>&1; echo "build rc=$?"
npx vitest run tests/migration-be-opb2.test.ts tests/migration.test.ts > "$W/ev/migration-tests.txt" 2>&1; echo "migration tests rc=$?"
npx vitest run > "$W/ev/api-full.txt" 2>&1; echo "api full rc=$?"
npx drizzle-kit generate > "$W/ev/drizzle-generate.txt" 2>&1; echo "drizzle-kit generate rc=$?"
git -C "$W/repo" status --porcelain
