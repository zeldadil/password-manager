#!/usr/bin/env bash
# t_4141f45e — "same tests on the same engines, per-engine verdict unchanged":
# download the merged `playwright-report` artifact of two ci.yml runs (a master run of the
# old single `e2e` job and a run of the per-engine matrix), then
#   1. compare the (project, file, describe path, title) sets of test-results/report.json
#      (compare-test-sets.py, exit 1 if they differ);
#   2. print the per-engine verdict table of test-results/engine-matrix.json side by side.
# usage (repository root): bash tests/evidence/t_4141f45e/verify-test-set.sh <before-run> <after-run>
# needs gh + python3. Artifacts are kept 14 days (ci.yml retention-days).
set -euo pipefail
R=zeldadil/password-manager
D=tests/evidence/t_4141f45e
before=$1
after=$2
W=$(mktemp -d "${TMPDIR:-/tmp}/t4141-verify.XXXXXX")
for run in "$before" "$after"; do
  gh run download "$run" -R "$R" -n playwright-report -D "$W/$run" >/dev/null
  printf 'run %s: %s  report.json sha256 %s\n' "$run" \
    "$(gh api "repos/$R/actions/runs/$run" --jq '"\(.event) \(.head_branch) \(.head_sha[0:7]) \(.conclusion)"')" \
    "$(sha256sum < "$W/$run/test-results/report.json" | cut -c1-64)"
done
echo
rc=0
python3 "$D/compare-test-sets.py" "$W/$before/test-results/report.json" "$W/$after/test-results/report.json" || rc=$?
echo
echo "per-engine verdict (engine-matrix.json): project  before | after"
if python3 - "$W/$before/test-results/engine-matrix.json" "$W/$after/test-results/engine-matrix.json" <<'PY'
import json, sys
a = json.load(open(sys.argv[1]))["projects"]; b = json.load(open(sys.argv[2]))["projects"]
same = True
for p in sorted(set(a) | set(b)):
    fa = a.get(p, {}); fb = b.get(p, {})
    ka = (fa.get("verdict"), fa.get("total"), fa.get("passed"), fa.get("expectedFail"), fa.get("skipped"))
    kb = (fb.get("verdict"), fb.get("total"), fb.get("passed"), fb.get("expectedFail"), fb.get("skipped"))
    same &= ka == kb
    print(f"  {p:13} {ka[0]} total={ka[1]} passed={ka[2]} xfail={ka[3]} skipped={ka[4]}  |  "
          f"{kb[0]} total={kb[1]} passed={kb[2]} xfail={kb[3]} skipped={kb[4]}")
print("PER-ENGINE VERDICTS IDENTICAL" if same else "PER-ENGINE VERDICTS DIFFER")
sys.exit(0 if same else 1)
PY
then :; else rc=1; fi
exit $rc
