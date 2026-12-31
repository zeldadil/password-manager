#!/usr/bin/env bash
# Run the change-password file N times with the JSON reporter; print per-run
# duration of the lock test and of the file. Usage: measure.sh N OUTDIR [extra vitest args]
set -u
N="$1"; OUT="$2"; shift 2
mkdir -p "$OUT"
cd /home/sap/.hermes/kanban/workspaces/t_d1de2712/repo/apps/services/api
fails=0
for i in $(seq 1 "$N"); do
  npx vitest run tests/auth/change-password.test.ts --reporter=json --outputFile="$OUT/run-$i.json" "$@" >/dev/null 2>&1
  rc=$?
  [ $rc -ne 0 ] && fails=$((fails+1))
  echo "run $i rc=$rc"
done
echo "failed runs: $fails / $N"
