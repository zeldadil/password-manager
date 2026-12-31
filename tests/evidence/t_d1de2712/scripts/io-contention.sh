#!/usr/bin/env bash
# Emulate a CI runner with slow fsync: while the probe runs, a background loop
# keeps writing+fsyncing 256 MiB files on the same filesystem as the test DB
# (os.tmpdir()), which queues the SQLite commit fsyncs behind it.
# Usage: io-contention.sh OUTJSON
set -u
OUT="$1"
S=/home/sap/.hermes/profiles/backend/cache/scratch/t_d1de2712
STOP="$S/io-stop"; : > "$STOP.run"; [ -e "$STOP" ] && mv "$STOP" "$STOP.old"
( while [ ! -e "$STOP" ]; do dd if=/dev/zero of="$S/io-ballast.bin" bs=1M count=256 conv=fsync status=none; done ) &
BG=$!
cd /home/sap/.hermes/kanban/workspaces/t_d1de2712/repo/apps/services/api
PROBE_ITERS="${PROBE_ITERS:-20}" PROBE_OUT="$OUT" npx vitest run tests/auth/zz-lock-timing-probe.test.ts >/dev/null 2>&1
echo "probe rc=$?"
touch "$STOP"; wait $BG
mv "$S/io-ballast.bin" "$S/io-ballast.done"; : > "$S/io-ballast.done"
