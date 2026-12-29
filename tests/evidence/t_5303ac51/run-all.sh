#!/usr/bin/env bash
# Regenerate every t_5303ac51 transcript from the repo root.
# Usage: bash tests/evidence/t_5303ac51/run-all.sh <pre-fix base commit>
set -uo pipefail
d=tests/evidence/t_5303ac51
base="${1:-d0e53ffc5fe0ccb0dfbc8b57277fa353c1bc0167}"
bash "${d}/red.sh" "${base}" > "${d}/selftest-red.txt" 2>&1
bash "${d}/green.sh" > "${d}/selftest-green.txt" 2>&1
bash "${d}/red-postcheck.sh" > "${d}/selftest-red-postcheck.txt" 2>&1
bash "${d}/real-hermes.sh" > "${d}/real-hermes.txt" 2>&1
bash "${d}/hermes-pipefail-probe.sh" > "${d}/hermes-pipefail-probe.txt" 2>&1
tail -n 2 "${d}/selftest-red.txt" "${d}/selftest-green.txt" "${d}/selftest-red-postcheck.txt" "${d}/hermes-pipefail-probe.txt"
grep -c WARN "${d}/real-hermes.txt"
grep -E '^exit|unchanged|CHANGED' "${d}/real-hermes.txt"
