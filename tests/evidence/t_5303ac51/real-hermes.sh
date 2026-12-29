#!/usr/bin/env bash
# Integration with the REAL hermes CLI (t_5303ac51): temp profiles root, one
# profile seeded with the sign-off-only fixture; secret-guard then merge-guard
# installers --apply, then a second round. Read-only for real profiles:
# installers get --profiles-root <tmp>, and their hermes post-checks run with
# HERMES_HOME=<tmp profile>.
# Usage (repo root): bash tests/evidence/t_5303ac51/real-hermes.sh
set -uo pipefail
unset HERMES_KANBAN_TASK HERMES_KANBAN_WORKSPACE HERMES_KANBAN_BRANCH HERMES_KANBAN_DB
root="$(mktemp -d "${TMPDIR:-/tmp}/t_5303ac51-real.XXXXXX")"
pd="${root}/rx"
mkdir -p "${pd}"
sed "s#__PROFILE__#${pd}#g" scripts/qa/hooks/fixtures/patch-config/signoff-mid-file.yaml > "${pd}/config.yaml"
mkdir -p "${pd}/agent-hooks"
cp scripts/qa/hooks/qa-signoff-gate.sh "${pd}/agent-hooks/qa-signoff-gate.sh"
red() { sed "s#${root}#<tmp>#g; s#$(pwd)#<repo>#g; s#${HOME}#~#g; s#\.bak\.[0-9]\{14\}\(\.[0-9]*\)\?#.bak.<ts>#g"; }
echo "hermes: $(command -v hermes | sed "s#${HOME}#~#") · $(hermes --version 2>/dev/null | head -1)"
echo "== before: HERMES_HOME=<tmp>/rx hermes config get hooks"
HERMES_HOME="${pd}" hermes config get hooks 2>&1 | red
echo "== round 1: install-secret-guard.sh --apply"
bash scripts/qa/hooks/install-secret-guard.sh --profiles-root "${root}" --profile rx --apply 2>&1 | red
echo "exit: ${PIPESTATUS[0]}"
echo "== round 1: install-merge-guard.sh --apply"
bash scripts/qa/hooks/install-merge-guard.sh --profiles-root "${root}" --profile rx --apply 2>&1 | red
echo "exit: ${PIPESTATUS[0]}"
sum1="$(sha256sum "${pd}/config.yaml" | cut -d' ' -f1)"
echo "== after round 1: config.yaml sha256 ${sum1}"
echo "== hermes config get hooks"
HERMES_HOME="${pd}" hermes config get hooks 2>&1 | red
echo "== hermes hooks list"
HERMES_HOME="${pd}" hermes hooks list 2>&1 | red
echo "== round 2 (idempotence): both installers --apply again"
bash scripts/qa/hooks/install-secret-guard.sh --profiles-root "${root}" --profile rx --apply 2>&1 | red
echo "exit: ${PIPESTATUS[0]}"
bash scripts/qa/hooks/install-merge-guard.sh --profiles-root "${root}" --profile rx --apply 2>&1 | red
echo "exit: ${PIPESTATUS[0]}"
sum2="$(sha256sum "${pd}/config.yaml" | cut -d' ' -f1)"
echo "== after round 2: config.yaml sha256 ${sum2} ($([ "${sum1}" = "${sum2}" ] && echo unchanged || echo CHANGED))"
echo "== backups: $(ls "${pd}" | grep -c '^config\.yaml\.bak\.')"
echo "== final config.yaml hooks block"
sed -n '/^hooks:/,/^hooks_auto_accept/p' "${pd}/config.yaml" | red
