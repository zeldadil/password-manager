#!/usr/bin/env bash
# t_478d4b9e — board impact, master gate vs fixed gate, on one .backup snapshot of the live board.
#  (a) board-wide audit (default mode, done cards): per-card rule sets must be identical.
#  (b) every NOT-done card under --pre-complete (what the hook would decide now): list R3 changes.
# GitHub is switched off (QA_GATE_GITHUB=off) in both: R3 does not read GitHub, the same flag is
# used on both sides, and it makes the comparison deterministic (A11 counts are therefore inflated
# identically on both sides and are not part of this comparison).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
SCR="${TMPDIR:-/home/sap/.hermes/profiles/qa/cache/scratch}/t_478d4b9e-impact"
mkdir -p "${SCR}"
SNAP="${SCR}/board.db"; rm -f "${SNAP}"
sqlite3 /home/sap/.hermes/kanban.db ".backup '${SNAP}'"
BASE="$(git -C "${REPO}" merge-base HEAD origin/master)"
git -C "${REPO}" show "${BASE}:scripts/qa/signoff-gate.mjs" > "${SCR}/gate-master.mjs"
cp "${REPO}/scripts/qa/signoff-gate.mjs" "${SCR}/gate-fixed.mjs"
echo "# $(date -u +%FT%TZ) · snapshot of ~/.hermes/kanban.db · base ${BASE}"
echo "# gate-master sha256 $(sha256sum < "${SCR}/gate-master.mjs" | cut -c1-64)"
echo "# gate-fixed  sha256 $(sha256sum < "${SCR}/gate-fixed.mjs" | cut -c1-64)"
echo "# tasks: $(sqlite3 "${SNAP}" 'SELECT count(*) FROM tasks') · done: $(sqlite3 "${SNAP}" "SELECT count(*) FROM tasks WHERE status='done'") · not done (excl. archived): $(sqlite3 "${SNAP}" "SELECT count(*) FROM tasks WHERE status NOT IN ('done','archived')")"
cd "${REPO}" || exit 1
for g in master fixed; do
  env -u HERMES_KANBAN_TASK QA_GATE_GITHUB=off node "${SCR}/gate-${g}.mjs" --db "${SNAP}" --repo "${REPO}" --json > "${SCR}/all-${g}.json" 2>/dev/null
  echo "(a) board-wide audit, ${g}: exit=$? $(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1])).counts;console.log(JSON.stringify({done_cards:c.done_cards,enforced:c.enforced,failures:c.failures,grandfathered:c.grandfathered}))' "${SCR}/all-${g}.json")"
done
node -e '
const fs=require("fs");const rd=(g)=>JSON.parse(fs.readFileSync(process.argv[1]+"/all-"+g+".json")).results;
const m=new Map(rd("master").map(r=>[r.facts.task_id,r.violations.map(v=>v.rule).sort().join(",")]));
const f=new Map(rd("fixed").map(r=>[r.facts.task_id,r.violations.map(v=>v.rule).sort().join(",")]));
let diff=[];for(const [k,v] of m){if(f.get(k)!==v)diff.push(k+": "+v+" -> "+f.get(k));}
for(const k of f.keys()) if(!m.has(k)) diff.push(k+": (absent) -> "+f.get(k));
console.log("(a) done cards compared:",m.size,"· per-card rule-set changes:",diff.length);for(const d of diff)console.log("    "+d);' "${SCR}"
echo
echo "(b) not-done cards under --pre-complete (hook view), R3 master → fixed:"
n=0; ch=0
for t in $(sqlite3 "${SNAP}" "SELECT id FROM tasks WHERE status NOT IN ('done','archived') ORDER BY id"); do
  n=$((n+1))
  r=""
  for g in master fixed; do
    out="$(env -u HERMES_KANBAN_TASK QA_GATE_GITHUB=off node "${SCR}/gate-${g}.mjs" check --task "$t" --db "${SNAP}" --repo "${REPO}" --pre-complete --json 2>/dev/null)"
    r3="$(printf '%s' "$out" | grep -c '"R3_VERDICT_NOT_TERMINAL"')"
    r="$r $g=$r3"
  done
  case "$r" in *"master=0 fixed=0"*) ;; *) ch=$((ch+1)); echo "  $t [$(sqlite3 "${SNAP}" "SELECT status||' @'||coalesce(assignee,'-') FROM tasks WHERE id='$t'")]$r · latest qa marker: $(sqlite3 "${SNAP}" "SELECT id||' '||substr(replace(body,char(10),' '),1,30) FROM task_comments WHERE task_id='$t' AND author='qa' AND body LIKE 'QA-VERDICT:%' ORDER BY created_at DESC, id DESC LIMIT 1")";; esac
done
echo "  checked ${n} not-done cards · R3 changed on ${ch} (each one: the hook now refuses kanban_complete while qa's latest record is fail/blocked)"
