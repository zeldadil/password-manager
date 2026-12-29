#!/usr/bin/env bash
# QA-001h — install the QA sign-off gate hook into Hermes profile(s).
#
# Copies the hook + gate logic into <profile>/agent-hooks/ and patches the
# profile's config.yaml with the `pre_tool_call` entry that blocks
# `kanban_complete` while the card lacks a QA verdict + evidence.
#
# Idempotent. Dry-run by default — nothing is written without --apply.
#
# Usage:
#   install-signoff-gate.sh --all                 # dry run: all profiles
#   install-signoff-gate.sh --profile qa --apply  # install for one profile
#   install-signoff-gate.sh --all --apply         # board-wide rollout
#
# Options: --profile NAME (repeatable) · --all · --apply · --no-auto-accept
#          --profiles-root DIR (default: $HERMES_PROFILES_ROOT or ~/.hermes/profiles)
#          --hook-dir-only (copy the scripts, do not touch config.yaml)
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
HOOK_SRC="${SCRIPT_DIR}/qa-signoff-gate.sh"
GATE_SRC="${REPO_ROOT}/scripts/qa/signoff-gate.mjs"
PATCHER="${SCRIPT_DIR}/patch-config.py"

PROFILES_ROOT="${HERMES_PROFILES_ROOT:-${HOME}/.hermes/profiles}"
APPLY=0
AUTO_ACCEPT=1
HOOK_DIR_ONLY=0
PROFILES=()

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILES+=("$2"); shift 2 ;;
    --all) while IFS= read -r d; do PROFILES+=("$(basename "${d}")"); done < <(find "${PROFILES_ROOT}" -mindepth 1 -maxdepth 1 -type d -not -name '.*' | sort); shift ;;
    --apply) APPLY=1; shift ;;
    --no-auto-accept) AUTO_ACCEPT=0; shift ;;
    --hook-dir-only) HOOK_DIR_ONLY=1; shift ;;
    --profiles-root) PROFILES_ROOT="$2"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "install-signoff-gate: unknown argument $1" >&2; exit 3 ;;
  esac
done

if [ "${#PROFILES[@]}" -eq 0 ]; then
  echo "install-signoff-gate: no profiles selected (use --profile NAME or --all)" >&2
  exit 3
fi
[ -f "${HOOK_SRC}" ] || { echo "install-signoff-gate: missing ${HOOK_SRC}" >&2; exit 3; }
[ -f "${GATE_SRC}" ] || { echo "install-signoff-gate: missing ${GATE_SRC}" >&2; exit 3; }

mode="DRY RUN"
[ "${APPLY}" -eq 1 ] && mode="APPLY"
fail=0
echo "QA sign-off gate installer — ${mode} · profiles root: ${PROFILES_ROOT}"
echo "hook source:  ${HOOK_SRC}"
echo "gate source:  ${GATE_SRC}"
echo

for profile in "${PROFILES[@]}"; do
  pd="${PROFILES_ROOT}/${profile}"
  cfg="${pd}/config.yaml"
  echo "── ${profile} (${pd})"
  if [ ! -d "${pd}" ]; then
    echo "   SKIP — profile directory not found"
    fail=1
    continue
  fi
  hooks_dir="${pd}/agent-hooks"
  hook_dst="${hooks_dir}/qa-signoff-gate.sh"
  gate_dst="${hooks_dir}/signoff-gate.mjs"

  if [ "${APPLY}" -eq 1 ]; then
    mkdir -p "${hooks_dir}"
    install -m 0755 "${HOOK_SRC}" "${hook_dst}"
    install -m 0644 "${GATE_SRC}" "${gate_dst}"
    echo "   copied qa-signoff-gate.sh + signoff-gate.mjs → ${hooks_dir}/"
  else
    echo "   would copy qa-signoff-gate.sh + signoff-gate.mjs → ${hooks_dir}/"
  fi

  if [ "${HOOK_DIR_ONLY}" -eq 1 ]; then
    echo "   --hook-dir-only: config.yaml untouched"
    continue
  fi

  if [ ! -f "${cfg}" ]; then
    echo "   SKIP config — ${cfg} not found"
    fail=1
    continue
  fi

  # The patcher decides (it reads the parsed hooks.pre_tool_call entries, not a
  # grep that a comment could satisfy) and reports what it did on one stdout line;
  # "patched" is announced only when that line says the entry was written AND the
  # entry is now in the file (t_5303ac51).
  patch_args=("${cfg}" "${hook_dst}")
  [ "${AUTO_ACCEPT}" -eq 1 ] && patch_args+=(--auto-accept)
  [ "${APPLY}" -eq 1 ] || patch_args+=(--dry-run)
  patch_out="$(python3 "${PATCHER}" "${patch_args[@]}" 2>&1)"
  patch_rc=$?
  printf '%s\n' "${patch_out}" | sed 's/^/   /'
  if [ "${patch_rc}" -ne 0 ]; then
    echo "   FAIL — patcher refused (exit ${patch_rc}); ${cfg} NOT patched"
    fail=1
  elif grep -q '^patch-config: hook already present ' <<<"${patch_out}"; then
    echo "   config already carries the hook entry (idempotent no-op)"
  elif grep -q '^patch-config: DRY RUN ' <<<"${patch_out}"; then
    echo "   would patch ${cfg} with pre_tool_call matcher ^kanban_complete$ → ${hook_dst}"
  elif grep -q '^patch-config: patched ' <<<"${patch_out}" && grep -qF "${hook_dst}" "${cfg}"; then
    if [ "${AUTO_ACCEPT}" -eq 1 ]; then
      echo "   patched ${cfg} (fail_closed: true, hooks_auto_accept: true for non-TTY workers)"
    else
      echo "   patched ${cfg} (fail_closed: true)"
    fi
  else
    echo "   FAIL — patcher exit 0 but no confirmed write; ${cfg} NOT reported as patched"
    fail=1
  fi

  # Cheap post-check on the effective config.
  # Capture hermes' output in full, THEN filter it (t_c2e34c24, same class as t_39a7e9eb).
  # `hermes config get hooks | grep -q` under `set -o pipefail` is a false FAIL: hermes
  # writes the YAML and then a trailing "\n" in a second write(); when grep -q has already
  # matched and exited, that second write hits a closed pipe, Python exits 120
  # (BrokenPipeError on the stdout flush) and pipefail turns the test red although the
  # hook IS configured. A capture never closes the pipe early, and a genuine hermes
  # failure is reported as such instead of masquerading as "hook not listed".
  if command -v hermes >/dev/null 2>&1; then
    cfg_hooks_out="$(HERMES_HOME="${pd}" hermes config get hooks 2>/dev/null)"; cfg_hooks_rc=$?
    if [ "${cfg_hooks_rc}" -ne 0 ]; then
      echo "   WARN — hermes config get hooks failed (exit ${cfg_hooks_rc}); hook presence not confirmed"
      [ "${APPLY}" -eq 1 ] && fail=1
    elif grep -qF "qa-signoff-gate.sh" <<<"${cfg_hooks_out}"; then
      echo "   verified: hermes config get hooks lists the hook"
    elif [ "${APPLY}" -eq 1 ]; then
      echo "   WARN — hermes config get hooks does not list the hook"
      fail=1
    fi
  fi
  echo
done

echo "Rollback: restore <profile>/config.yaml.bak.<timestamp> and delete <profile>/agent-hooks/."
echo "Kill switch: touch ~/.hermes/signoff-gate.disabled (allows every completion while present)."
[ "${APPLY}" -eq 1 ] && echo "Next: scripts/qa/hooks/verify-signoff-gate.sh --all --live"
exit "${fail}"
