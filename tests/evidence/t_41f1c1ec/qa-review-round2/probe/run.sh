#!/usr/bin/env bash
# Run a QA probe inside the PR's backup image (built from the reviewed merge, tag pm-qa-rv288r2-backup:probe).
set -euo pipefail
P=/home/sap/.hermes/profiles/qa/cache/scratch/rv288r2/probe
name=$1
T=$(mktemp -d "$P/run-$name-XXXX")
mkdir "$T/w" "$T/b" "$T/data"
docker run --rm --network none --user "$(id -u):$(id -g)" -e N="${N:-20}" \
  -v "$T/w:/w" -v "$T/b:/b" -v "$T/data:/data" -v "$P:/probe:ro" \
  --entrypoint bash pm-qa-rv288r2-backup:probe "/probe/$name.sh"
echo "dir: $T"
