#!/usr/bin/env bash
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301
R="$D/repo"; G24="$D/gl8243/gitleaks"
cd "$R"; git fetch -q origin master
echo "live master: $(git ls-remote origin refs/heads/master | cut -f1) · origin/master: $(git rev-parse origin/master)"
echo "commits on master since PR base 7119291:"; git log --oneline 7119291..origin/master
echo "files touched since base that the PR also touches:"; git diff --name-only 7119291 origin/master -- .gitleaks.toml .gitleaksignore .github/workflows/ci.yml scripts/qa/ tests/evidence/t_e8647881/
git checkout -q --detach origin/master
git -c user.name=qa -c user.email=qa@x merge -q --no-edit 9047d3e566cc26ee0e057d29132e57e06201163d; echo "merge rc=$? · tree $(git rev-parse HEAD^{tree})"
GITLEAKS_BIN="$G24" node scripts/qa/gitleaks-config.selftest.mjs | tail -1; echo "selftest on merge exit=${PIPESTATUS[0]}"
"$G24" git . --log-opts="origin/master..HEAD" --redact --no-banner > "$D/merge-range.log" 2>&1; echo "merge range scan (repo config): exit $? · $(tail -1 "$D/merge-range.log")"
bash scripts/qa/check-gitleaksignore.sh .gitleaksignore > /dev/null 2>&1; echo "baseline format guard exit=$?"
git checkout -q --detach 9047d3e566cc26ee0e057d29132e57e06201163d
