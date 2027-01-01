#!/usr/bin/env bash
# t_148caf70: the project's own ADR-015 §10 drill, run unmodified from an export
# of master (see export.sh: only network / image tags differ), images rebuilt.
# Usage: bash run-drill.sh <commit> <absolute export dir> <absolute output file>
set -uo pipefail
REF=${1:?commit}
DIR=${2:?export dir}
OUT=${3:?output file}
HERE=$(cd "$(dirname "$0")" && pwd)
IP=$(hostname -I | awk '{print $1}')
bash "$HERE/export.sh" "$REF" "$DIR" >"$OUT" 2>&1
echo "drill script sha256: $(sha256sum "$DIR/deploy/smoke/backup-restore-drill.sh" | awk '{print $1}')" >>"$OUT"
(cd "$DIR" && PM_DRILL_PORT=18543 PM_DRILL_PROJECT=pm-qa148-drill PM_DRILL_BUILD=1 \
	bash deploy/smoke/backup-restore-drill.sh "$IP") >>"$OUT" 2>&1
echo "drill exit: $?" >>"$OUT"
# The host's LAN address is not evidence; redact it.
sed -i "s/${IP//./\\.}/<host-ip>/g" "$OUT"
