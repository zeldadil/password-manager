#!/usr/bin/env bash
# QA probe: pm-backup.sh restore's api_running() gate, exercised with a `docker` shim first on PATH.
# The shim answers `docker compose ps ... api` with $SHIM_STATES (newline-separated) or fails when SHIM_PS_FAIL=1,
# and answers `docker compose --profile backup run ...` with "WOULD-RUN-RESTORE" (the restore container would start).
# Run against the PR head wrapper and the c896ad2 (round-1) wrapper as control.
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv288r2
P=$D/wrapper-probe; mkdir -p $P/bin
cat > $P/bin/docker <<'EOF'
#!/bin/sh
if [ "$1" = compose ] && [ "$2" = ps ]; then
  [ "${SHIM_PS_FAIL:-0}" = 1 ] && { echo "Cannot connect to the Docker daemon (shim)" >&2; exit 1; }
  case " $* " in *" --status running "*)   # round-1 wrapper form: filter by status itself
    printf '%s\n' "$SHIM_STATES" | grep -qxE 'running|restarting' && echo deadbeef; exit 0;; esac
  [ -n "${SHIM_STATES:-}" ] && printf '%s\n' "$SHIM_STATES"
  exit 0
fi
if [ "$1" = compose ] && [ "$2" = --profile ]; then cat >/dev/null; echo "WOULD-RUN-RESTORE"; exit 0; fi
echo "unexpected docker call: $*" >&2; exit 99
EOF
chmod 700 $P/bin/docker
printf 'AGE-SECRET-KEY-QAPROBEFAKEIDENTITYNOTAREALKEY\n' > $P/id.txt; chmod 600 $P/id.txt
git -C $D/repo show pr288:deploy/backup/pm-backup.sh > $P/new.sh || exit 1
git -C $D/repo show c896ad2:deploy/backup/pm-backup.sh > $P/old.sh || exit 1
echo "new wrapper sha256 $(sha256sum < $P/new.sh | cut -c1-64)"
echo "old wrapper sha256 $(sha256sum < $P/old.sh | cut -c1-64)"
run() { # $1 wrapper  $2 label  env...
  local w=$1 label=$2; shift 2
  out=$(env "$@" PATH="$P/bin:$PATH" COMPOSE_FILE=/nonexistent bash $P/$w.sh restore --archive x.db.age --identity $P/id.txt --expect-sha256 "$(printf '0%.0s' {1..64})" 2>&1); rc=$?
  if printf '%s' "$out" | grep -q WOULD-RUN-RESTORE; then res="RAN restore container"; else res="refused: $(printf '%s' "$out" | grep -m1 refused)"; fi
  printf '%-4s %-34s rc=%s  %s\n' "$w" "$label" "$rc" "$res"
}
for w in new old; do
  run $w "api running"            SHIM_STATES=running
  run $w "api restarting"         SHIM_STATES=restarting
  run $w "api paused"             SHIM_STATES=paused
  run $w "api removing"           SHIM_STATES=removing
  run $w "api exited"             SHIM_STATES=exited
  run $w "api created"            SHIM_STATES=created
  run $w "no api container"       SHIM_STATES=
  run $w "2 containers exited+running" "SHIM_STATES=exited
running"
  run $w "compose ps fails"       SHIM_PS_FAIL=1
done
