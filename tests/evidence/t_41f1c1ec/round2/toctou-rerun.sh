#!/usr/bin/env bash
# Re-run QA's TOCTOU probe (qa-toctou-probe.sh, copied unchanged from QA's
# branch qa/evidence-pr288-review, commit 4e1f1a8) against the backup image
# built from the fixed branch. Real age 1.1.1, the branch's backup-cli.ts,
# non-root uid, no network. Usage: bash toctou-rerun.sh <image> <abs scratch dir>
set -euo pipefail
IMG=${1:?backup image}
P=${2:?absolute scratch dir}
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$P"
T=$(mktemp -d "$P/run-toctou-XXXX")
mkdir "$T/w" "$T/b" "$T/data"
docker run --rm --network none --user "$(id -u):$(id -g)" -e N="${N:-20}" \
	-v "$T/w:/w" -v "$T/b:/b" -v "$T/data:/data" -v "$HERE:/probe:ro" \
	--entrypoint bash "$IMG" /probe/qa-toctou-probe.sh
echo "dir: <scratch>/$(basename "$T")"
