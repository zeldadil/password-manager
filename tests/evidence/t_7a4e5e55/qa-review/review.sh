#!/usr/bin/env bash
# QA review t_7a4e5e55 / PR #298 — execution lens. Fresh clones, pinned gitleaks 8.24.3.
set -uo pipefail
B=/home/sap/.hermes/profiles/qa/cache/scratch/t7a
R=https://github.com/zeldadil/password-manager.git
PRH=a21af9db3c4304f0de983a52bcf43c194dcfea55
cd "$B"
echo "== 0. gitleaks 8.24.3 (pinned in the workflow), checksum-verified"
if [[ ! -x "$B/gl/gitleaks" ]]; then
  mkdir -p gl
  curl -fsSL -o gl/gitleaks_8.24.3_linux_x64.tar.gz https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_x64.tar.gz
  curl -fsSL -o gl/sums.txt https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_checksums.txt
  ( cd gl && grep ' gitleaks_8.24.3_linux_x64.tar.gz$' sums.txt | sha256sum -c - && tar xzf gitleaks_8.24.3_linux_x64.tar.gz gitleaks ) || { echo "DOWNLOAD/CHECKSUM FAIL"; exit 1; }
fi
GL="$B/gl/gitleaks"; "$GL" version

echo "== 1. fresh clone, same refspec as actions/checkout fetch-depth:0"
D="$B/ck-$(date +%H%M%S)"; git init -q "$D"; cd "$D"
git remote add origin "$R"
git -c protocol.version=2 fetch -q --prune --no-recurse-submodules origin '+refs/heads/*:refs/remotes/origin/*' '+refs/tags/*:refs/tags/*'
git checkout -q --force -B master refs/remotes/origin/master
echo "master tip: $(git rev-parse HEAD)  live: $(git ls-remote origin refs/heads/master | cut -f1)"
echo "commits master=$(git rev-list --count HEAD) allrefs=$(git rev-list --count --all) refs=$(git for-each-ref refs/remotes refs/tags | wc -l)"
git merge-base --is-ancestor 3850f4ae67753081c4822305c705e2a3f2282885 HEAD && echo "3850f4a ON master (unexpected)" || echo "3850f4a not on master"
git merge-base --is-ancestor 35736cfa8c6c7a0c7c7fc780524b28d645b34389 HEAD && echo "35736cf ON master (unexpected)" || echo "35736cf not on master"
echo "branches containing 3850f4a: $(git branch -r --contains 3850f4ae67753081c4822305c705e2a3f2282885 | tr -d ' ' | tr '\n' ' ')"
echo "branches containing 35736cf: $(git branch -r --contains 35736cfa8c6c7a0c7c7fc780524b28d645b34389 | tr -d ' ' | tr '\n' ' ')"

scan() { # $1 label
  "$GL" detect --redact -v --exit-code=2 --report-format=json --report-path="$B/$1.json" > "$B/$1.txt" 2>&1; rc=$?
  echo "[$1] rc=$rc :: $(grep -E 'commits scanned|leaks found|no leaks' "$B/$1.txt" | sed -E 's/^.*(INF|WRN) //' | tr '\n' ' ')"
  grep -E '^Fingerprint:' "$B/$1.txt" | sed 's/^/   /'
}
echo "== 2. scan A: master tree (master's .gitleaks.toml + .gitleaksignore) — expect exactly the 2 G9 hits"
scan A-master

echo "== 3. scan B: post-merge simulation (PR #298 merged onto master, no-ff) — expect no leaks"
git fetch -q origin pull/298/head:refs/qa/pr298
[[ $(git rev-parse refs/qa/pr298) == "$PRH" ]] && echo "PR head = $PRH" || echo "PR HEAD MOVED: $(git rev-parse refs/qa/pr298)"
git -c user.name=qa -c user.email=qa@x merge -q --no-ff --no-edit refs/qa/pr298 && echo "merged -> $(git rev-parse HEAD)"
bash scripts/qa/check-gitleaksignore.sh .gitleaksignore
scan B-merged

echo "== 4. mutants on the baseline: drop each G9 entry alone — exactly that finding must come back"
cp .gitleaksignore "$B/ignore.orig"
for fp in 3850f4ae67753081c4822305c705e2a3f2282885 35736cfa8c6c7a0c7c7fc780524b28d645b34389; do
  grep -v "^$fp:" "$B/ignore.orig" > .gitleaksignore
  scan "M-drop-${fp:0:7}"
done
echo "   mutant: wrong line number on 3850f4a entry (42 -> 41)"
sed -E 's#^(3850f4ae67753081c4822305c705e2a3f2282885:tests/evidence/t_9153d518/README.md:generic-api-key:)42$#\141#' "$B/ignore.orig" > .gitleaksignore
cmp -s .gitleaksignore "$B/ignore.orig" && echo "   SED DID NOT APPLY" || scan M-line41
cp "$B/ignore.orig" .gitleaksignore
git status --porcelain

echo "== 5. actionlint on the PR workflow"
actionlint .github/workflows/secret-scan-full-history.yml && echo "actionlint: clean"

echo "== 6. the verify step itself: extract the run: block from the PR workflow, run it in 4 states"
git show "$PRH":.github/workflows/secret-scan-full-history.yml > "$B/wf.yml"
awk '/- name: verify HEAD = live origin\/master tip/{f=1;next} f&&/run: \|/{r=1;next} r&&/^      - name:/{exit} r{sub(/^          /,"");print}' "$B/wf.yml" > "$B/verify-step.sh"
echo "extracted $(grep -c . "$B/verify-step.sh") non-empty lines; sha256 $(sha256sum "$B/verify-step.sh" | cut -c1-64)"
vs() { # $1 label
  export GITHUB_STEP_SUMMARY="$B/summary-$1.md"; : > "$GITHUB_STEP_SUMMARY"
  bash "$B/verify-step.sh" > "$B/vs-$1.txt" 2>&1; rc=$?
  echo "[$1] rc=$rc :: $(grep -E '::error|^HEAD ' "$B/vs-$1.txt" | tr '\n' ' ')"
}
git checkout -q --force -B master refs/remotes/origin/master; vs S1-master-tip
cat "$B/summary-S1-master-tip.md"
git checkout -q --detach "$PRH"; vs S2-pr-branch-head
git checkout -q --force -B master refs/remotes/origin/master
T=$(git rev-parse refs/remotes/origin/master); git update-ref refs/remotes/origin/master HEAD~1
git checkout -q --detach HEAD~1; vs S3-stale-fetch-both-old
git update-ref refs/remotes/origin/master "$T"; git checkout -q --force -B master "$T"
git update-ref refs/remotes/origin/master HEAD~1; vs S4-tracking-ref-stale
git update-ref refs/remotes/origin/master "$T"
git remote set-url origin https://github.com/zeldadil/does-not-exist-qa.git; vs S5-ls-remote-fails
git remote set-url origin "$R"
echo "dir: $D"
