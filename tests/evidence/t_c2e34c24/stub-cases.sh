#!/usr/bin/env bash
# t_c2e34c24 — AC1/AC2 deterministic cases for the INSTALLERS' post-install check.
# Drives install-signoff-gate.sh and install-secret-guard.sh (--apply) against a FAKE
# profile root, with a stub `hermes` on PATH. No real profile and no real hermes touched.
#
# The stub's `config get hooks` prints the hooks the config really carries (comments
# stripped, like the real CLI), one line at a time with a pause, and treats a write to a
# closed pipe like the real CLI does (exit 120). That turns the microsecond race of the
# real CLI (see root-cause.txt) into a deterministic one: a `| grep -q` reader always
# closes the pipe before the next write.
#
# Cases (per installer):
#   present      — fresh install, hook configured               → expect exit 0
#   rerun        — idempotent re-run, hook configured           → expect exit 0
#   absent       — hook entry removed, marker left in a comment → expect exit != 0
#   hermes-fails — hook configured but hermes exits 120         → expect exit != 0
#   dry-run      — not installed, no --apply                    → expect exit 0 (unchanged)
#
# Pre-fix replay (red control): SRC_REF=<commit> takes both installers from that commit:
#   SRC_REF=d0e53ff OUT=stub-cases.pre-fix.txt bash stub-cases.sh
# Usage: bash stub-cases.sh — output: stub-cases.txt ; exit 1 if any case misbehaves.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
OUT="${OUT:-${HERE}/stub-cases.txt}"
SRC_REF="${SRC_REF:-}"
W="$(mktemp -d "${TMPDIR:-/tmp}/tc2-stub-XXXXXX")"

# Mini repo: installers from SRC_REF (or the working tree), everything else from the tree.
M="${W}/repo"
mkdir -p "${M}/scripts/qa/hooks" "${W}/bin"
# patch-hook-entry.py: shared insertion planner used by patch-config.py since PR #167 (t_5303ac51).
for f in qa-signoff-gate.sh secret-guard.sh patch-config.py patch-hook-entry.py; do cp "${REPO}/scripts/qa/hooks/${f}" "${M}/scripts/qa/hooks/${f}"; done
for f in signoff-gate.mjs secret-guard.mjs; do cp "${REPO}/scripts/qa/${f}" "${M}/scripts/qa/${f}"; done
for f in install-signoff-gate.sh install-secret-guard.sh; do
  if [ -n "${SRC_REF}" ]; then git -C "${REPO}" show "${SRC_REF}:scripts/qa/hooks/${f}" > "${M}/scripts/qa/hooks/${f}"; else cp "${REPO}/scripts/qa/hooks/${f}" "${M}/scripts/qa/hooks/${f}"; fi
done

cat > "${W}/bin/hermes" <<'EOF'
#!/usr/bin/env bash
# stub hermes — only `config get hooks` is supported.
trap '' PIPE
case "$1 $2 $3" in
  "config get hooks")
    while IFS= read -r l; do
      printf '%s\n' "$l" 2>/dev/null || exit 120   # real CLI: BrokenPipeError → exit 120
      sleep 0.02
    done < <(grep -v '^[[:space:]]*#' "${HERMES_HOME}/config.yaml" | if [ -n "${STUB_HIDE:-}" ]; then grep -vF "${STUB_HIDE}"; else cat; fi)
    exit "${STUB_CFG_RC:-0}" ;;
  *) echo "stub: unsupported $*" >&2; exit 9 ;;
esac
EOF
chmod +x "${W}/bin/hermes"

fails=0
: > "${OUT}"
log() { printf '%s\n' "$*" >> "${OUT}"; }
log "# stub-cases.sh — $(date -u +%FT%TZ) — installers from: ${SRC_REF:-working tree at $(git -C "${REPO}" rev-parse --short HEAD), uncommitted installer changes: $(git -C "${REPO}" status --porcelain -- scripts/qa/hooks/install-signoff-gate.sh scripts/qa/hooks/install-secret-guard.sh | wc -l)}"

run_case() { # installer marker case expect(0|nz) extra-args...
  local inst="$1" marker="$2" name="$3" expect="$4"; shift 4
  local tr rc verdict
  tr="$(PATH="${W}/bin:${PATH}" bash "${M}/scripts/qa/hooks/${inst}" --profiles-root "${W}/profiles" "$@" 2>&1)"; rc=$?
  if { [ "${expect}" = "0" ] && [ "${rc}" -eq 0 ]; } || { [ "${expect}" = "nz" ] && [ "${rc}" -ne 0 ]; }; then verdict="as expected"; else verdict="UNEXPECTED"; fails=$((fails+1)); fi
  log "${inst} · ${name}: exit ${rc} (expected $([ "${expect}" = 0 ] && echo 0 || echo '!= 0')) — ${verdict}"
  grep -E 'verified:|WARN|SKIP' <<<"${tr}" | sed 's/^ */    | /' >> "${OUT}"
}

for pair in "install-signoff-gate.sh:qa-signoff-gate.sh" "install-secret-guard.sh:secret-guard.sh"; do
  inst="${pair%%:*}"; marker="${pair##*:}"
  rm -rf "${W}/profiles"; mkdir -p "${W}/profiles/p" "${W}/profiles/q"
  printf 'model:\n  default: stub\n' > "${W}/profiles/p/config.yaml"
  run_case "${inst}" "${marker}" "present" 0 --profile p --apply
  run_case "${inst}" "${marker}" "rerun" 0 --profile p --apply
  # Since PR #167 a hook entry removed by hand (marker left only in a comment) is
  # REPAIRED: the patcher appends the entry again → exit 0 and the hook is listed.
  printf 'model:\n  default: stub\n# %s entry removed by hand (negative test)\nhooks_auto_accept: true\n' "${marker}" > "${W}/profiles/p/config.yaml"
  run_case "${inst}" "${marker}" "comment-marker-repaired" 0 --profile p --apply
  # Post-install check, negative: the entry is written but hermes does not list it
  # (stub hides it) → the installer must exit != 0, "does not list the hook".
  printf 'model:\n  default: stub\n' > "${W}/profiles/p/config.yaml"
  STUB_HIDE="${marker}" run_case "${inst}" "${marker}" "absent-for-hermes" nz --profile p --apply
  printf 'model:\n  default: stub\n' > "${W}/profiles/p/config.yaml"
  STUB_CFG_RC=120 run_case "${inst}" "${marker}" "hermes-fails" nz --profile p --apply
  printf 'model:\n  default: stub\n' > "${W}/profiles/q/config.yaml"
  run_case "${inst}" "${marker}" "dry-run" 0 --profile q
done
log "cases misbehaving: ${fails}"
sed -i "s#${W}#<stubdir>#g; s#${HOME}#~#g" "${OUT}"
cat "${OUT}"
[ "${fails}" -eq 0 ]
