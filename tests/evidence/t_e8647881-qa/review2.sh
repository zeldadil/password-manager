#!/usr/bin/env bash
# qa review PR #301 part 2: corrected stopword mutant, full-history scan (fresh mirror), CI log check.
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301
R="$D/repo"; G24="$D/gl8243/gitleaks"
HEAD=9047d3e566cc26ee0e057d29132e57e06201163d
cd "$R"; git checkout -q --detach "$HEAD"
T="$(mktemp -d "$D/p2-XXXXXX")"
echo "== Q3b MQ2 re-done: first attempt put 'stopwords' at rule top level, a key gitleaks ignores (no-op mutant, INVALID). Proper form under [rules.allowlist]:"
cp .gitleaks.toml "$T/b.toml"; printf '[rules.allowlist]\nstopwords = ["secret"]\n' >> "$T/b.toml"
tail -8 "$T/b.toml" | sed 's/^/   | /'
GITLEAKS_BIN="$G24" node scripts/qa/gitleaks-config.selftest.mjs --config "$T/b.toml" > "$T/mq2.out" 2>&1; rc=$?
echo "MQ2b-allowlist-stopword-secret: exit $rc → $([[ $rc -ne 0 ]] && echo KILLED || echo SURVIVED) · failing: $(grep '^FAIL' "$T/mq2.out" | cut -d' ' -f2 | tr '\n' ' ')"
echo
echo "== Q7 full history, fresh mirror of GitHub (all refs incl. pull/301/head), pickaxe + gitleaks all refs"
git clone -q --mirror https://github.com/zeldadil/password-manager.git "$T/mirror.git"
M="$T/mirror.git"
echo "mirror refs: $(git -C "$M" for-each-ref | wc -l) · commits all refs: $(git -C "$M" rev-list --count --all) · PR head reachable: $(git -C "$M" cat-file -t $HEAD)"
echo "master tip (mirror): $(git -C "$M" rev-parse refs/heads/master)"
echo "pickaxe -G full-shape age identity over all refs: $(git -C "$M" log --all -G 'AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}' --format=%H | wc -l) commit(s)"
git clone -q "$M" "$T/wt"; git -C "$T/wt" checkout -q --detach "$HEAD"
cp "$T/wt/.gitleaks.toml" "$T/branch.toml"; git -C "$M" show refs/heads/master:.gitleaks.toml > "$T/master.toml"
echo ".gitleaksignore branch == master: $(git -C "$M" diff --quiet refs/heads/master $HEAD -- .gitleaksignore && echo yes || echo NO)"
for c in branch master; do
  ( cd "$T/wt" && "$G24" git "$M" -c "$T/$c.toml" --gitleaks-ignore-path "$T/wt/.gitleaksignore" --log-opts="--full-history --all" --redact --no-banner -f json -r "$T/fh-$c.json" > "$T/fh-$c.log" 2>&1; echo "$c config + baseline: exit $? · $(grep -E 'commits scanned|leaks' "$T/fh-$c.log" | sed -E 's/^[0-9:APM]+ //' | tr '\n' ' ') · findings $(grep -c '"RuleID"' "$T/fh-$c.json")" )
  ( cd "$T" && "$G24" git "$M" -c "$T/$c.toml" --gitleaks-ignore-path /dev/null --log-opts="--full-history --all" --redact --no-banner -f json -r "$T/raw-$c.json" > "$T/raw-$c.log" 2>&1; echo "$c config, NO baseline: exit $? · raw findings $(grep -c '"RuleID"' "$T/raw-$c.json") · $(grep -o '"RuleID": *"[^"]*"' "$T/raw-$c.json" | sed 's/.*: *//' | sort | uniq -c | tr -s ' ' | tr '\n' ';')" )
done
echo
echo "== Q8 CI: PR checks + self-test step log"
gh pr checks 301 2>&1 | awk '{print $1, $2}' | sort | uniq -c | sort -rn | head -20
JOB=$(gh api "repos/zeldadil/password-manager/actions/runs/53296056077/jobs" --jq '.jobs[] | select(.name=="secret-scan") | .id')
echo "run 53296056077 head_sha: $(gh api repos/zeldadil/password-manager/actions/runs/53296056077 --jq .head_sha) · secret-scan job $JOB"
gh api "repos/zeldadil/password-manager/actions/jobs/$JOB/logs" > "$T/job.log"
echo "job log sha256 $(sha256sum "$T/job.log" | cut -d' ' -f1) bytes $(wc -c < "$T/job.log")"
sed -E 's/\x1b\[[0-9;]*m//g; s/\r$//' "$T/job.log" | grep -E 'gitleaks-config.selftest|^[0-9TZ:.-]+ (PASS|FAIL) |gitleaks 8\.24\.3 · config|no leaks found|leaks found' | sed -E 's/^[0-9TZ:.-]+ //'
echo "dir: $T"
