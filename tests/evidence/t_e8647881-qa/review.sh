#!/usr/bin/env bash
# qa review of PR #301 (t_e8647881) — independent checks. Keys only in a 0700
# temp dir, deleted at the end; gitleaks always --redact; nothing secret printed.
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301
R="$D/repo"; G24="$D/gl8243/gitleaks"; G30=/home/sap/.local/bin/gitleaks
IMG=pm-qar2-backup:local
cd "$R"
git checkout -q --detach 9047d3e566cc26ee0e057d29132e57e06201163d
T="$(mktemp -d "$D/keys-XXXXXX")"; chmod 700 "$T"
trap 'find "$T" -type f -delete; find "$T" -depth -type d -empty -delete' EXIT
git show origin/master:.gitleaks.toml > "$T/master.toml"
cp .gitleaks.toml "$T/branch.toml"
echo "HEAD $(git rev-parse HEAD) · master $(git rev-parse origin/master)"
echo "branch .gitleaks.toml sha256 $(sha256sum .gitleaks.toml | cut -d' ' -f1)"
echo "master .gitleaks.toml sha256 $(sha256sum "$T/master.toml" | cut -d' ' -f1)"
node --version
echo
echo "== Q1 self-test, branch config, both gitleaks versions"
for g in "$G24" "$G30"; do GITLEAKS_BIN="$g" node scripts/qa/gitleaks-config.selftest.mjs; echo "exit=$?"; done
echo
echo "== Q2 vacuity control: self-test against MASTER config (P1-P3 must FAIL)"
GITLEAKS_BIN="$G24" node scripts/qa/gitleaks-config.selftest.mjs --config "$T/master.toml" | sed -E 's#config /.*#config <master .gitleaks.toml>#'; echo "exit=${PIPESTATUS[0]}"
echo
echo "== Q3 extra config mutants (qa)"
mq() { # name, file
  GITLEAKS_BIN="$G24" node scripts/qa/gitleaks-config.selftest.mjs --config "$2" > "$T/$1.out" 2>&1; rc=$?
  echo "$1: exit $rc → $([[ $rc -ne 0 ]] && echo KILLED || echo SURVIVED) · failing: $(grep '^FAIL' "$T/$1.out" | cut -d' ' -f2 | tr '\n' ' ')"
}
sed 's/^id = "age-secret-key"$/id = "age-key"/' "$T/branch.toml" > "$T/mq1.toml"; cmp -s "$T/branch.toml" "$T/mq1.toml" && echo "MQ1 INVALID" || mq MQ1-rule-id-renamed "$T/mq1.toml"
sed 's/^tags = \["key", "age"\]$/tags = ["key", "age"]\nstopwords = ["secret"]/' "$T/branch.toml" > "$T/mq2.toml"; cmp -s "$T/branch.toml" "$T/mq2.toml" && echo "MQ2 INVALID" || mq MQ2-stopword-secret "$T/mq2.toml"
sed 's#^  ".worktrees/",$#  ".worktrees/",\n  "docs/",#' "$T/branch.toml" > "$T/mq3.toml"; cmp -s "$T/branch.toml" "$T/mq3.toml" && echo "MQ3 INVALID" || mq MQ3-global-allowlist-docs "$T/mq3.toml"
sed 's#^  ".worktrees/",$#  ".worktrees/",\n  ".txt$",#' "$T/branch.toml" > "$T/mq4.toml"; cmp -s "$T/branch.toml" "$T/mq4.toml" && echo "MQ4 INVALID" || mq MQ4-global-allowlist-txt "$T/mq4.toml"
sed "s/^regex = '''AGE-SECRET-KEY-1\[02-9ACDEFGHJKLMNPQRSTUVWXYZ\]{58}'''$/regex = '''AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}'''\nentropy = 5.5/" "$T/branch.toml" > "$T/mq5.toml"; cmp -s "$T/branch.toml" "$T/mq5.toml" && echo "MQ5 INVALID" || mq MQ5-entropy-5.5 "$T/mq5.toml"
echo
echo "== Q4 CI path: git-mode scan of a commit carrying a REAL age-keygen key, config AUTO-LOADED from the repo root (no -c), as gitleaks-action does"
for cfg in branch master; do
  for g in "$G24" "$G30"; do
    W="$T/git-$cfg-$(basename "$(dirname "$g")")"; mkdir -p "$W/ops"
    git -C "$W" init -q
    cp "$T/$cfg.toml" "$W/.gitleaks.toml"
    docker run --rm --network none --entrypoint age-keygen "$IMG" > "$W/ops/restore-identity.txt" 2>/dev/null
    git -C "$W" add -A; git -C "$W" -c user.name=qa -c user.email=qa@x commit -q -m probe
    ( cd "$W" && "$g" detect --source . --redact --no-banner -f json -r "$W.json" --exit-code 2 > "$W.log" 2>&1; echo "rc=$?" > "$W.rc" )
    echo "config=$cfg gitleaks=$("$g" version) $(cat "$W.rc") findings=$(grep -c '"RuleID"' "$W.json") rules=[$(grep -o '"RuleID": *"[^"]*"' "$W.json" | sed 's/.*: *//' | tr '\n' ' ')] redacted=$(grep -c '"Secret": "REDACTED"' "$W.json") keyline_in_log=$(grep -c 'AGE-SECRET-KEY-1[02-9A-Z]' "$W.log" "$W.json" | awk -F: '{s+=$2} END{print s}')"
  done
done
echo
echo "== Q5 age accepts only the upper-case identity form (case of the rule)"
docker run --rm --network none --entrypoint age-keygen "$IMG" 2>/dev/null | grep '^AGE-SECRET-KEY-1' > "$T/real.txt"
docker run --rm -i --network none --entrypoint age-keygen "$IMG" -y < "$T/real.txt" > /dev/null 2>&1 && echo "upper: accepted" || echo "upper: rejected"
tr 'A-Z' 'a-z' < "$T/real.txt" > "$T/lower.txt"
docker run --rm -i --network none --entrypoint age-keygen "$IMG" -y < "$T/lower.txt" > /dev/null 2>"$T/lower.err" && echo "lower: ACCEPTED" || echo "lower: rejected ($(head -c 120 "$T/lower.err" | tr '\n' ' '))"
awk '{print substr($0,1,16) tolower(substr($0,17))}' "$T/real.txt" > "$T/mixed.txt"
docker run --rm -i --network none --entrypoint age-keygen "$IMG" -y < "$T/mixed.txt" > /dev/null 2>"$T/mixed.err" && echo "upper-HRP+lower-payload: ACCEPTED" || echo "upper-HRP+lower-payload: rejected ($(head -c 120 "$T/mixed.err" | tr '\n' ' '))"
echo "(age-keygen version: $(docker run --rm --entrypoint age-keygen "$IMG" --version 2>&1))"
echo
echo "== Q6 leak scan of the PR range (repo config AND gitleaks default config, which carries the built-in age rule)"
"$G24" git . --log-opts="origin/master..9047d3e566cc26ee0e057d29132e57e06201163d" --redact --no-banner > "$T/q6a.log" 2>&1; echo "repo config: exit $? · $(tail -1 "$T/q6a.log")"
mkdir -p "$T/empty"; cp -r . "$T/nocfg" 2>/dev/null; rm -f "$T/nocfg/.gitleaks.toml" "$T/nocfg/.gitleaksignore"
( cd "$T/nocfg" && "$G30" git . --log-opts="origin/master..9047d3e566cc26ee0e057d29132e57e06201163d" --redact --no-banner -f json -r "$T/q6b.json" > "$T/q6b.log" 2>&1; echo "default config: exit $? · $(tail -1 "$T/q6b.log") · rules: $(grep -o '"RuleID": *"[^"]*"' "$T/q6b.json" | sort | uniq -c | tr -s ' ' | tr '\n' ';')" )
