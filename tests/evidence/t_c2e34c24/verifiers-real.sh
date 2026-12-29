#!/usr/bin/env bash
# t_c2e34c24 — regression check of the two touched VERIFIERS on the real profiles
# (read-only: no --live, only config/hooks list/doctor reads). Runs the pre-fix copy
# (from PRE_REF, default d0e53ff = master at branch point) and the fixed copy back to back
# and prints each one's ok/FAIL summary plus its FAIL lines, so a reviewer can see the fix
# removed no genuine check. Doctor "script modified since approval" FAILs are expected right
# after positive-real-5x.sh rewrote the hook files (mtime drift; same on both copies).
# Usage: bash verifiers-real.sh — output: verifiers-real.txt
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
PRE_REF="${PRE_REF:-d0e53ff}"
OUT="${HERE}/verifiers-real.txt"
W="$(mktemp -d "${TMPDIR:-/tmp}/tc2-ver-XXXXXX")"
mkdir -p "${W}/scripts/qa/hooks"
: > "${OUT}"
log() { printf '%s\n' "$*" >> "${OUT}"; }
log "# verifiers-real.sh — $(date -u +%FT%TZ) — fixed: $(git -C "${REPO}" rev-parse --short HEAD) · pre-fix: ${PRE_REF}"
# Pre-fix copies live in a mini tree so their REPO_ROOT-relative sources resolve to the
# same (unchanged) gate files.
cp -r "${REPO}/scripts/qa/hooks/." "${W}/scripts/qa/hooks/"
for f in signoff-gate.mjs secret-guard.mjs merge-guard.mjs; do cp "${REPO}/scripts/qa/${f}" "${W}/scripts/qa/${f}"; done
for v in verify-secret-guard.sh verify-merge-guard.sh; do
  git -C "${REPO}" show "${PRE_REF}:scripts/qa/hooks/${v}" > "${W}/scripts/qa/hooks/${v}"
  for side in pre-fix fixed; do
    if [ "${side}" = fixed ]; then s="${REPO}/scripts/qa/hooks/${v}"; else s="${W}/scripts/qa/hooks/${v}"; fi
    tr="$(TMPDIR="${W}" bash "${s}" --all 2>&1)"; rc=$?
    log ""
    log "## ${v} (${side}) --all: exit ${rc} · $(grep -E '^verification:' <<<"${tr}" | tail -1)"
    grep -E 'FAIL' <<<"${tr}" | grep -v '^verification:' | sed 's/^ */    | /' | cut -c1-170 >> "${OUT}"
  done
done
sed -i "s#${W}#<tmp>#g; s#${HOME}#~#g" "${OUT}"
cat "${OUT}"
