#!/usr/bin/env bash
# t_478d4b9e AC3 — replay of r3-fail-verdict-probe.sh (PR #148, branch evidence/t_dbecf24d-r2,
# tests/evidence/t_dbecf24d-r3/, copied here byte-for-byte as r3-fail-verdict-probe.sh).
# The probe fires the REAL installed qa hook (`hermes hooks test`, HERMES_HOME=qa) on a .backup
# snapshot of the board, card t_dbecf24d, whose newest qa verdict is `fail` (comment 1084).
#   run A: the hook as installed (gate of master, before this fix)      → expected {} allow (the defect)
#   run B: same hook, SIGNOFF_GATE_SCRIPT = the fixed gate of this branch → expected block, R3
# The live board is never written (the probe writes only to its snapshot).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
echo "# $(date -u +%FT%TZ) · repo HEAD $(git -C "${REPO}" rev-parse HEAD) · node $(node -v)"
echo "# installed gate sha256: $(sha256sum < /home/sap/.hermes/profiles/qa/agent-hooks/signoff-gate.mjs | cut -c1-64)"
echo "# branch gate sha256:    $(sha256sum < "${REPO}/scripts/qa/signoff-gate.mjs" | cut -c1-64)"
echo "# probe sha256:          $(sha256sum < "${HERE}/r3-fail-verdict-probe.sh" | cut -c1-64)"
echo
echo "=== run A: installed hook, installed gate ==="
env -u SIGNOFF_GATE_SCRIPT bash "${HERE}/r3-fail-verdict-probe.sh"
echo
echo "=== run B: installed hook, SIGNOFF_GATE_SCRIPT=${REPO}/scripts/qa/signoff-gate.mjs (fixed) ==="
SIGNOFF_GATE_SCRIPT="${REPO}/scripts/qa/signoff-gate.mjs" bash "${HERE}/r3-fail-verdict-probe.sh"
