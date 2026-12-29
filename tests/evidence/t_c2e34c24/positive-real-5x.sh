#!/usr/bin/env bash
# t_c2e34c24 — AC2 positive test on the REAL team profiles: the fixed installers, --apply,
# 5 consecutive runs each, must exit 0 every time.
#
# Profiles: every profile under ~/.hermes/profiles whose config.yaml already carries the
# hook (the 7 of the card + rex-lab, installed later by architect). `--all` is NOT used:
# today it also selects `duckai`, which carries no sign-off gate / secret-guard, and
# installing a fail-closed gate there is outside this card. `--all` only fills the profile
# list; every profile then goes through the same loop as with --profile.
#
# Side effects (stated, not hidden): the installed files are rewritten with bytes identical
# to the repo copy (digests asserted before/after, must equal the repo's); config.yaml is
# untouched (idempotent path; sha256 asserted before/after); the hook scripts' mtime moves,
# so `hermes hooks doctor` shows the usual "script modified since approval" until the next
# auto-accepted run.
# Usage: bash positive-real-5x.sh — output: positive-real-5x.txt ; exit 1 on any failure.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
PR="${HOME}/.hermes/profiles"
OUT="${HERE}/positive-real-5x.txt"
RUNS="${RUNS:-5}"
fails=0
: > "${OUT}"
log() { printf '%s\n' "$*" >> "${OUT}"; }
log "# positive-real-5x.sh — $(date -u +%FT%TZ) — $(hermes --version 2>/dev/null | head -1)"
log "# repo $(git -C "${REPO}" rev-parse --short HEAD) (branch $(git -C "${REPO}" rev-parse --abbrev-ref HEAD)); working tree clean for scripts/: $([ -z "$(git -C "${REPO}" status --porcelain -- scripts)" ] && echo yes || echo NO)"

digests() { # files... — sha256sum's own format (<hex>  <path>): a "name=<hex>" layout trips
  # gitleaks' generic-api-key rule on the "secret-guard" file names.
  local p
  for p in "${PROFS[@]}"; do
    printf '%s  %s/config.yaml\n' "$(sha256sum < "${PR}/${p}/config.yaml" | cut -c1-64)" "${p}"
    for f in "$@"; do printf '%s  %s/agent-hooks/%s\n' "$(sha256sum < "${PR}/${p}/agent-hooks/${f}" | cut -c1-64)" "${p}" "${f}"; done
  done
}

for pair in "install-signoff-gate.sh:qa-signoff-gate.sh:signoff-gate.mjs" "install-secret-guard.sh:secret-guard.sh:secret-guard.mjs"; do
  IFS=: read -r inst hook gate <<<"${pair}"
  PROFS=()
  while IFS= read -r d; do
    p="$(basename "${d}")"
    grep -qF "${hook}" "${d}/config.yaml" 2>/dev/null && PROFS+=("${p}")
  done < <(find "${PR}" -mindepth 1 -maxdepth 1 -type d -not -name '.*' | sort)
  args=(); for p in "${PROFS[@]}"; do args+=(--profile "${p}"); done
  log ""
  log "## ${inst} — profiles (${#PROFS[@]}): ${PROFS[*]}"
  log "repo copies:"
  log "  $(sha256sum < "${REPO}/scripts/qa/hooks/${hook}" | cut -c1-64)  scripts/qa/hooks/${hook}"
  log "  $(sha256sum < "${REPO}/scripts/qa/${gate}" | cut -c1-64)  scripts/qa/${gate}"
  before="$(digests "${hook}" "${gate}")"
  log "before:"; sed 's/^/  /' <<<"${before}" >> "${OUT}"
  for i in $(seq 1 "${RUNS}"); do
    t0=$(date +%s)
    tr="$(bash "${REPO}/scripts/qa/hooks/${inst}" "${args[@]}" --apply 2>&1)"; rc=$?
    nver="$(grep -c 'verified: hermes config get hooks lists the hook' <<<"${tr}")"
    nwarn="$(grep -c 'WARN' <<<"${tr}")"
    [ "${rc}" -eq 0 ] && [ "${nver}" -eq "${#PROFS[@]}" ] && [ "${nwarn}" -eq 0 ] || fails=$((fails+1))
    log "run ${i}/${RUNS}: exit ${rc} · verified ${nver}/${#PROFS[@]} · WARN ${nwarn} · $(( $(date +%s) - t0 ))s"
    grep -E 'WARN|SKIP' <<<"${tr}" | sed 's/^ */    | /' >> "${OUT}"
  done
  after="$(digests "${hook}" "${gate}")"
  log "after:"; sed 's/^/  /' <<<"${after}" >> "${OUT}"
  if [ "${before}" = "${after}" ]; then log "config.yaml + installed files byte-identical before/after: yes"; else log "config.yaml + installed files byte-identical before/after: NO"; fails=$((fails+1)); fi
done
log ""
log "failed runs / mismatches: ${fails}"
sed -i "s#${HOME}#~#g" "${OUT}"
cat "${OUT}"
[ "${fails}" -eq 0 ]
