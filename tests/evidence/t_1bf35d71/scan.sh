#!/usr/bin/env bash
# t_1bf35d71 — reproducible gitleaks scan of refs/pull/* of zeldadil/password-manager.
# Raw reports (contain secret values) stay in raw/ (never committed). Only masked output is published.
set -euo pipefail
W=$(cd "$(dirname "$0")" && pwd)
GL=${GL:-/home/sap/.hermes/profiles/qa/cache/scratch/rv301/gl8243/gitleaks}
cd "$W"
mkdir -p raw out
rm -rf raw/repo.git
git clone -q --mirror https://github.com/zeldadil/password-manager.git raw/repo.git
R=raw/repo.git
MASTER=$(git -C $R rev-parse refs/heads/master)
git -C $R show "$MASTER:.gitleaks.toml" > raw/gitleaks.toml
git -C $R show "$MASTER:.gitleaksignore" > raw/gitleaksignore
{
  echo "date_utc      : $(date -u +%FT%TZ)"
  echo "gitleaks      : $($GL version) sha256=$(sha256sum "$GL" | cut -c1-64)"
  echo "master        : $MASTER"
  echo "config sha256 : $(sha256sum raw/gitleaks.toml | cut -c1-64)"
  echo "baseline sha256: $(sha256sum raw/gitleaksignore | cut -c1-64) ($(grep -c '^[0-9a-f]\{40\}:' raw/gitleaksignore) fingerprints)"
  echo "refs total    : $(git -C $R for-each-ref | wc -l)"
  echo "refs/heads    : $(git -C $R for-each-ref refs/heads | wc -l)"
  echo "refs/tags     : $(git -C $R for-each-ref refs/tags | wc -l)"
  echo "refs/pull     : $(git -C $R for-each-ref refs/pull | wc -l)"
  echo "commits --all : $(git -C $R rev-list --count --all)"
  echo "commits heads+tags: $(git -C $R rev-list --count --branches --tags)"
} > out/scope.txt
# A: all refs of the mirror (heads + tags + pull), master config + baseline
set +e
$GL detect --source $R -c raw/gitleaks.toml --gitleaks-ignore-path raw/gitleaksignore \
  --report-format json --report-path raw/all-refs.json --redact --no-banner > raw/all-refs.log 2>&1
echo "scan all-refs exit=$?" >> out/scope.txt
# B: weekly-workflow scope (branches + tags only)
$GL detect --source $R -c raw/gitleaks.toml --gitleaks-ignore-path raw/gitleaksignore \
  --log-opts="--branches --tags" \
  --report-format json --report-path raw/heads-tags.json --redact --no-banner > raw/heads-tags.log 2>&1
echo "scan heads+tags exit=$?" >> out/scope.txt
# C: unredacted all-refs report, needed only to fingerprint the matched values (stays in raw/)
$GL detect --source $R -c raw/gitleaks.toml --gitleaks-ignore-path raw/gitleaksignore \
  --report-format json --report-path raw/all-refs-unredacted.json --no-banner > raw/all-refs-unredacted.log 2>&1
set -e
for s in all-refs heads-tags; do
  echo "$s: $(grep -oE '[0-9]+ commits scanned|leaks found: [0-9]+|no leaks found' raw/$s.log | paste -sd, -)" >> out/scope.txt
done
cat out/scope.txt
