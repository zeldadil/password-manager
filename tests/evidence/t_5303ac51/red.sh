#!/usr/bin/env bash
# RED run (t_5303ac51): the branch selftest against the pre-fix scripts of the
# branch point. Usage: bash tests/evidence/t_5303ac51/red.sh <base-commit>
# Run from the repo root. Writes tests/evidence/t_5303ac51/selftest-red.txt.
set -uo pipefail
base="${1:?base commit}"
work="$(mktemp -d "${TMPDIR:-/tmp}/t_5303ac51-red.XXXXXX")"
git archive "${base}" scripts | tar -x -C "${work}"
echo "base: $(git rev-parse "${base}")"
for f in patch-config.py install-secret-guard.sh install-signoff-gate.sh install-merge-guard.sh patch-hook-entry.py; do
  if cmp -s <(git show "${base}:scripts/qa/hooks/${f}") "${work}/scripts/qa/hooks/${f}"; then
    echo "byte-identical to ${base}: ${f}"
  else
    echo "DIFFERS from ${base}: ${f}"
  fi
done
python3 scripts/qa/hooks/patch-config.selftest.py --hooks-dir "${work}/scripts/qa/hooks" 2>&1 \
  | sed "s#${work}#<red-copy>#g; s#${TMPDIR:-/tmp}/patch-config-selftest\.[A-Za-z0-9_]*#<tmp>#g; s#${HOME}#~#g"
echo "selftest exit: ${PIPESTATUS[0]}"
