#!/usr/bin/env bash
# t_1bf35d71 — extra: commits reachable ONLY from refs/pull/*, scanned with (a) repo config, no baseline and (b) gitleaks default rules.
set -uo pipefail
cd "$(dirname "$0")"
GL=${GL:-/home/sap/.hermes/profiles/qa/cache/scratch/rv301/gl8243/gitleaks}
R=raw/repo.git
echo "pull-only commits: $(git -C $R rev-list --count --all --not --branches --tags)"
$GL detect --source $R -c raw/gitleaks.toml --log-opts="--all --not --branches --tags" \
  --report-format json --report-path raw/pullonly-repo-nobaseline.json --redact --no-banner > raw/p1.log 2>&1; echo "repo config, no baseline: exit=$?"
$GL detect --source $R -c raw/gitleaks.toml --gitleaks-ignore-path raw/gitleaksignore --log-opts="--all --not --branches --tags" \
  --report-format json --report-path raw/pullonly-repo-baseline.json --redact --no-banner > raw/p2.log 2>&1; echo "repo config + baseline: exit=$?"
D=$(mktemp -d)
# default rules: run from an empty dir with no .gitleaks.toml and no -c (gitleaks falls back to its built-in config)
( cd "$D" && GITLEAKS_CONFIG= $GL detect --source "$OLDPWD/$R" --log-opts="--all --not --branches --tags" \
  --report-format json --report-path "$OLDPWD/raw/pullonly-default.json" --redact --no-banner > "$OLDPWD/raw/p4.log" 2>&1 ); echo "gitleaks default rules: exit=$?"
for j in pullonly-repo-nobaseline pullonly-repo-baseline pullonly-default; do
  printf '%-26s ' "$j"; python3 -c 'import json,sys,collections;d=json.load(open(sys.argv[1]));print(len(d),dict(collections.Counter(x["RuleID"] for x in d)))' raw/$j.json
done
