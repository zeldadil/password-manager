#!/usr/bin/env bash
# t_c2e34c24 — AC2 negative test on the REAL hermes CLI, with a throw-away test profile
# (never a team profile). The installer must exit != 0 when the hook is genuinely absent.
#
#   negtest  — config.yaml whose hook entry was removed by hand, the marker string left
#              behind in a comment. The installer's "already carries the hook" test greps
#              the file and takes the idempotent no-op path, so the post-install check
#              (real `hermes config get hooks`) is the only thing that can see the hook is
#              missing → expect exit != 0, "does not list the hook".
#   postest  — control on the same root: fresh profile, real install → expect exit 0.
#   removed  — hook entry removed entirely → the installer re-installs it → expect exit 0
#              (repair path; shows the check passes once the hook is really back).
# Both installers (sign-off gate, secret-guard) are exercised.
# Usage: bash negative-real.sh — output: negative-real.txt ; exit 1 on any unexpected result.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
OUT="${HERE}/negative-real.txt"
R="$(mktemp -d "${TMPDIR:-/tmp}/tc2-neg-XXXXXX")"
fails=0
: > "${OUT}"
log() { printf '%s\n' "$*" >> "${OUT}"; }
log "# negative-real.sh — $(date -u +%FT%TZ) — $(hermes --version 2>/dev/null | head -1)"
log "# installers from $(git -C "${REPO}" rev-parse --short HEAD) (branch $(git -C "${REPO}" rev-parse --abbrev-ref HEAD)); uncommitted changes to the installers (empty = none):"
git -C "${REPO}" diff --stat -- scripts/qa/hooks/install-signoff-gate.sh scripts/qa/hooks/install-secret-guard.sh >> "${OUT}"

run() { # installer profile expect label
  local inst="$1" p="$2" expect="$3" label="$4" tr rc v
  tr="$(bash "${REPO}/scripts/qa/hooks/${inst}" --profiles-root "${R}" --profile "${p}" --apply 2>&1)"; rc=$?
  if { [ "${expect}" = 0 ] && [ "${rc}" -eq 0 ]; } || { [ "${expect}" = nz ] && [ "${rc}" -ne 0 ]; }; then v="as expected"; else v="UNEXPECTED"; fails=$((fails+1)); fi
  log ""
  log "## ${inst} · ${label}: exit ${rc} (expected $([ "${expect}" = 0 ] && echo 0 || echo '!= 0')) — ${v}"
  sed 's/^/    | /' <<<"${tr}" >> "${OUT}"
}

for pair in "install-signoff-gate.sh:qa-signoff-gate.sh" "install-secret-guard.sh:secret-guard.sh"; do
  inst="${pair%%:*}"; marker="${pair##*:}"
  rm -rf "${R:?}/negtest" "${R:?}/postest" "${R:?}/removed"
  mkdir -p "${R}/negtest" "${R}/postest" "${R}/removed"
  printf 'model:\n  default: test\n# %s entry removed by hand (negative test t_c2e34c24)\nhooks_auto_accept: true\n' "${marker}" > "${R}/negtest/config.yaml"
  printf 'model:\n  default: test\n' > "${R}/postest/config.yaml"
  printf 'model:\n  default: test\n' > "${R}/removed/config.yaml"
  run "${inst}" negtest nz "negtest (hook absent, marker only in a comment)"
  log "    real hermes view of negtest: $(HERMES_HOME="${R}/negtest" hermes config get hooks 2>&1 | tr '\n' ' ' | cut -c1-120)"
  run "${inst}" postest 0 "postest (fresh real install, control)"
  # removed: install, then strip the hook block entirely (keep the backup-free config), re-run.
  bash "${REPO}/scripts/qa/hooks/${inst}" --profiles-root "${R}" --profile removed --apply >/dev/null 2>&1
  printf 'model:\n  default: test\n' > "${R}/removed/config.yaml"
  run "${inst}" removed 0 "removed (entry deleted entirely → installer repairs it)"
done
log ""
log "unexpected results: ${fails}"
sed -i "s#${R}#<testroot>#g; s#${HOME}#~#g" "${OUT}"
cat "${OUT}"
[ "${fails}" -eq 0 ]
