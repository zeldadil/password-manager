#!/usr/bin/env bash
# t_148caf70 (QA, ADR-015 verification): `git archive` export of a commit of the
# fresh clone, patched ONLY so it cannot touch the operator stack running on
# the host (network 172.31.254.x instead of 172.31.250.x, image tags
# pm-qa148-*). node_modules are symlinked from the clone (pnpm install
# --frozen-lockfile). The patch is printed as a diff into the transcript.
# Usage: bash export.sh <commit> <absolute export dir>
set -euo pipefail
REF=${1:?commit}
DIR=${2:?export dir}
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$DIR"
git -C "$REPO" archive "$REF" | tar -x -C "$DIR"
cp "$DIR/compose.yaml" "$DIR/.compose.orig"
sed -i -e 's/172\.31\.250\./172.31.254./g' \
	-e 's/password-manager-api:local/pm-qa148-api:local/' \
	-e 's/password-manager-web:local/pm-qa148-web:local/' \
	-e 's/password-manager-backup:local/pm-qa148-backup:local/' "$DIR/compose.yaml"
echo "export of $(git -C "$REPO" rev-parse "$REF") into <export dir>; compose.yaml patch:"
diff "$DIR/.compose.orig" "$DIR/compose.yaml" || true
rm -f "$DIR/.compose.orig"
ln -s "$REPO/node_modules" "$DIR/node_modules"
for p in packages/crypto apps/services/api packages/shared apps/web; do
	if [ -d "$REPO/$p/node_modules" ]; then ln -s "$REPO/$p/node_modules" "$DIR/$p/node_modules"; fi
done
