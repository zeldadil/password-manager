#!/usr/bin/env bash
# QA independent run for t_f1a078ba / PR #204 (merged onto fresh origin/master).
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)/r1"
OUT="$(cd "$(dirname "$0")" && pwd)/out"
mkdir -p "$OUT"
cd "$ROOT" || exit 2
{
  echo "date: $(date -u +%FT%TZ)"
  echo "HEAD (merge): $(git rev-parse HEAD)"
  echo "origin/master: $(git rev-parse origin/master)"
  echo "PR head: $(git rev-parse refs/pr/204)"
  echo "node: $(node --version) pnpm: $(pnpm --version)"
} > "$OUT/00-header.txt"

pnpm install --frozen-lockfile > "$OUT/01-install.txt" 2>&1; echo "install exit=$?" >> "$OUT/01-install.txt"
cd apps/services/api
pnpm typecheck > "$OUT/02-typecheck.txt" 2>&1; echo "typecheck exit=$?" >> "$OUT/02-typecheck.txt"
npx vitest run > "$OUT/03-api-full.txt" 2>&1; echo "vitest exit=$?" >> "$OUT/03-api-full.txt"
