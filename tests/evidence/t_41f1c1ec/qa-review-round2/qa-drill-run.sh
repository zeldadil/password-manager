#!/usr/bin/env bash
# Round 2 local drill run (t_41f1c1ec): a `git archive` export of HEAD, patched
# so it never touches the operator stack on the host (network 172.31.254.x,
# image tags pm-qar2-*, port 18553), then the ADR-015 drill with a rebuild.
# Usage: bash drill-run.sh <absolute export dir> <absolute output file>
set -uo pipefail
DIR=${1:?export dir}
OUT=${2:?output file}
REPO=/home/sap/.hermes/profiles/qa/cache/scratch/rv288r2/repo
IP=$(hostname -I | awk '{print $1}')
mkdir -p "$DIR"
git -C "$REPO" archive HEAD | tar -x -C "$DIR"
sed -i -e 's/172\.31\.250\./172.31.254./g' \
	-e 's/password-manager-api:local/pm-qar2-api:local/' \
	-e 's/password-manager-web:local/pm-qar2-web:local/' \
	-e 's/password-manager-backup:local/pm-qar2-backup:local/' "$DIR/compose.yaml"
ln -s "$REPO/node_modules" "$DIR/node_modules"
for p in packages/crypto apps/services/api; do ln -s "$REPO/$p/node_modules" "$DIR/$p/node_modules"; done
echo "export of $(git -C "$REPO" rev-parse --short HEAD)" >"$OUT"
if [ "${OLD_WRAPPER:-0}" = 1 ]; then
	# Control for the new wrapper checks: the round-1 wrapper (c896ad2) must fail them.
	git -C "$REPO" show c896ad2:deploy/backup/pm-backup.sh >"$DIR/deploy/backup/pm-backup.sh"
	echo "deploy/backup/pm-backup.sh replaced by the c896ad2 version" >>"$OUT"
fi
(cd "$DIR" && PM_DRILL_PORT=18553 PM_DRILL_PROJECT=pm-qar2-drill PM_DRILL_BUILD=1 \
	bash deploy/smoke/backup-restore-drill.sh "$IP") >>"$OUT" 2>&1
echo "drill exit: $?" >>"$OUT"
