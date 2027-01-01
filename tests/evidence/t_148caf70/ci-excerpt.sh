#!/usr/bin/env bash
# t_148caf70: excerpt of the CI docker-images job of the master merge commit
# (run 53210252634, job 164777210602): the ADR-015 drill section only.
# Usage: bash ci-excerpt.sh <job log> <output>
set -euo pipefail
LOG=${1:?log}
OUT=${2:?out}
{
	echo "source: gh api repos/zeldadil/password-manager/actions/jobs/164777210602/logs (run 53210252634, push, head 1d5c667)"
	echo "full log sha256: $(sha256sum "$LOG" | awk '{print $1}') ($(wc -l <"$LOG") lines)"
	sed -n '/== backup\/restore drill/,/== result/p' "$LOG" | cut -c30- | grep -E '^(==|PASS|FAIL|backup image)'
} | sed -E 's/[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]+/<runner-ip>:<port>/g' >"$OUT"
