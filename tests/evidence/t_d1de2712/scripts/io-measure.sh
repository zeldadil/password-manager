#!/usr/bin/env bash
# Run measure.sh (N runs of change-password.test.ts, JSON reports) while a
# background loop writes+fsyncs 256 MiB files on the same filesystem as the
# test DBs, to emulate a CI runner with slow disk commits.
# Usage: io-measure.sh N OUTDIR
set -u
S=/home/sap/.hermes/profiles/backend/cache/scratch/t_d1de2712
STOP="$S/io-stop2"; [ -e "$STOP" ] && mv "$STOP" "$STOP.old.$$"
( while [ ! -e "$STOP" ]; do dd if=/dev/zero of="$S/io-ballast2.bin" bs=1M count=256 conv=fsync status=none; done ) &
BG=$!
bash "$S/measure.sh" "$1" "$2"
touch "$STOP"; wait $BG
: > "$S/io-ballast2.bin"
