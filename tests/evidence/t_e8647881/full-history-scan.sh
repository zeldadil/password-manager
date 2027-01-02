#!/usr/bin/env bash
# t_e8647881 — full-history scan (all refs) with master's config vs this branch's
# config, same .gitleaksignore baseline, values redacted. Same scope as the
# weekly secret-scan-full-history workflow (`git log -p -U0 --full-history --all`).
# gitleaks loads the scanned dir's .gitleaksignore, so the master run happens in
# a temporary detached worktree of origin/master (shares the refs).
# Usage: bash full-history-scan.sh <gitleaks-bin> <abs-out-dir>
set -uo pipefail
gl="$1"; out="$2"
mkdir -p "$out"
{
  echo "gitleaks $("$gl" version)"
  echo "branch HEAD  : $(git rev-parse HEAD)"
  echo "origin/master: $(git rev-parse origin/master)"
  echo "refs (remotes+tags): $(git for-each-ref refs/remotes refs/tags | wc -l)"
  echo "commits all refs: $(git rev-list --count --all)   on master: $(git rev-list --count origin/master)"
  echo "baseline .gitleaksignore identical to master: $(git diff --quiet origin/master -- .gitleaksignore && echo yes || echo NO)"
} > "$out/scope.txt"

wt="${TMPDIR:-/tmp}/t_e86-master-wt-$$"
git worktree add -q --detach "$wt" origin/master
( cd "$wt" && "$gl" git . -c .gitleaks.toml --log-opts="--full-history --all" --redact --no-banner \
    -f json -r "$out/master-config.json" > "$out/master-config-log.txt" 2>&1; echo "exit=$?" >> "$out/master-config-log.txt" )
git worktree remove --force "$wt"

"$gl" git . -c .gitleaks.toml --log-opts="--full-history --all" --redact --no-banner \
    -f json -r "$out/branch-config.json" > "$out/branch-config-log.txt" 2>&1
echo "exit=$?" >> "$out/branch-config-log.txt"

# Without the baseline: how many raw findings per rule each config produces.
# Proves the new rule adds no finding anywhere in history (baselined or not).
# gitleaks always loads the scanned dir's .gitleaksignore (even with
# --gitleaks-ignore-path), so these runs use a detached worktree whose
# .gitleaksignore is deleted (the history scanned is the same: all refs).
tmpign="${TMPDIR:-/tmp}/t_e86-noign-$$"
git worktree add -q --detach "$tmpign" origin/master
rm -f "$tmpign/.gitleaksignore"
git show origin/master:.gitleaks.toml > "$out/.cfg-master.toml"; cp .gitleaks.toml "$out/.cfg-branch.toml"
for c in master branch; do
  ( cd "$tmpign" && "$gl" git . -c "$out/.cfg-$c.toml" --log-opts="--full-history --all" --redact --no-banner \
      -f json -r "$out/.raw-$c.json" > /dev/null 2>&1 )
  echo "$c config, baseline NOT applied: $(grep -c '"RuleID"' "$out/.raw-$c.json") raw finding(s)" >> "$out/scope.txt"
  grep -o '"RuleID": *"[^"]*"' "$out/.raw-$c.json" | sort | uniq -c >> "$out/scope.txt"
done
rm -f "$out/.cfg-master.toml" "$out/.cfg-branch.toml" "$out/.raw-master.json" "$out/.raw-branch.json"
git worktree remove --force "$tmpign"
cat "$out/scope.txt"; tail -n 3 "$out/master-config-log.txt" "$out/branch-config-log.txt"
