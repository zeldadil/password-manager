#!/usr/bin/env bash
# t_72879f5b: assemble the evidence folder from the raw run outputs (ANSI stripped).
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$ROOT/repo"
EV="$REPO/tests/evidence/t_72879f5b"
cd "$REPO"
gitleaks detect --redact -c .gitleaks.toml --log-opts="origin/master" > "$ROOT/out/06b-gitleaks-master.txt" 2>&1 || true
gitleaks detect --redact -c .gitleaks.toml --log-opts=--all -v > "$ROOT/out/06c-gitleaks-allrefs-redacted.txt" 2>&1 || true
strip() { sed 's/\x1b\[[0-9;]*m//g' "$1" | LC_ALL=C tr -cd '\11\12\40-\176' ; }
for f in 00-head 00-summary 01-crypto-unit 02-api-unit 03-web-unit 04-integration 05-audit-prod 06-gitleaks 06b-gitleaks-master 06c-gitleaks-allrefs-redacted 07-validate-checklist 08-scan-test-data 09-web-lint 10-typecheck 11-e2e-security 13-probe; do
  strip "$ROOT/out/$f.txt" > "$EV/$f.txt"
done
cp "$ROOT/out/05b-audit.json" "$EV/05b-audit.json"
# Full-history job log: excerpt + digest of the full download.
{
  echo "run 52303500589 (secret-scan-full-history.yml, event=schedule, 2026-12-28)"
  echo "full job log sha256: $(sha256sum "$ROOT/out/12-fullhistory-log.txt" | cut -d' ' -f1)  bytes: $(wc -c < "$ROOT/out/12-fullhistory-log.txt")"
  grep -E "git log -1 --format|^[0-9T:.Z-]+ [0-9a-f]{40}$|commits scanned|leaks found|no leaks" "$ROOT/out/12-fullhistory-log.txt" | strip /dev/stdin
  echo "git rev-list --count origin/master = $(git rev-list --count origin/master)"
  echo "git rev-list --count 3e7ef63df75e3e83330c036167c3e944ebf1204b = $(git rev-list --count 3e7ef63df75e3e83330c036167c3e944ebf1204b)"
  echo "origin/master = $(git rev-parse origin/master)"
} > "$EV/12-fullhistory-excerpt.txt"
cp "$REPO/apps/services/api/tests/qa-probe-t72879f5b.test.ts" "$EV/qa-probe-t72879f5b.test.ts.txt"
cp "$ROOT/run-suites.sh" "$EV/run-suites.sh"
cp "$ROOT/run-e2e.sh" "$EV/run-e2e.sh"
cp "$ROOT/dedupe.sh" "$EV/dedupe.sh"
cp "$ROOT/dedupe.txt" "$EV/dedupe.txt"
cp "$ROOT/assemble.sh" "$EV/assemble.sh"
ls -la "$EV"
