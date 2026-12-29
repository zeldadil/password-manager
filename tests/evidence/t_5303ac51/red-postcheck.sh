#!/usr/bin/env bash
# Isolated RED for the post-check fix (t_5303ac51, check I9): the branch scripts
# with ONLY the hermes post-check reverted to the pre-fix pipe form. Expected:
# every check passes except I9.
# Usage (repo root): bash tests/evidence/t_5303ac51/red-postcheck.sh
set -uo pipefail
work="$(mktemp -d "${TMPDIR:-/tmp}/t_5303ac51-red-postcheck.XXXXXX")"
mkdir -p "${work}/scripts"
cp -r scripts/qa "${work}/scripts/"
for pair in "install-secret-guard.sh:secret-guard.sh" "install-signoff-gate.sh:qa-signoff-gate.sh"; do
  f="${work}/scripts/qa/hooks/${pair%%:*}"; m="${pair#*:}"
  sed -i "s#^    hooks_out=.*\$#    :#; s#^    if grep -qF \"${m}\" <<<\"\${hooks_out}\"; then#    if HERMES_HOME=\"\${pd}\" hermes config get hooks 2>/dev/null | grep -q \"${m}\"; then#" "${f}"
  echo "reverted post-check in ${pair%%:*}: $(grep -c "hermes config get hooks 2>/dev/null | grep -q" "${f}") pipe form, $(grep -c 'hooks_out' "${f}") hooks_out refs"
done
python3 scripts/qa/hooks/patch-config.selftest.py --hooks-dir "${work}/scripts/qa/hooks" 2>&1 \
  | sed "s#${work}#<ab-copy>#g; s#${TMPDIR:-/tmp}/patch-config-selftest\.[A-Za-z0-9_]*#<tmp>#g; s#${HOME}#~#g" | grep -E '^(FAIL|PASS  I9|[0-9]+/)' | cut -c1-300
echo "selftest exit: ${PIPESTATUS[0]}"
