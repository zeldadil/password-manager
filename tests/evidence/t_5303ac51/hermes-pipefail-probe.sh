#!/usr/bin/env bash
# Probe (t_5303ac51): pipefail + `grep -q <late string>` on `hermes config get hooks`.
# Needs a temp profile left by real-hermes.sh (picks the newest <TMPDIR>/t_5303ac51-real.*/rx).
set -uo pipefail
pd="$(ls -dt "${TMPDIR:-/tmp}"/t_5303ac51-real.*/rx | head -1)"
n=0; fails=0; codes=""
while [ "${n}" -lt 30 ]; do
  n=$((n+1))
  HERMES_HOME="${pd}" hermes config get hooks 2>/dev/null | grep -q "merge-guard.sh"
  st=("${PIPESTATUS[@]}")
  if [ "${st[0]}" -ne 0 ]; then fails=$((fails+1)); codes="${codes} run${n}:hermes=${st[0]},grep=${st[1]}"; fi
done
echo "pipefail false negatives (grep -q matched, hermes non-zero): ${fails}/30${codes}"
n=0; fails2=0
while [ "${n}" -lt 30 ]; do
  n=$((n+1))
  HERMES_HOME="${pd}" hermes config get hooks 2>/dev/null | grep "merge-guard.sh" >/dev/null
  st=("${PIPESTATUS[@]}")
  [ "${st[0]}" -ne 0 ] && fails2=$((fails2+1))
done
echo "control, grep without -q (reads to EOF): ${fails2}/30"
