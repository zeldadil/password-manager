#!/usr/bin/env bash
set -euo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301
O="$D/qa-review-pr301.txt"
{
echo "QA review t_e8647881 / PR #301 head 9047d3e566cc26ee0e057d29132e57e06201163d (round 1, artifact lens + execution)"
echo "Reviewer: qa run 2776, 2027-01-02. Fresh clone of GitHub; gitleaks 8.24.3 (release tarball, sha256 -c OK) and 8.30.1; Node v22.23.4."
echo "All keys generated at run time in a 0700 temp dir, deleted on exit; every scan --redact; no key value in this file."
echo
echo "################ review.sh (Q1 self-test, Q2 vacuity control, Q3 qa mutants, Q4 CI git-mode path, Q5 age case, Q6 PR-range leak scan)"
cat "$D/review-out.txt"
echo "NOTE: MQ2-stopword-secret above is INVALID (stopwords placed at rule top level, a key gitleaks ignores); re-done as MQ2b below."
echo
echo "################ review2.sh (MQ2b, Q7 full history on a fresh --mirror incl. refs/pull/*, Q8 CI log)"
sed -E 's#/home/sap/[^ ]*#<scratch>#g' "$D/review2-out.txt"
echo
echo "################ review3.sh (fingerprint-set equality; weekly-workflow scope = branches+tags)"
sed -E 's#/home/sap/[^ ]*#<scratch>#g' "$D/review3-out.txt"
echo
echo "################ review4.sh (PR merged onto live master ef21448)"
cat "$D/review4-out.txt"
echo
echo "################ review5.sh (the 36 pre-existing findings that exist only on refs/pull/* - identical under both configs)"
cat "$D/review5-out.txt"
echo
echo "################ script digests (sha256)"
cd "$D"; sha256sum review.sh review2.sh review3.sh review4.sh review5.sh
} > "$O"
LC_ALL=C tr -cd '\11\12\40-\176' < "$O" > "$O.ascii" && mv "$O.ascii" "$O"
wc -c "$O"; sha256sum "$O"
grep -cE 'AGE-SECRET-KEY-1[02-9A-Z]{20}' "$O" || true
"$D/gl8243/gitleaks" dir "$O" --redact --no-banner 2>&1 | tail -1
cd "$D/repo" && "$D/gl8243/gitleaks" dir "$O" -c .gitleaks.toml --redact --no-banner 2>&1 | tail -1
