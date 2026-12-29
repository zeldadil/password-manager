#!/usr/bin/env bash
# t_c2e34c24 — static guard: no status test in scripts/qa/hooks/*.sh may decide on the exit
# status of a `… | grep -q` pipeline (pipefail + early-closing reader = false result).
# Comment lines are ignored. Prints offending lines; exit 1 if any.
# Usage: bash no-pipe-grep-q.sh [ref]  — with a ref, scans that commit's tree instead.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
REF="${1:-}"
hits=0
if [ -n "${REF}" ]; then
  files="$(git -C "${REPO}" ls-tree --name-only "${REF}" scripts/qa/hooks/ | grep '\.sh$')"
else
  files="$(cd "${REPO}" && ls scripts/qa/hooks/*.sh)"
fi
while IFS= read -r f; do
  if [ -n "${REF}" ]; then body="$(git -C "${REPO}" show "${REF}:${f}")"; else body="$(cat "${REPO}/${f}")"; fi
  m="$(grep -nE '\|[[:space:]]*grep[[:space:]]+-q' <<<"${body}" | grep -vE '^[0-9]+:[[:space:]]*#')"
  if [ -n "${m}" ]; then
    hits=$((hits + $(wc -l <<<"${m}")))
    sed "s#^#${f}:#" <<<"${m}" | cut -c1-160
  fi
done <<<"${files}"
echo "pipe-to-grep-q status tests in scripts/qa/hooks/*.sh (${REF:-working tree}): ${hits}"
[ "${hits}" -eq 0 ]
