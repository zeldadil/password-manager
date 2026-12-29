#!/usr/bin/env bash
# GREEN run (t_5303ac51): the selftest against the branch scripts.
# Usage (repo root): bash tests/evidence/t_5303ac51/green.sh
set -uo pipefail
echo "HEAD: $(git rev-parse HEAD) · python3 $(python3 --version 2>&1 | cut -d' ' -f2)"
python3 scripts/qa/hooks/patch-config.selftest.py 2>&1 \
  | sed "s#$(pwd)#<repo>#g; s#${TMPDIR:-/tmp}/patch-config-selftest\.[A-Za-z0-9_]*#<tmp>#g; s#${HOME}#~#g"
echo "selftest exit: ${PIPESTATUS[0]}"
